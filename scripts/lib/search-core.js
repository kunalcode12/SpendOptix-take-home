// planner search - shared by the CLI (scripts/search.js) and the web demo (copied to web/ by build-web.js)
// no node-only imports in here on purpose.
//
// idea: split the query into
//   filters        -> language + device are hard (wrong language = different product),
//                     category + floor are soft (miss one of those and it shows as a near miss)
//                     removed / restricted rows never show as results
//   ranking        -> main language vs one-of-many, ready vs needs-check, own seat verified, app vs web for "mobile"
//   can't answer   -> geography and audience, because the data doesn't have it (and say so)

export const LANG_NAMES = {
  hi: 'Hindi', en: 'English', mr: 'Marathi', bn: 'Bengali', ta: 'Tamil', te: 'Telugu', kn: 'Kannada',
  ml: 'Malayalam', gu: 'Gujarati', pa: 'Punjabi', or: 'Odia', as: 'Assamese', ur: 'Urdu',
};
const LANG_WORDS = {
  hindi: 'hi', english: 'en', marathi: 'mr', bengali: 'bn', bangla: 'bn', tamil: 'ta', telugu: 'te', kannada: 'kn',
  malayalam: 'ml', gujarati: 'gu', punjabi: 'pa', odia: 'or', oriya: 'or', assamese: 'as', urdu: 'ur',
};
const CATEGORY_WORDS = { news: 'News', entertainment: 'Entertainment', ott: 'Entertainment', sports: 'Sports', gaming: 'Gaming', games: 'Gaming', jobs: 'Jobs' };

// ISO 3166-2 codes - that's what bid requests carry (device.geo.region)
const STATES = [
  ['uttar pradesh', 'IN-UP'], ['madhya pradesh', 'IN-MP'], ['andhra pradesh', 'IN-AP'], ['himachal pradesh', 'IN-HP'],
  ['arunachal pradesh', 'IN-AR'], ['tamil nadu', 'IN-TN'], ['west bengal', 'IN-WB'], ['bihar', 'IN-BR'],
  ['maharashtra', 'IN-MH'], ['delhi', 'IN-DL'], ['rajasthan', 'IN-RJ'], ['gujarat', 'IN-GJ'], ['karnataka', 'IN-KA'],
  ['kerala', 'IN-KL'], ['telangana', 'IN-TG'], ['punjab', 'IN-PB'], ['haryana', 'IN-HR'], ['odisha', 'IN-OD'],
  ['assam', 'IN-AS'], ['jharkhand', 'IN-JH'], ['chhattisgarh', 'IN-CT'], ['uttarakhand', 'IN-UK'], ['goa', 'IN-GA'],
];
const STATE_SHORT = { up: 'IN-UP', mp: 'IN-MP', ap: 'IN-AP', hp: 'IN-HP', tn: 'IN-TN', wb: 'IN-WB' };

export function parseQuery(text) {
  const s = ' ' + String(text).toLowerCase().replace(/[–—]/g, '-').replace(/\s+/g, ' ') + ' ';
  const q = { raw: text, language: null, category: null, device: null, state: null, stateName: null, gender: null, age: null, maxFloor: null };

  for (const [w, code] of Object.entries(LANG_WORDS)) if (new RegExp(`\\b${w}\\b`).test(s)) { q.language = code; break; }
  for (const [w, c] of Object.entries(CATEGORY_WORDS)) if (new RegExp(`\\b${w}\\b`).test(s)) { q.category = c; break; }

  if (/\b(ctv|connected tv|smart tv)\b/.test(s)) q.device = 'ctv';
  else if (/\b(in-app|apps?)\b/.test(s)) q.device = 'app';
  else if (/\b(mobile|smartphone|phone|mweb)\b/.test(s)) q.device = 'mobile';
  else if (/\bdesktop\b/.test(s)) q.device = 'desktop';

  for (const [name, code] of STATES) if (s.includes(` ${name}`)) { q.state = code; q.stateName = name.replace(/\b\w/g, c => c.toUpperCase()); break; }
  if (!q.state) {
    for (const [abbr, code] of Object.entries(STATE_SHORT)) {
      if (new RegExp(`\\b${abbr}\\b(?!\\s*to)`).test(s)) { q.state = code; q.stateName = STATES.find(x => x[1] === code)[0].replace(/\b\w/g, c => c.toUpperCase()); break; }
    }
  }

  const g = s.match(/\b(women|woman|female|females|men|man|male|males)\b/);
  if (g) q.gender = /^(wom|fem)/.test(g[1]) ? 'female' : 'male';
  const a = s.match(/\b(1[3-9]|[2-6]\d)\s*(?:-|to)\s*([2-6]\d)\b/);
  if (a) q.age = [Number(a[1]), Number(a[2])];
  const f = s.match(/(?:under|below|less than|<|max|upto|up to)\s*(?:rs\.?|₹|inr)?\s*(\d+)/);
  if (f) q.maxFloor = Number(f[1]);
  return q;
}

export function chips(q) {
  const out = [];
  if (q.language) out.push({ label: `Language: ${LANG_NAMES[q.language]}`, applied: true });
  if (q.category) out.push({ label: `Category: ${q.category}`, applied: true });
  if (q.device) out.push({ label: `Device: ${q.device}`, applied: true });
  if (q.maxFloor != null) out.push({ label: `Floor under Rs ${q.maxFloor}`, applied: true });
  if (q.state) out.push({ label: `Geo: ${q.stateName} (${q.state})`, applied: false });
  if (q.gender || q.age) out.push({ label: `Audience: ${q.gender ? (q.gender === 'female' ? 'women' : 'men') : 'people'}${q.age ? ` ${q.age[0]}-${q.age[1]}` : ''}`, applied: false });
  return out;
}

const maxOf = arr => Math.max(0, ...arr.filter(x => typeof x === 'number'));
const uniqNums = arr => [...new Set(arr)];

export function runSearch(rows, q) {
  const results = [];
  const near = [];
  const excluded = [];

  for (const r of rows) {
    if (r.status === 'removed' || r.status === 'restricted') {
      excluded.push({ row: r, reasons: [r.status_reason] });
      continue;
    }
    const fails = [];   // soft: category, floor -> one of these and it's a near miss
    const hard = [];    // hard: wrong language or wrong device -> never a near miss, it's just a different product
    const why = [];
    const notes = [];
    let score = 0;

    if (q.language) {
      const name = LANG_NAMES[q.language];
      if (!r.languages.includes(q.language)) hard.push(`not in ${name} (${r.languages.map(l => LANG_NAMES[l] || l).join(', ')})`);
      else if (r.primary_language === q.language) { why.push(`${name} is the main language`); score += 3; }
      else { why.push(`${name} is 1 of ${r.languages.length} languages`); score += 1; }
    }
    if (q.category) {
      if (!r.category.toLowerCase().includes(q.category.toLowerCase())) fails.push(`category is ${r.category}`);
      else why.push(r.category);
    }
    if (q.device === 'mobile') {
      if (r.environment === 'ctv') hard.push('CTV only');
      else if (r.environment === 'web') notes.push("web row mixes mobile web and desktop, mobile share unknown");
      else { why.push('mobile app'); score += 1; }
    } else if (q.device === 'app' && r.environment !== 'app') hard.push(`not an app (${r.environment})`);
    else if (q.device === 'ctv' && r.environment !== 'ctv') hard.push('not CTV');
    else if (q.device === 'desktop' && r.environment !== 'web') hard.push('not web');

    if (q.maxFloor != null) {
      const floors = r.floor_cpm_inr_reported || [];
      if (!floors.length) fails.push('no floor in the export');
      else if (!(Math.min(...floors) < q.maxFloor)) fails.push(`floor Rs ${floors.join(' / ')}`);
      else {
        why.push(`floor Rs ${uniqNums(floors).join(' / ')}`);
        if (r.floor_note) notes.push(r.floor_note);
      }
    }
    if (r.status === 'ready') score += 2;
    if (r.own_seat_on && r.own_seat_on.length) { score += 1; why.push('sold by the publisher\'s own seat'); }
    if (r.status === 'check') notes.push(`needs check: ${r.status_reason}`);

    const item = { row: r, score, why, notes, fails };
    if (!hard.length && !fails.length) results.push(item);
    else if (!hard.length && fails.length === 1) near.push(item);
    else excluded.push({ row: r, reasons: [...hard, ...fails], notRelevant: true });
  }

  results.sort((a, b) => b.score - a.score || maxOf(b.row.reach_m_reported) - maxOf(a.row.reach_m_reported));
  near.sort((a, b) => b.score - a.score);

  const cantAnswer = [];
  if (q.state) {
    cantAnswer.push(`${q.stateName}: the data has no state split, so I can't say how much of any property's audience is in ${q.stateName}. Needs geo from the bid stream (device.geo.region = ${q.state}) per property.`);
  }
  if (q.gender || q.age) {
    const who = `${q.gender === 'female' ? 'women' : q.gender === 'male' ? 'men' : 'people'}${q.age ? ` ${q.age[0]}-${q.age[1]}` : ''}`;
    cantAnswer.push(`${who}: only tv9hindi.com has an audience split, and it gives gender and age separately, so even there "${who}" can't be worked out. Needs a gender x age table per property.`);
  }
  return { results, near, excluded, cantAnswer };
}
