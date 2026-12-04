/**
 * The recall check (docs/echo/NEXT.md step 6): the reply guard in reverse. When the player reaches
 * for the past ("do you remember …", "was hast du mir versprochen?") and the speaker's packet held
 * the answer, the reply should draw on it. Live runs showed this as the one remaining way ECHO
 * missed in long sessions: the memory was in the packet and the writer ignored it.
 *
 * A cheap deterministic check first (does the reply share the memory's distinctive words?); only
 * when it doesn't, a small model call judges (it reads any language and paraphrase), and a "no"
 * means one rewrite with what the character remembers. A character may still choose to lie or be
 * evasive: the instruction says to draw on the memory, not to recite it.
 */
import type { ContextPacket, PacketLine } from './compiler.js';
import { words } from './projector.js';
import type { QueryUnderstanding } from './query.js';

export interface RecallCandidate {
  line: PacketLine;
  /** The memory itself, without the "— was there; …" tail. */
  text: string;
  terms: string[];
}

/** The memory part of a packet line ("Ben borrowed forty silver — was there; …" → "Ben borrowed forty silver"). */
export function memoryText(line: string): string {
  return line.replace(/\s+—\s+(was there|told by|rumor via|common knowledge|worked it out)[\s\S]*$/, '').replace(/^"|"$/g, '').trim();
}

/**
 * What the reply should have drawn on, or nothing when the turn doesn't reach for the past, the
 * packet held no memory, or the reply already uses one (two of its distinctive words, or one long one).
 */
export function recallCandidates(packet: Pick<ContextPacket, 'lines'>, query: Pick<QueryUnderstanding, 'recallNeed'>, reply: string, nameWords: Set<string> = new Set(), minNeed = 0.35): RecallCandidate[] {
  if (query.recallNeed < minNeed) return [];
  const lines = packet.lines.filter((l) => l.section === 'memories' || l.section === 'dossier' || l.section === 'commitments').slice(0, 4);
  if (!lines.length) return [];
  const replyWords = new Set(words(reply));
  const cands = lines.map((line) => {
    const text = memoryText(line.text);
    return { line, text, terms: [...new Set(words(text).filter((w) => w.length >= 4 && !nameWords.has(w)))] };
  });
  const used = cands.some((c) => {
    const hits = c.terms.filter((t) => replyWords.has(t));
    return hits.length >= 2 || hits.some((h) => h.length >= 8);
  });
  return used ? [] : cands.slice(0, 3);
}

/** The judge's prompt (utility model). Answer: {"used": true|false}. */
export function recallCheckPrompt(cands: RecallCandidate[], reply: string, speaker: string, playerTurn: string): Array<{ role: 'system' | 'user'; content: string }> {
  return [
    {
      role: 'system',
      content: `You check whether a roleplay reply draws on what a character remembers. The player asked about the past; ${speaker} remembers the facts listed. "Used" means the reply reflects at least one of them — directly, in other words, in any language, or by ${speaker} deliberately dodging or lying about it. "Not used" means the reply ignores them, invents a different past, or has ${speaker} not remember. Answer ONLY JSON: {"used": true} or {"used": false}.`,
    },
    { role: 'user', content: `${speaker} remembers:\n${cands.map((c, i) => `${i + 1}. ${c.text}`).join('\n')}\n\nThe player said:\n${playerTurn.slice(0, 1500)}\n\nReply:\n${reply.slice(0, 6000)}` },
  ];
}

/** True when the judge says the reply ignored the memories (anything unreadable counts as used: no rewrite). */
export function parseRecallCheck(text: string): boolean {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return false;
  try {
    return (JSON.parse(m[0]) as { used?: unknown }).used === false;
  } catch {
    return false;
  }
}

/** The one rewrite's instruction. */
export function recallRepairInstruction(cands: RecallCandidate[], speaker: string): string {
  return `The player asked about the past and the reply ignored what ${speaker} remembers. Write the reply again so ${speaker} draws on it naturally, in character and in their own words (they may still be guarded or evasive, but they do remember):\n${cands.map((c) => `- ${c.text}`).join('\n')}`;
}
