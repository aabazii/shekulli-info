/**
 * Picks a section for a Facebook post. The editors' hashtags (#politikë, #ekonomi,
 * #kosovë, #botë, #sport, #kulturë, #opinion) decide; close typos of the longer tags
 * (#pilitikë, #ekonomj) count too. Keyword rules are only a fallback for untagged posts.
 *
 * JavaScript's \b treats "ë" and "ç" as non-letters, so a pattern like /\bkulturë\b/
 * never matched anything. Every rule below is compiled with a Unicode-aware boundary.
 */
const B = '(?:(?<![\\p{L}\\p{N}])(?=[\\p{L}\\p{N}])|(?<=[\\p{L}\\p{N}])(?![\\p{L}\\p{N}]))';
const rule = (re) => new RegExp(re.source.replace(/\\b/g, B), 'iu');

// Canonical hashtag → section, for typo matching (only tags of 6+ letters, distance 1)
const TAGS = {
  'politikë': 'Politikë', 'politike': 'Politikë', 'ekonomi': 'Ekonomi', 'kosovë': 'Kosovë', 'kosova': 'Kosovë',
  'kulturë': 'Kulturë', 'kulture': 'Kulturë', 'opinion': 'Opinion', 'futboll': 'Sport',
};

function editDistanceAtMost1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

function sectionFromTypoTag(text) {
  for (const m of text.matchAll(/#([\p{L}]{6,})/gu)) {
    const tag = m[1].toLowerCase();
    for (const [known, section] of Object.entries(TAGS)) {
      if (editDistanceAtMost1(tag, known)) return section;
    }
  }
  return null;
}

export function guessCategory(text) {
  const t  = (text || '').toLowerCase();
  const ht = (text || '');

  // 1. The editors' hashtags decide
  if (rule(/#politik|#qeveri|#kuvend|#parti|#zgjedhj|#opozit|#ps\b|#pd\b|#lsi\b|#ldk\b|#vv\b/i).test(ht)) return 'Politikë';
  if (rule(/#kosov|#prishtinë|#prizren|#peja|#mitrovica|#gjakova|#ferizaj|#gjilan|#deçan/i).test(ht)) return 'Kosovë';
  if (rule(/#sport|#futboll|#basketball|#basketboll|#tenis|#volejboll|#atletizëm|#formula1|#f1/i).test(ht)) return 'Sport';
  if (rule(/#ekonomi|#biznes|#financa|#turizëm/i).test(ht)) return 'Ekonomi';
  if (rule(/#botë|#ndërkombëtar|#nato|#eu\b|#onu\b|#ukrainë|#trump|#putin/i).test(ht)) return 'Botë';
  if (rule(/#kulture|#kulturë|#art|#muzikë|#film|#teatër/i).test(ht)) return 'Kulturë';
  if (rule(/#opinion|#koment|#editorial|#analiz/i).test(ht)) return 'Opinion';
  const typo = sectionFromTypoTag(ht);
  if (typo) return typo;

  // 2. Untagged posts: keyword rules. Topics first; Kosovo place names last, since a
  //    concert or a match in Prishtina is culture/sport news, not "Kosovë".
  if (rule(/\bpolitik|\bqeveri\b|\bkuvend\b|\bkryeministr|\bministr|\bdeputet|\bopozit|\bmazhorancë|\bkoalicion|\bzgjedhj|\bvotim\b|\breferendum|\bpresidenc|\bdekret\b|\breform\b|\bligj\b|\bamendament|\bkushtetut|\bedi\s*rama|\brama\b|\bbasha\b|\bberisha|\bvetëvendosje|\bvv\b|\bldk\b|\bpdk\b|\blsi\b/).test(t)) return 'Politikë';
  if (rule(/\bfutboll|\bbasketboll|\bvolejboll|\btenis\b|\batletizëm|\bgol\b|\bpenalti\b|\bstadium\b|\blojtarë|\btrajner\b|\btransferim\b|\bskuadër\b|\bserie\s*a|\bpremier\s*league|\bchampions\b|\bnba\b|\bfifa\b|\buefa\b|\bkampionat\b/).test(t)) return 'Sport';
  if (rule(/\bkulturë\b|\bart\b|\bmuzikë\b|\bkëngë\b|\bkëngëtar|\bfilm\b|\bteatër\b|\bekspozitë|\blibër\b|\bfestiv|\bkoncert\b|\balbum|\btrashëgimi|\binfluencer|\bcelebrit|\bviral\b/).test(t)) return 'Kulturë';
  if (rule(/\bbotë\b|\bndërkombëtar|\beuropë\b|\bbashkim\s*europian|\bnato\b|\bonu\b|\bshba\b|\bukrainë|\brusi\b|\bizrael|\bpalestin|\bgaza\b|\btrump\b|\bputin\b|\bzelenski|\bmacron\b|\berdogan\b|\bkinë\b/).test(t)) return 'Botë';
  if (rule(/\bekonomi|\bbiznes\b|\bbanka\b|\binflacion|\bturizëm|\beksport|\bimport\b|\binvestim|\bkompani\b|\btatim\b|\btregti\b|\bpunësim|\bpapunësi|\bpagë\b/).test(t)) return 'Ekonomi';
  if (rule(/\bkosov|\bprishtinë|\bprizren|\bpejë\b|\bmitrovicë|\bgjakovë|\bferizaj|\bgjilan|\bdeçan|\brahovec|\bsuharekë|\bvushtrri|\bpodujevë|\bkamenicë|\bkurti\b|\bvjosa\b|\bosmani\b/).test(t)) return 'Kosovë';
  if (rule(/\bopinion\b|\bkoment\b|\beditorial|\banaliz|\bdebat\b/).test(t)) return 'Opinion';
  if (rule(/\bulqin|\bmali i zi|\bmontenegro|\btivari|\bpodgoricë|\bbeogradi|\bserbë|\bbosnjë|\bmaqedoni|\bgreqi\b|\bitali\b|\bgjermani\b|\bfranc\b|\bspanj\b|\bangli\b|\bbritani\b/).test(t)) return 'Botë';
  return 'Lajme';
}
