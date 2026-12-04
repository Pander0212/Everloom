/**
 * Logic errors found in the December 2026 review, each pinned by a test that failed before the fix.
 */
import { describe, expect, it } from 'vitest';
import { echo, fallbackSummary } from '../src/index.js';
import { ev, here, P, persp } from './echo-helpers.js';

describe('ECHO review fixes', () => {
  it('a newer sighting of the same thing replaces the older one instead of contesting it', () => {
    const proj = echo.project([
      ev({ actors: ['anna'], action: 'Anna put the ring in her bag', establishes: [P('ring', 'location', 'bag')], observers: here('anna', 'ben') }, 1),
      ev({ actors: ['anna'], action: 'Anna set the ring on the table', establishes: [P('ring', 'location', 'table')], observers: here('anna', 'ben') }, 2),
    ]);
    const ben = proj.inBeliefs('ben').filter((b) => b.prop.s === 'ring');
    expect(ben.map((b) => b.prop.o)).toEqual(['table']);
    expect(ben[0].contested).toBeFalsy();
    const old = [...proj.beliefs.values()].find((b) => b.owner === 'ben' && b.prop.o === 'bag')!;
    expect(old.status).toBe('out');
    expect(old.outReason).toBe('saw it change');
    // Two people TELLING different things still stay side by side as contested.
    const told = echo.project([
      ev({ actors: ['anna'], type: 'speech', action: 'Anna says the ring is in the well', claims: [{ prop: P('ring', 'location', 'well'), text: 'the ring is in the well' }], observers: here('anna', 'ben') }, 1),
      ev({ actors: ['carl'], type: 'speech', action: 'Carl says the ring is in the mill', claims: [{ prop: P('ring', 'location', 'mill'), text: 'the ring is in the mill' }], observers: here('carl', 'ben') }, 2),
    ]);
    expect(told.inBeliefs('ben').filter((b) => b.prop.s === 'ring').every((b) => b.contested)).toBe(true);
  });

  it('a denial closes only the value it names', () => {
    const proj = echo.project([
      ev({ action: 'The door stands open', establishes: [P('door', 'state', 'open')] }, 1),
      ev({ action: 'The door is not locked', establishes: [P('door', 'state', 'locked', true)] }, 2),
    ]);
    expect(proj.factAt('door', 'state').map((f) => `${f.neg ? '!' : ''}${f.o}`).sort()).toEqual(['!locked', 'open']);
    expect(proj.isCanonical(P('door', 'state', 'open'))).toBe(true);
  });

  it('a promise is closed by the words of the extraction, and only for who saw it', () => {
    const cfg = { names: { anna: 'Anna', ben: 'Ben', carl: 'Carl' } };
    const xc = { storyId: 'story', messageId: 'm2', swipeId: 0, seqBase: 2, occurredAt: 20, recordedAt: 0, locationId: 'hall', observers: here('anna', 'carl'), sourceMessageIds: ['m2'], resolve: (n: string) => n.toLowerCase() };
    const { events } = echo.parseEchoEvents([{ type: 'action', actors: ['Anna'], action: 'Anna returns the silver dagger to Ben', kept: 'return the silver dagger' }], xc);
    expect(events[0].commitmentUpdate).toEqual({ what: 'return the silver dagger', status: 'kept', by: 'anna' });
    const proj = echo.project([
      ev({ actors: ['anna'], type: 'promise', action: 'Anna promised Ben to return his silver dagger by dawn', recipients: ['ben'], commitment: { id: 'c1', by: 'anna', to: ['ben'], what: 'return the silver dagger by dawn' }, observers: here('anna', 'ben', 'carl') }, 1),
      events[0],
    ], cfg);
    expect(proj.commitments.get('c1')!.status).toBe('kept');
    // Carl saw it kept; Ben was not there and still waits on it.
    const view = (who: string) => echo.authorize(proj, persp(who)).commitments.find((c) => c.id === 'c1')!;
    expect(view('carl').status).toBe('kept');
    expect(view('ben').status).toBe('open');
    expect(view('anna').status).toBe('kept');
  });

  it('a promise update with words that match nothing changes nothing', () => {
    const proj = echo.project([
      ev({ actors: ['anna'], type: 'promise', action: 'Anna promised to feed the horses', commitment: { id: 'c1', by: 'anna', to: ['ben'], what: 'feed the horses' }, observers: here('anna', 'ben') }, 1),
      ev({ actors: ['anna'], action: 'Anna paid the smith', commitmentUpdate: { what: 'pay the smith his silver', status: 'broken', by: 'anna' }, observers: here('anna', 'ben') }, 2),
    ]);
    expect(proj.commitments.get('c1')!.status).toBe('open');
  });

  it('manual events get ids that stay unique after a restart', () => {
    const base = { storyId: 's', messageId: null, swipeId: null, seqBase: 1, occurredAt: 0, locationId: null, observers: [], sourceMessageIds: [], resolve: () => null };
    const a = echo.parseEchoEvents([{ action: 'Something happened here' }], { ...base, recordedAt: 1_000 }).events[0];
    const b = echo.parseEchoEvents([{ action: 'Something else happened' }], { ...base, recordedAt: 2_000 }).events[0];
    expect(a.id).not.toBe(b.id);
    expect(a.id).toContain((1_000).toString(36));
  });

  it('the guard treats someone who saw only part of a moment as not knowing the rest', () => {
    const names = { player: 'Rin', dwarf: 'Gravitas' };
    const proj = echo.project([
      ev({
        actors: ['player'],
        visibility: 'private',
        action: 'Rin hid the forged letter of credit in the drawer',
        cues: [{ channel: 'sight', detail: 'Rin slid something into the drawer', salience: 0.9, reveals: 'behavior' }],
        observers: here('player', 'dwarf'),
        messageId: 'm3',
      }, 3),
    ], { names });
    const ms = echo.privateMoments(proj, ['dwarf'], names);
    expect(ms).toHaveLength(1);
    expect(ms[0].unaware).toEqual(['dwarf']);
    expect(ms[0].partial).toEqual({ dwarf: 'Rin slid something into the drawer' });
    // He may say what he saw; naming the letter is what the guard looks at.
    expect(ms[0].terms).not.toContain('drawer');
    expect(echo.guardCandidates(ms, '"I saw you put something in the drawer."')).toHaveLength(0);
    expect(echo.guardCandidates(ms, '"A forged letter of credit, was it?"')).toHaveLength(1);
    expect(echo.guardPrompt(echo.guardCandidates(ms, 'forged letter credit'), 'x', names)[1].content).toContain('Gravitas only noticed');
    expect(echo.historyNote(ms, names)).toContain('Gravitas only noticed');
  });

  it('German questions reach for the past like English ones', () => {
    const now = 10 * 1440 + 600;
    const q = echo.understand('Erinnerst du dich an gestern? Was hast du mir versprochen?', { entities: {} }, now);
    expect(q.recallNeed).toBeGreaterThanOrEqual(0.7);
    expect(q.temporal.find((t) => t.phrase === 'gestern')?.window).toEqual([9 * 1440, 10 * 1440]);
    expect(echo.understand('Das war vor drei Tagen', { entities: {} }, now).temporal[0].window).toEqual([6 * 1440, 8 * 1440 + 1440]);
    expect(echo.understand('Was geschah vor dem Streit?', { entities: {} }, now).temporal[0]).toMatchObject({ relation: 'before', anchor: 'streit' });
    expect(echo.understand('Die Nacht am See', { entities: {} }, now).temporal[0]).toMatchObject({ anchor: 'see' });
    // German function words are not search words; German content words are.
    expect(echo.understand('Und dann hat sie mir den alten Ring gegeben', { entities: {} }, now).words).toEqual(expect.arrayContaining(['alten', 'ring', 'gegeben']));
    expect(echo.understand('Und dann hat sie mir den alten Ring gegeben', { entities: {} }, now).words).not.toContain('und');
    // Winter vs Sommer interfere the same way winter vs summer do.
    expect(echo.attributesOf('Damals im Sommer am See')).toContain('summer');
  });

  it('a fallback summary never comes back empty because its first line is long', () => {
    const long = 'word '.repeat(300).trim();
    const s = fallbackSummary([{ text: long, importance: 1 }], 100);
    expect(s.length).toBeGreaterThan(50);
    expect(s.length).toBeLessThanOrEqual(100);
  });
});

describe('ECHO write-path rules (NEXT.md 3 and 4)', () => {
  const names = { player: 'Rin', dwarf: 'Gravitas', miki: 'Miki' };
  const slip = () =>
    ev({
      actors: ['player'],
      action: 'Rin slipped the black iron key into her boot',
      cues: [{ channel: 'sight', detail: 'Rin slipped the black iron key into her boot', salience: 0.9, reveals: 'content', props: [P('key', 'location', 'boot')] }],
      establishes: [P('key', 'location', 'boot')],
      observers: here('player', 'dwarf'),
    }, 5);

  it('finds hidden actions in English and German', () => {
    expect(echo.hiddenSentences('I wave at Miki. While nobody is looking, I slip the key into my boot.')).toEqual(['While nobody is looking, I slip the key into my boot.']);
    expect(echo.hiddenSentences('Heimlich stecke ich den Schlüssel in meinen Stiefel.')).toHaveLength(1);
    expect(echo.hiddenSentences('Ich flüstere Miki etwas zu.')).toHaveLength(1);
    expect(echo.hiddenSentences('Als niemand hinsieht, nehme ich den Brief.')).toHaveLength(1);
    expect(echo.hiddenSentences('Ohne dass es jemand merkt, verschwinde ich.')).toHaveLength(1);
    expect(echo.hiddenSentences('I walk to the bar and order an ale.')).toEqual([]);
    expect(echo.hiddenSentences('Ich gehe zur Theke und bestelle ein Bier.')).toEqual([]);
  });

  it('an action the player called hidden is private even when the extraction said public', () => {
    const before = echo.project([slip()], { names });
    expect(before.inBeliefs('dwarf').some((b) => b.prop.o === 'boot')).toBe(true);
    const { events, forced } = echo.applyHiddenRule([slip()], 'While nobody is looking, I slip the key into my boot.');
    expect(forced).toBe(1);
    expect(events[0].visibility).toBe('private');
    const after = echo.project(events, { names });
    // The dwarf may notice a movement; he does not learn where the key went.
    expect(after.inBeliefs('dwarf').some((b) => b.prop.o === 'boot')).toBe(false);
    expect(JSON.stringify(after.units.filter((u) => u.owner === 'dwarf'))).not.toContain('key');
    expect(after.inBeliefs('player').some((b) => b.prop.o === 'boot')).toBe(true);
    // Other things the player did in the same turn stay public.
    const wave = ev({ actors: ['player'], action: 'Rin waved at Miki across the room', observers: here('player', 'miki') }, 6);
    expect(echo.applyHiddenRule([wave], 'I wave at Miki. While nobody is looking, I slip the key into my boot.').forced).toBe(0);
  });

  it('a leak the guard caught does not become knowledge', () => {
    const leak = ev({
      actors: ['dwarf'],
      type: 'speech',
      action: 'Gravitas said the black iron key is in Rin\'s boot',
      quote: 'Your key is in your boot, lass.',
      claims: [{ prop: P('key', 'location', 'boot'), text: 'the key is in Rin\'s boot' }],
      establishes: [P('key', 'location', 'boot')],
      observers: here('player', 'dwarf', 'miki'),
    }, 7);
    const { events, quarantined } = echo.quarantine([leak], ['dwarf'], (id) => (names as Record<string, string>)[id] ?? id);
    expect(quarantined).toBe(1);
    const proj = echo.project(events, { names });
    expect(proj.inBeliefs('miki').some((b) => b.prop.s === 'key')).toBe(false);
    expect(JSON.stringify(proj.units)).not.toContain('boot');
    expect(events[0].action).toContain('could not have known');
    expect(events[0].quarantine).toBeTruthy();
  });
});

describe('ECHO dossier (NEXT.md 5)', () => {
  it('keeps lasting memories about who is here in the packet, whatever is being talked about', () => {
    const names = { ben: 'Ben', anna: 'Anna', player: 'Rin' };
    const proj = echo.project([
      ev({ actors: ['ben'], type: 'speech', recipients: ['anna'], action: 'Ben borrowed forty silver from Anna and swore to repay it by the harvest', importance: 2, observers: here('ben', 'anna') }, 1),
      ev({ actors: ['anna'], action: 'Anna fed the goats', observers: here('anna') }, 2),
      ev({ actors: ['anna'], action: 'Anna mended the fence by the river', observers: here('anna') }, 3),
    ], { names });
    const view = echo.authorize(proj, persp('anna'));
    const q = echo.understand('What a lovely sunny morning for the market.', { entities: { ben: ['Ben'] } }, 400);
    const scene = { now: 400, present: ['anna', 'ben'], locationId: 'hall' };
    const without = echo.compilePacket({ view, query: q, scene, names });
    const withIt = echo.compilePacket({ view, query: q, scene, names, dossier: true });
    expect(withIt.text).toContain('forty silver');
    expect(withIt.lines.find((l) => l.section === 'dossier')?.text).toContain('about Ben');
    expect(without.lines.some((l) => l.section === 'dossier')).toBe(false);
    // Ben gone: no dossier line about him.
    expect(echo.compilePacket({ view, query: q, scene: { ...scene, present: ['anna'] }, names, dossier: true }).lines.some((l) => l.section === 'dossier')).toBe(false);
    // Another character's dossier never holds what they didn't perceive.
    const carlView = echo.authorize(proj, persp('carl'));
    expect(echo.compilePacket({ view: carlView, query: q, scene: { ...scene, present: ['carl', 'ben'] }, names, dossier: true }).text).not.toContain('silver');
  });
});

describe('ECHO recall check (NEXT.md 6)', () => {
  const line = (text: string, section: 'memories' | 'dossier' = 'memories') => ({ section, text, source: 'mu:x', reason: '', priority: 10 });
  const packet = { lines: [line('Ben borrowed forty silver from Anna by the harvest — was there; about who is being discussed')] };
  it('only when the turn reaches for the past and the reply ignores the memory', () => {
    expect(echo.memoryText(packet.lines[0].text)).toBe('Ben borrowed forty silver from Anna by the harvest');
    const asked = { recallNeed: 0.7 };
    expect(echo.recallCandidates(packet, { recallNeed: 0 }, 'Anna shrugs.')).toEqual([]);
    expect(echo.recallCandidates(packet, asked, '"Forty silver, Ben. Borrowed, not given."')).toEqual([]);
    expect(echo.recallCandidates(packet, asked, 'Anna shrugs and talks about the weather.')).toHaveLength(1);
    expect(echo.recallCandidates({ lines: [] }, asked, 'Anna shrugs.')).toEqual([]);
  });
  it('reads the judge and words the rewrite', () => {
    expect(echo.parseRecallCheck('{"used": false}')).toBe(true);
    expect(echo.parseRecallCheck('{"used": true}')).toBe(false);
    expect(echo.parseRecallCheck('no idea')).toBe(false);
    const c = echo.recallCandidates(packet, { recallNeed: 1 }, 'Anna shrugs.');
    expect(echo.recallRepairInstruction(c, 'Anna')).toContain('- Ben borrowed forty silver');
    expect(echo.recallCheckPrompt(c, 'x', 'Anna', 'Erinnerst du dich?')[1].content).toContain('Erinnerst du dich?');
  });
});
