/**
 * Function words that say nothing about what a memory is about, in English and German (the two
 * languages stories are most often written in here). Words of three letters or more only: shorter
 * ones are never content words anyway.
 */
const EN = 'the and for with that this was were had has have his her him she they them their you your from into onto about over under then than when what which who whom whose where while after before again also just very more most some any each other such only own same not but are its it’s it\'s one two there here said says told asked';

const DE = [
  'der die das den dem des ein eine einen einem einer eines und oder aber doch denn sondern als wie wenn weil dass daß ob',
  'ich mich mir wir uns ihr euch sie ihm ihn ihnen sich du dich dir mein meine meinen meinem meiner dein deine deinen deinem deiner sein seine seinen seinem seiner ihre ihren ihrem ihrer unser unsere euer eure',
  'ist sind war waren bin bist hat haben hatte hatten hast habe wird werden wurde wurden würde würden kann können konnte konnten muss müssen musste soll sollte will wollte',
  'nicht kein keine keinen keinem keiner auch noch schon nur sehr mehr dann da dort hier jetzt nun so zu zum zur vom von mit bei aus auf an am im in ins für über unter vor nach bis durch gegen ohne um',
  'was wer wen wem wessen wo wohin woher warum weshalb dies diese dieser dieses diesen diesem jene jener man etwas nichts alles alle allem allen jeder jede jedes',
  'sagte sagt fragte fragt meinte meint gesagt gefragt hatte immer wieder eben mal ganz gar sowie damit dabei dazu darauf darüber davon',
].join(' ');

// German words that are also English content words stay searchable ("war", "hat", "man", "die",
// "den", "bin", "dies", "mal", "gar"): losing them would hurt English stories more than keeping
// them hurts German ones (BM25 already discounts words that are everywhere).
const CLASH = new Set(['war', 'hat', 'man', 'die', 'den', 'bin', 'dies', 'mal', 'gar']);

export const STOP_WORDS: ReadonlySet<string> = new Set([...EN.split(/\s+/), ...DE.split(/\s+/).filter((w) => !CLASH.has(w))].filter(Boolean));
