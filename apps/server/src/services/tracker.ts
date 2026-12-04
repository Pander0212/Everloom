/** Tracker pass: after an AI message, ask the utility model for JSON ops and apply them. */
import { AI_OP_TYPES, allowedOpTypes, buildTrackerPrompt, ledgerGaps, ledgerPrompt, normalizeAvatarOps, parseTrackerOutput, stripInlineTags, TRACKER_REPAIR_PROMPT, type Op, type TrackerExtras } from '@everloom/engine';
import { emotesFor, emotesForChat, pairedFor } from './avatars/service.js';
import { settingsFor } from './features.js';
import type { AppContext } from '../context.js';
import { completeChat } from '../llm/providers.js';
import { logged, promptTokens } from './calls.js';
import { appendOps, characterRefs, getState, type AppendResult } from './campaigns.js';
import { getChat, getGroup, getMessage, listMessages, writeSwipes } from './chats.js';
import { connectionForRole } from './connections.js';
import { recordUnresolved } from './health.js';
import { runHearsay, writeTurnMemory, type TurnWriteResult } from './mem.js';
import { atLeast, echoSettings, playerTurnText, writeTurnEcho } from './echo.js';
import { defaultPersona, getPersona } from './personas.js';
import { getSettings } from './settings.js';

const running = new Map<string, Promise<unknown>>();

export interface TrackerResult {
  ok: boolean;
  summary: string[];
  error?: string;
  rejected?: number;
  memory?: TurnWriteResult | null;
}

export async function runTrackerPass(ctx: AppContext, owner: string, chatId: string, messageId: string, origin?: string): Promise<TrackerResult> {
  const key = `${messageId}`;
  while (running.has(key)) await running.get(key)!.catch(() => {});
  const p = doRun(ctx, owner, chatId, messageId, origin);
  running.set(key, p);
  try {
    return await p;
  } finally {
    running.delete(key);
  }
}

async function doRun(ctx: AppContext, owner: string, chatId: string, messageId: string, origin?: string): Promise<TrackerResult> {
  const chat = getChat(ctx, owner, chatId);
  if (!chat.campaignId) return { ok: false, summary: [], error: 'Chat has no campaign' };
  const conn = connectionForRole(ctx, owner, 'utility');
  if (!conn) return { ok: false, summary: [], error: 'No utility or main connection configured' };
  const target = getMessage(ctx, owner, messageId);
  const swipeId = target.swipeId;
  const textAtStart = target.swipes[swipeId]?.text ?? '';
  const { settings, features } = settingsFor(ctx, owner, chat);
  if (!features.on.game || !features.on.trackers) return { ok: false, summary: [], error: 'The tracker is turned off' };
  // Only the enabled modules' ops are offered and accepted.
  const allowed = allowedOpTypes(AI_OP_TYPES, features);
  const all = listMessages(ctx, owner, chatId).filter((m) => !m.hidden && m.seq <= target.seq);
  const state = getState(ctx, owner, chat.campaignId);
  const { system, user } = buildTrackerPrompt(
    state,
    all.slice(-6).map((m) => ({ name: m.name, role: m.role, text: stripInlineTags(m.swipes[m.swipeId]?.text ?? '') })),
    { characterNames: characterRefs(ctx, owner).map((c) => c.name).slice(0, 40), memory: settings.world.memory, echo: atLeast(echoSettings(ctx, owner, chat).profile, 'fast'), allowed, ...(() => { const emotes = emotesForChat(ctx, owner, chatCharacterIds(ctx, owner, chat).map((c) => c.id)); return { emotes, paired: emotes.length ? pairedFor(ctx, owner) : [] }; })() },
  );
  ctx.bus.publish(owner, 'tracker.status', { chatId, messageId, status: 'running' });
  const call = (extra: Array<{ role: 'user' | 'assistant'; content: string }> = [], maxTokens = 1100, via = conn, purpose?: string) => {
    const messages = [{ role: 'system' as const, content: system }, { role: 'user' as const, content: user }, ...extra];
    return logged(ctx, owner, via, { chatId, messageId, purpose: purpose ?? (extra.length ? 'tracker (repair)' : 'tracker'), role: 'utility' }, promptTokens(messages), () =>
      completeChat(via, {
        messages,
        overrides: { temperature: 0.2, max_tokens: maxTokens, stream: true, reasoning: false, stop: [] },
        signal: AbortSignal.timeout(90_000),
      }),
    );
  };
  let out;
  try {
    out = await call();
  } catch (e) {
    ctx.bus.publish(owner, 'tracker.status', { chatId, messageId, status: 'error', error: (e as Error).message });
    return { ok: false, summary: [], error: (e as Error).message };
  }
  let parsed = parseTrackerOutput(out.text, allowed);
  // Thinking models can spend the whole budget thinking and answer nothing (seen live with
  // MiniMax M3.1 Flash and GLM 5.3 Flash): ask once more with room to finish, before any repair.
  if (!parsed.parsed && !out.text.trim() && out.reasoning?.trim()) {
    try {
      out = await call([], 4000);
      parsed = parseTrackerOutput(out.text, allowed);
    } catch {
      /* fall through to the repair */
    }
  }
  if (!parsed.parsed) {
    try {
      const retry = await call([
        { role: 'assistant', content: out.text.slice(0, 2000) },
        { role: 'user', content: TRACKER_REPAIR_PROMPT },
      ]);
      parsed = parseTrackerOutput(retry.text, allowed);
    } catch {
      /* keep the failed parse */
    }
  }
  // Still nothing: one try with the main connection when it is a different model (the utility
  // model may be one that can't do structured output; measured live).
  if (!parsed.parsed) {
    const main = connectionForRole(ctx, owner, 'main');
    if (main && (main.id !== conn.id || main.model !== conn.model)) {
      try {
        out = await call([], 2500, main, 'tracker (fallback)');
        parsed = parseTrackerOutput(out.text, allowed);
        if (parsed.parsed) ctx.bus.publish(owner, 'tracker.status', { chatId, messageId, status: 'fallback', note: `The tracker model (${conn.model}) returned no usable JSON; the main model (${main.model}) read this turn instead.` });
      } catch {
        /* report below */
      }
    }
  }
  if (!parsed.parsed) {
    ctx.bus.publish(owner, 'tracker.status', { chatId, messageId, status: 'error', error: 'Tracker returned no JSON' });
    return { ok: false, summary: [], error: 'Tracker returned no usable JSON' };
  }
  // The message may have been swiped or edited meanwhile; only write if it's still the same text.
  const now = getMessage(ctx, owner, messageId);
  if (now.swipeId !== swipeId || (now.swipes[swipeId]?.text ?? '') !== textAtStart) return { ok: false, summary: [], error: 'Message changed while tracking' };
  // Ledger check: the turn says money changed hands or something was bought, but no op records it.
  const turnText = all.slice(-2).map((m) => stripInlineTags(m.swipes[m.swipeId]?.text ?? '')).join('\n');
  const gaps = allowed.includes('currency.delta') ? ledgerGaps(turnText, parsed.ok) : [];
  if (gaps.length) {
    try {
      const fix = await call([{ role: 'assistant', content: out.text.slice(0, 3000) }, { role: 'user', content: ledgerPrompt(gaps) }], 600, conn, 'tracker (ledger)');
      const extra = parseTrackerOutput(fix.text, allowed);
      if (extra.parsed) parsed = { ...parsed, ok: [...parsed.ok, ...extra.ok.filter((o) => o.type === 'currency.delta' || o.type === 'item.add')] };
    } catch {
      /* keep what we have */
    }
  }
  const latest = getMessage(ctx, owner, messageId);
  if (latest.swipeId !== swipeId || (latest.swipes[swipeId]?.text ?? '') !== textAtStart) return { ok: false, summary: [], error: 'Message changed while tracking' };
  const result = applyTracked(ctx, owner, chat.campaignId, chatId, messageId, swipeId, parsed.ok, 'ai', origin, parsed);
  ctx.bus.publish(owner, 'tracker.status', { chatId, messageId, status: 'done', summary: result.summary, memory: result.memory });
  return { ok: true, summary: result.summary, rejected: parsed.rejected.length + result.errors.length, memory: result.memory };
}

/** The chat's character cards (group members or the one character). */
export function chatCharacterIds(ctx: AppContext, owner: string, chat: ReturnType<typeof getChat>): Array<{ id: string; name: string }> {
  if (chat.groupId) {
    try {
      const g = getGroup(ctx, owner, chat.groupId);
      const refs = characterRefs(ctx, owner);
      return g.members.map((m) => refs.find((r) => r.id === m.characterId)).filter((x): x is { id: string; name: string } => !!x);
    } catch {
      return [];
    }
  }
  const ref = characterRefs(ctx, owner).find((r) => r.id === chat.characterId);
  return ref ? [ref] : [];
}

export function playerName(ctx: AppContext, owner: string, chat: ReturnType<typeof getChat>): string {
  try {
    return (chat.personaId ? getPersona(ctx, owner, chat.personaId) : defaultPersona(ctx, owner))?.name ?? 'You';
  } catch {
    return 'You';
  }
}

/** After the ops: the turn's memories and facts, then free off-screen gossip. */
export function writeTurnWorld(ctx: AppContext, owner: string, chatId: string, messageId: string, swipeId: number, extras: TrackerExtras): TurnWriteResult | null {
  const { settings } = settingsFor(ctx, owner, getChat(ctx, owner, chatId));
  const chat = getChat(ctx, owner, chatId);
  const state = chat.campaignId ? getState(ctx, owner, chat.campaignId) : null;
  const m = getMessage(ctx, owner, messageId);
  const cards = chatCharacterIds(ctx, owner, chat);
  let res: TurnWriteResult | null = null;
  if (settings.world.memory) {
    const turnText = listMessages(ctx, owner, chatId)
      .filter((x) => x.seq <= m.seq && !x.hidden)
      .slice(-2)
      .map((x) => stripInlineTags(x.swipes[x.swipeId]?.text ?? ''))
      .join('\n');
    res = writeTurnMemory(ctx, owner, chat, state, { chatId, messageId, swipeId }, extras, { player: playerName(ctx, owner, chat), characters: cards }, turnText, cards.map((c) => c.id), playerTurnText(ctx, owner, chatId, m));
  }
  // ECHO (when on for this chat): the same reading becomes message-bound events.
  try {
    writeTurnEcho(ctx, owner, chatId, messageId, swipeId, extras);
  } catch (e) {
    ctx.bus.publish(owner, 'echo.error', { chatId, messageId, error: (e as Error).message });
  }
  if (state && settings.world.hearsay) runHearsay(ctx, owner, chat, state, { chatId, messageId, swipeId }, { maxDistortion: 3, perListener: 2 });
  if (res && (res.memories || res.facts.inserted || res.facts.superseded || res.facts.conflicts)) ctx.bus.publish(owner, 'memory.changed', { chatId, campaignId: chat.campaignId });
  return res;
}

/** Apply ops for a message/swipe (replacing earlier ones from the same source) and store the summary on the swipe. */
export function applyTracked(ctx: AppContext, owner: string, campaignId: string, chatId: string, messageId: string, swipeId: number, rawOps: Op[], source: 'ai', origin?: string, extras?: TrackerExtras): AppendResult & { memory: TurnWriteResult | null } {
  // 3D emotes and poses only from what is installed (names resolved to ids; unknown ones dropped).
  const ops = rawOps.some((o) => o.type === 'avatar.emote' || o.type === 'avatar.pose' || o.type === 'avatar.paired') ? normalizeAvatarOps(rawOps, emotesFor(ctx, owner), pairedFor(ctx, owner)).ok : rawOps;
  const result = appendOps(ctx, owner, campaignId, { chatId, messageId, swipeId, source, ops, replace: true, origin });
  if (result.errors.length) recordUnresolved(ctx, owner, campaignId, result.errors);
  const memory = extras ? writeTurnWorld(ctx, owner, chatId, messageId, swipeId, extras) : null;
  const m = getMessage(ctx, owner, messageId);
  const swipes = m.swipes.slice();
  if (swipes[swipeId]) {
    swipes[swipeId] = { ...swipes[swipeId], changes: result.summary };
    writeSwipes(ctx, messageId, swipes, m.swipeId);
    ctx.bus.publish(owner, 'message.updated', { chatId, message: getMessage(ctx, owner, messageId) }, origin);
  }
  return { ...result, memory };
}
