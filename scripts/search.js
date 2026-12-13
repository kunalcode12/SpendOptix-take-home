// npm run search
// npm run search -- "Hindi news, mobile, Uttar Pradesh, women 25-34, floor under Rs 100"
//
// planner search over the cleaned data. Same logic as the web demo (scripts/lib/search-core.js).
import fs from 'node:fs';
import { p, readJson } from './lib/util.js';
import { parseQuery, chips, runSearch } from './lib/search-core.js';

const DEFAULT_QUERY = 'Hindi news, mobile, Uttar Pradesh, women 25-34, floor under Rs 100';
const text = process.argv.slice(2).join(' ').trim() || DEFAULT_QUERY;

const file = p('data', 'clean', 'clean.json');
if (!fs.existsSync(file)) {
  console.log('no data/clean/clean.json yet - run `npm run clean` first');
  process.exit(1);
}
const data = readJson(file);
const q = parseQuery(text);
const { results, near, excluded, cantAnswer } = runSearch(data.inventory, q);

const reach = r => r.reach_m_reported.length ? `${r.reach_m_reported.join(' / ')}M reported` : 'no reach';
const floor = r => r.floor_cpm_inr_reported.length ? `Rs ${[...new Set(r.floor_cpm_inr_reported)].join(' / ')}` : 'no floor';

console.log(`\nquery:   "${text}"`);
console.log(`filters: ${chips(q).map(c => (c.applied ? c.label : `${c.label} -> can't filter on this`)).join(' | ')}`);

console.log(`\nRESULTS (${results.length})`);
results.forEach((x, i) => {
  const r = x.row;
  console.log(`\n${i + 1}. ${r.property}   [${r.status}]   ${reach(r)}, floor ${floor(r)}`);
  console.log(`   why: ${x.why.join(', ')}`);
  for (const n of x.notes) console.log(`   ! ${n}`);
});

console.log(`\nNEAR MISSES (${near.length}) - one thing doesn't match`);
for (const x of near) console.log(`- ${x.row.property}: ${x.fails.join('; ')}`);

const hidden = excluded.filter(x => !x.notRelevant);
console.log(`\nHIDDEN (${hidden.length}) - removed or restricted, shown so nothing disappears silently`);
for (const x of hidden) console.log(`- ${x.row.property} [${x.row.status}]: ${x.reasons.join('; ')}`);
console.log(`\n(${excluded.length - hidden.length} more are a different language / device, or miss on two things)`);

if (cantAnswer.length) {
  console.log(`\nCAN'T ANSWER YET`);
  for (const c of cantAnswer) console.log(`- ${c}`);
}
console.log('');
