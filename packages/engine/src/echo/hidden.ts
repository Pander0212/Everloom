/**
 * Two write-path rules that don't leave the call to the model (docs/echo/NEXT.md, steps 3 and 4).
 *
 * Hidden actions by rule: when the player's own text says an action is hidden ("while nobody is
 * looking", "secretly", "heimlich", "flüstert"), the events that action produced are private, whatever
 * the extraction said. Live runs showed the tracker logging such moments as public, after which an
 * NPC "knew" them officially. When unsure, private wins: an onlooker keeps at most the visible
 * behaviour, never what it was.
 *
 * Quarantine: when the reply guard found a character voicing something they never perceived and the
 * reply stands (flagged, or the one repair still leaked), what that character said in the reply does
 * not become anyone's knowledge. One leak must not turn into canon.
 */
import { words } from './projector.js';
import { revealAtLeast } from './perception.js';
import type { ActorId, EchoEvent } from './types.js';

const HIDDEN: RegExp[] = [
  // English
  /\b(while|when|as) (nobody|no one|no-one|noone|none of them)('s| is| was| are| were)? (looking|watching|paying attention)\b/i,
  /\bwhen no one'?s looking\b/i,
  /\b(secretly|covertly|discreetly|stealthily|surreptitiously|furtively|sneakily|unseen|unnoticed|unobserved|on the sly)\b/i,
  /\bwithout (anyone|anybody|them|him|her) (noticing|seeing|knowing|looking)\b/i,
  /\bbehind (his|her|their|its) back\b/i,
  /\bunder (my|his|her|their|our) breath\b/i,
  /\b(whisper|whispers|whispered|whispering)\b/i,
  /\bsneak(s|ed|ing)?\b/i,
  // German (\b doesn't know umlauts: letters around are checked explicitly)
  /(?<![\p{L}])(heimlich|heimliche[nmrs]?|unbemerkt|unauffällig|verstohlen|insgeheim|klammheimlich|ungesehen)(?![\p{L}])/iu,
  /(?<![\p{L}])(flüster|flüstert|flüstere|flüsterte|flüsterten|flüsternd|raunt|raunte)(?![\p{L}])/iu,
  /(?<![\p{L}])(als|während|wenn|solange) (niemand|keiner|keine[r]?) (hin)?(sieht|schaut|guckt|sah|schaute|hinsieht|hinschaut|aufpasst|zusieht)(?![\p{L}])/iu,
  /(?<![\p{L}])ohne dass (es )?(jemand|einer|irgendwer|sie|er) (es )?(merkt|bemerkt|sieht|mitbekommt|merkte|bemerkte|sah)(?![\p{L}])/iu,
  /(?<![\p{L}])hinter (seinem|ihrem|deren) rücken(?![\p{L}])/iu,
];

/** Sentences of the player's text that describe a hidden action. */
export function hiddenSentences(text: string): string[] {
  const parts = text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.filter((s) => HIDDEN.some((re) => re.test(s)));
}

/** Does a memory/event text describe the same thing as one of the hidden sentences? */
export function matchesHidden(text: string, sentences: string[]): boolean {
  if (!sentences.length) return false;
  const w = new Set(words(text));
  return sentences.some((s) => {
    const sw = words(s);
    let shared = 0;
    for (const x of sw) if (w.has(x)) shared++;
    return shared >= 2 || (shared >= 1 && sw.length <= 3);
  });
}

/**
 * Force private the player's events that match a hidden sentence of the player's own text. Their
 * cues keep only what an onlooker could notice without learning what it was (behaviour at most,
 * with no propositions); recipients stay (a whisper reaches who it was whispered to).
 */
export function applyHiddenRule(events: EchoEvent[], playerText: string, player: ActorId = 'player'): { events: EchoEvent[]; forced: number } {
  const sentences = hiddenSentences(playerText);
  if (!sentences.length) return { events, forced: 0 };
  let forced = 0;
  const out = events.map((e) => {
    if (e.visibility !== 'public' || !e.actors.includes(player)) return e;
    if (!matchesHidden(`${e.action} ${e.quote ?? ''}`, sentences)) return e;
    forced++;
    // No cue keeps its propositions; a cue that told who or what becomes a glimpse of movement.
    const cues = e.cues
      .filter((c) => !revealAtLeast(c.reveals, 'identity') || c.channel === 'sight')
      .map((c) => (revealAtLeast(c.reveals, 'identity') ? { channel: c.channel, detail: 'a quick, furtive movement', salience: Math.min(c.salience, 0.5), reveals: 'behavior' as const } : { channel: c.channel, detail: c.detail, salience: Math.min(c.salience, 0.5), reveals: c.reveals }));
    return { ...e, visibility: 'private' as const, cues, provenance: 'rule' as const };
  });
  return { events: out, forced };
}

/**
 * Take back what a reply's leaking characters said: their claims, the world changes and the
 * propositions their events carry. The event itself stays (they did speak), marked, so the
 * inspector shows why it holds no knowledge.
 */
export function quarantine(events: EchoEvent[], violators: ActorId[], name: (id: ActorId) => string = (id) => id, reason = 'the reply guard found a knowledge leak'): { events: EchoEvent[]; quarantined: number } {
  if (!violators.length) return { events, quarantined: 0 };
  const bad = new Set(violators);
  let quarantined = 0;
  const out = events.map((e) => {
    const who = e.actors.find((a) => bad.has(a));
    if (!who) return e;
    quarantined++;
    // The words themselves would live on in every listener's memory and resurface in their packets:
    // what remains is that they spoke, not what they said.
    const { claims: _c, establishes: _s, infers: _i, common: _m, quote: _q, ...rest } = e;
    const action = `${name(who)} said something ${name(who)} could not have known (set aside)`;
    return { ...rest, action, cues: e.cues.map((c) => ({ channel: c.channel, detail: action, salience: c.salience, reveals: c.reveals })), quarantine: reason };
  });
  return { events: out as EchoEvent[], quarantined };
}
