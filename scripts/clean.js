// npm run clean
// data/raw/* + registry/properties.json + evidence/verification.json  ->  data/clean/*
//
// 1. runs the checks I'd want on every new export and prints them
// 2. matches every raw row to one property in the registry (name + environment)
// 3. writes one cleaned row per property. Language / environment / IDs fixed,
//    reach + floor kept as reported but flagged
// 4. writes the issue log, the row mapping and a cleaned audience split
//
// rule I tried to stick to: never make up a number. If something looks wrong it gets a flag, not a new value.

import fs from 'node:fs';
import { p, readCsv, writeCsv, readJson, writeJson, SNAPSHOT_DATE } from './lib/util.js';
import { LANG_NAMES } from './lib/search-core.js';

const OUT = p('data', 'clean');
const USD_INR = 87; // only used to sanity check the one odd floor, not to convert anything

const raw = readCsv(p('data', 'raw', 'discover_inventory_export.csv'))
  .map(r => ({ ...r, row: Number(r.row), reach: Number(r.reach_m), floor: Number(r.floor_cpm_inr) }));
const audience = readCsv(p('data', 'raw', 'audience_split_tv9hindi.csv'))
  .map(a => ({ ...a, reach: Number(a.reach_m), share: Number(a.share_pct) }));
const registry = readJson(p('registry', 'properties.json')).properties;
const log = readJson(p('registry', 'issues.json'));

const evPath = p('evidence', 'verification.json');
const evidence = fs.existsSync(evPath) ? readJson(evPath) : null;
if (!evidence) console.log('note: no evidence/verification.json yet (run `npm run verify`), seller columns will be empty\n');
const evidenceFor = id => evidence?.properties.find(x => x.id === id) || null;

// ---------- helpers ----------
const uniq = arr => [...new Set(arr)];
const groupBy = (arr, fn) => arr.reduce((acc, x) => ((acc[fn(x)] ||= []).push(x), acc), {});
const times09 = v => Math.abs(v / 0.9 - Math.round(v / 0.9)) < 1e-6; // 31.5 -> 35 x 0.9
const isDomain = s => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s.trim());
const ascii = s => String(s).replace(/₹\s*/g, 'Rs ').replace(/[–—]/g, '-');

// platform + environment -> one of web / app / ctv
function envOf(r) {
  const s = `${r.platform} ${r.environment}`.toLowerCase();
  if (s.includes('ctv')) return 'ctv';
  if (s.includes('web')) return 'web';
  return 'app';
}

// words that don't identify a brand, so "Way2News - Short News App" and "Way2News" share "way2news"
const GENERIC = new Set(['news', 'app', 'short', 'daily', 'dainik', 'live', 'the', 'com', 'www', 'india', 'hindi']);
const brandTokens = name => name.toLowerCase().replace(/\.(com|in|net|org|tv)$/, '')
  .split(/[^a-z0-9]+/).filter(t => t.length >= 3 && !GENERIC.has(t));

const LANG_BY_NAME = Object.fromEntries(Object.entries(LANG_NAMES).map(([code, name]) => [name.toLowerCase(), code]));
// "Telugu, Tamil, + Hindi" -> te, ta, hi.  "Multilingual" -> ?multilingual (not a language)
const parseLangs = s => s.split(/[,+]/).map(x => x.trim().toLowerCase()).filter(Boolean).map(x => LANG_BY_NAME[x] || `?${x}`);
const langName = c => LANG_NAMES[c] || c;

// =====================================================================
// 1. checks on the raw export
// =====================================================================
const checks = [];
const check = (name, rows, detail) => checks.push({ check: name, rows: rows.join(', '), detail });

const nameOnly = raw.filter(r => !isDomain(r.site_or_app));
check('no stable ID', nameOnly.map(r => r.row),
  `${raw.length - nameOnly.length} rows are domains, ${nameOnly.length} are just names. No bundle ID or store ID anywhere, so apps can't be matched to app-ads.txt or deduped safely`);

// same brand more than once: group rows that share a brand word
const parent = raw.map((_, i) => i);
const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
for (let i = 0; i < raw.length; i++) {
  for (let j = i + 1; j < raw.length; j++) {
    const a = brandTokens(raw[i].site_or_app), b = brandTokens(raw[j].site_or_app);
    if (a.some(t => b.includes(t))) parent[find(j)] = find(i);
  }
}
const brandGroups = Object.values(groupBy(raw, r => find(raw.indexOf(r)))).filter(g => g.length > 1);
for (const g of brandGroups) {
  const rows = g.map(r => r.row);
  // same environment and not two different domains -> probably the same thing listed twice
  const dupe = g.some((a, i) => g.slice(i + 1).some(b => envOf(a) === envOf(b) && !(isDomain(a.site_or_app) && isDomain(b.site_or_app))));
  if (dupe) {
    check('probable duplicate', rows, `${g.map(r => `"${r.site_or_app}"`).join(' and ')}: same brand, same environment (${envOf(g[0])}), but reach ${g.map(r => r.reach).join(' vs ')}, format ${uniq(g.map(r => r.media_type)).join(' vs ')}, language ${g.map(r => `"${r.language}"`).join(' vs ')}`);
  } else {
    check('same brand, separate properties', rows, `${g.map(r => `${r.site_or_app} (${envOf(r)})`).join(', ')}: not duplicates, but their reach overlaps so it can't be added up`);
  }
}

const fit = raw.filter(r => times09(r.reach));
const tv9Reach = audience[0]?.reach;
check('reach = round number x 0.9', fit.map(r => r.row),
  `${fit.length} of ${raw.length} rows (by chance you'd expect ~${(raw.length / 9).toFixed(1)}): ${fit.map(r => `${r.reach}=${Math.round(r.reach / 0.9)}x0.9`).join(', ')}.` +
  `${times09(tv9Reach) ? ` The audience view's ${tv9Reach}M for ${audience[0].site} fits too.` : ''} Rows that don't fit: ${raw.filter(r => !times09(r.reach)).map(r => r.reach).join(', ')}`);

const floorCounts = Object.entries(groupBy(raw, r => r.floor)).sort((a, b) => b[1].length - a[1].length);
const defaultFloor = Number(floorCounts[0][0]);
const atDefault = floorCounts[0][1];
check('same floor on most rows', atDefault.map(r => r.row),
  `Rs ${defaultFloor} on ${atDefault.length} of ${raw.length} rows, across very different properties and both formats. Looks like a default, not a real floor`);

const displayFloors = raw.filter(r => /display/i.test(r.media_type)).map(r => r.floor).sort((a, b) => a - b);
const displayMedian = displayFloors[Math.floor(displayFloors.length / 2)];
const video = raw.filter(r => /video/i.test(r.media_type));
const cheapVideo = video.filter(r => r.floor <= displayMedian);
if (cheapVideo.length) {
  const others = video.filter(r => !cheapVideo.includes(r)).map(r => r.floor);
  check('video priced like display', cheapVideo.map(r => r.row),
    `${cheapVideo.map(r => `${r.site_or_app} video at Rs ${r.floor}`).join(', ')}; other video rows are Rs ${Math.min(...others)}-${Math.max(...others)}, display median is Rs ${displayMedian}`);
}

const oddFloor = raw.filter(r => r.floor % 10 !== 0);
if (oddFloor.length) {
  check('non-round floor', oddFloor.map(r => r.row),
    oddFloor.map(r => `Rs ${r.floor} is the only floor that isn't a multiple of 10. Rs ${r.floor} / ${USD_INR} = $${(r.floor / USD_INR).toFixed(2)}, so it looks like a USD floor converted at some point (rate and date unknown)`).join('; '));
}

const messyLang = raw.filter(r => r.language.includes('+') || parseLangs(r.language).some(c => c.startsWith('?')));
check('language field is not a list of languages', messyLang.map(r => r.row), messyLang.map(r => `row ${r.row} "${r.language}"`).join(', '));

const multiEnv = raw.filter(r => r.environment.includes(','));
check('two values in one field', multiEnv.map(r => r.row), `environment = ${uniq(multiEnv.map(r => `"${r.environment}"`)).join(', ')}`);

const ott = raw.filter(r => /ott/i.test(`${r.platform} ${r.environment}`));
check('content type used as a platform', ott.map(r => r.row),
  `${ott.map(r => `${r.site_or_app}: "${r.platform}" / "${r.environment}"`).join(', ')}. OTT describes the content, not the device`);

const mweb = raw.filter(r => /mweb/i.test(r.environment));
check('desktop and mobile web in one value', mweb.map(r => r.row), `"Web/mWeb" on ${mweb.length} rows: a mobile-only plan can't tell how much of these is mobile`);

// Meta doesn't sell its own properties through SSPs at all
const WALLED = ['facebook.com', 'instagram.com', 'whatsapp.com', 'messenger.com', 'threads.net'];
const walled = raw.filter(r => WALLED.includes(r.site_or_app.toLowerCase()));
check('walled garden', walled.map(r => r.row), `${walled.map(r => r.site_or_app).join(', ')}: Meta sells these only in its own ads manager, never through an SSP or a DV360 deal`);

for (const [dim, rows] of Object.entries(groupBy(audience, a => a.dimension))) {
  const sum = rows.reduce((s, a) => s + a.share, 0);
  if (Math.abs(sum - 100) > 0.01) {
    check('audience shares do not add to 100', [], `${rows[0].site} ${dim}: ${rows.map(a => a.share).join(' + ')} = ${sum}. Could be rounding, but it isn't shown`);
  }
}
const noUnknown = Object.entries(groupBy(audience, a => a.dimension)).filter(([, rows]) => !rows.some(a => /unknown/i.test(a.bucket))).map(([d]) => d);
if (noUnknown.length) check('no unknown bucket in the audience split', [], `${noUnknown.join(', ')} have no "unknown" share`);
for (const site of uniq(audience.map(a => a.site))) {
  if (!raw.some(r => r.site_or_app.toLowerCase() === site.toLowerCase())) {
    check('audience split for a site that is not in the export', [], `${site} (${audience.find(a => a.site === site).reach}M) has a split but no row`);
  }
}

console.log('== checks on the raw export\n');
for (const c of checks) console.log(`- ${c.check}${c.rows ? ` [rows ${c.rows}]` : ''}\n    ${c.detail}`);

// =====================================================================
// 2. match raw rows to the registry
// =====================================================================
const aliasIndex = new Map();
for (const prop of registry) {
  for (const [name, env] of prop.aliases || []) aliasIndex.set(`${name.toLowerCase()}|${env}`, prop);
}

const mapping = raw.map(r => {
  const env = envOf(r);
  const prop = aliasIndex.get(`${r.site_or_app.trim().toLowerCase()}|${env}`) || null;
  return { r, env, prop };
});
const unmatched = mapping.filter(m => !m.prop);
if (unmatched.length) {
  console.log(`\n!! ${unmatched.length} rows have no property in the registry: ${unmatched.map(m => `${m.r.row} ${m.r.site_or_app}`).join(', ')}`);
  console.log('   add them to registry/properties.json (with IDs) and run again');
  process.exitCode = 1;
}
const rowsByProp = groupBy(mapping.filter(m => m.prop), m => m.prop.id);

// =====================================================================
// 3. one cleaned row per property
// =====================================================================
const shortExchange = name => name.replace(' Ad Manager / AdX', '').replace(/ \(.*\)$/, '');

function sellerInfo(ev) {
  if (!ev) return { sold: 'not checked', own: [] };
  const own = uniq((ev.own_seats || []).filter(s => !s.legacy).map(s => shortExchange(s.exchange)));
  const f = ev.ads_file;
  let sold;
  if (ev.verdict === 'not_sold') sold = `no - ads.txt returns HTTP ${uniq(ev.attempts.map(a => a.status)).join('/')}`;
  else if (ev.verdict === 'own_platform_only') sold = `no SSP - its app-ads.txt only authorises the publisher itself`;
  else if (ev.verdict === 'resold_only') sold = `resold only - no seat with its domain on the ${evidence.exchanges_checked.length} exchanges checked${f.variables.managerdomain ? `, file managed by ${f.variables.managerdomain.join(', ')}` : ''}`;
  else if (ev.verdict === 'sold_own_seat') sold = `yes - own seat (file has ${f.lines} lines, ${f.reseller_pct}% resellers)`;
  else sold = ev.verdict_text;
  return { sold, own };
}

function reachNote(prop, rows, reaches) {
  const notes = [];
  const fits = reaches.filter(times09).map(v => `${v} = ${Math.round(v / 0.9)} x 0.9`);
  if (fits.length) notes.push(fits.join(', '));
  if (uniq(reaches).length > 1) notes.push(`rows ${rows.map(r => r.row).join(' and ')} disagree`);
  for (const b of prop.benchmarks || []) {
    if (!b.value_m) continue;
    for (const v of uniq(reaches)) notes.push(`${v} is ${(v / b.value_m).toFixed(1)}x the ${b.label}`);
  }
  if (!rows.length) notes.push('from the audience view, not the export');
  return notes.join('; ');
}

function floorNote(rows) {
  if (!rows.length) return 'no floor - not in the export';
  const notes = [];
  for (const r of rows) {
    if (r.floor === defaultFloor) notes.push(`Rs ${r.floor} looks like a default (same on ${atDefault.length} of ${raw.length} rows)`);
    if (r.floor % 10 !== 0) notes.push(`Rs ${r.floor} ~ $${(r.floor / USD_INR).toFixed(2)}, converted from USD?`);
    if (/video/i.test(r.media_type) && r.floor <= displayMedian) notes.push('video at a display price');
  }
  return uniq(notes).join('; ');
}

function issuesFor(rowNums, isAudienceSite) {
  return log.issues.filter(i => {
    if (isAudienceSite && /audience/i.test(i.rows)) return true;
    const nums = (i.rows.match(/\d+/g) || []).map(Number);
    return nums.some(n => rowNums.includes(n));
  }).map(i => i.id);
}

const STATUS = { ready: 'ready', check: 'check', restricted: 'restricted', removed: 'removed', not_in_export: 'check' };

const clean = [];
for (const prop of registry) {
  const rows = (rowsByProp[prop.id] || []).map(m => m.r);
  const inExport = prop.in_export !== false;
  if (!rows.length && inExport) { console.log(`(registry has ${prop.id} but no raw row matched it)`); continue; }

  const ev = evidenceFor(prop.id);
  const seller = sellerInfo(ev);
  const audienceRows = audience.filter(a => prop.domain && a.site.toLowerCase() === prop.domain);
  const reaches = rows.length ? rows.map(r => r.reach) : uniq(audienceRows.map(a => a.reach));

  // what changed vs the raw export
  const changes = [];
  if (rows.length > 1) changes.push(`merged rows ${rows.map(r => r.row).join(' + ')}`);
  if (!inExport) changes.push('added: not in the export, only in the audience view');
  if (prop.decision === 'removed') changes.push('removed from planner results (kept in this file so nothing disappears silently)');
  if (prop.decision === 'restricted') changes.push('restricted: hidden from default results');
  if (rows.length && prop.languages.length) {
    const rawLangs = uniq(rows.flatMap(r => parseLangs(r.language)));
    const notALanguage = rawLangs.filter(c => c.startsWith('?'));
    const wrong = rawLangs.filter(c => !c.startsWith('?') && !prop.languages.includes(c));
    const added = prop.languages.filter(c => !rawLangs.includes(c));
    const now = prop.languages.length > 3 ? `${langName(prop.languages[0])} (+${prop.languages.length - 1} more)` : prop.languages.map(langName).join(', ');
    if (wrong.length) changes.push(`language: ${wrong.map(langName).join(', ')} was wrong, now ${now}`);
    else if (notALanguage.length) changes.push(`language: "${uniq(rows.map(r => r.language)).join('" / "')}" replaced by ${prop.languages.length} languages`);
    else if (added.length) changes.push(`language: added ${added.map(langName).join(', ')}`);
  }
  const rawEnvs = uniq(rows.map(r => `${r.platform} / ${r.environment}`));
  if (rawEnvs.length > 1) changes.push(`platform disagreed ("${rawEnvs.join('" vs "')}"), now ${prop.environment}`);

  const media = uniq(rows.map(r => r.media_type));
  const ids = [
    prop.domain && `web:${prop.domain}`,
    prop.ios_id && `ios:${prop.ios_id}`,
    prop.android_id && `android:${prop.android_id}`,
    prop.android_tv_id && `android_tv:${prop.android_tv_id}`,
    prop.ctv_store_ids && 'ctv store ids: TODO',
  ].filter(Boolean);

  clean.push({
    property_id: prop.id,
    property: prop.name,
    publisher: prop.publisher,
    environment: prop.environment,
    device: prop.device,
    category: prop.category,
    primary_language: prop.primary_language || '',
    languages: prop.languages,
    media_types: media.length > 1 ? rows.map(r => `${r.media_type} (row ${r.row})`) : media,
    reach_m_reported: reaches,
    floor_cpm_inr_reported: rows.map(r => r.floor),
    status: STATUS[prop.decision] || 'check',
    status_reason: prop.decision_note,
    sold_programmatically: seller.sold,
    own_seat_on: seller.own,
    reach_note: reachNote(prop, rows, reaches),
    floor_note: floorNote(rows),
    what_changed: changes,
    raw_rows: rows.map(r => r.row),
    ids,
    issue_ids: issuesFor(rows.map(r => r.row), audienceRows.length > 0),
    checked_on: ev ? (evidence.snapshot_date || SNAPSHOT_DATE) : '',
  });
}

// =====================================================================
// 4. audience split
// =====================================================================
const DV360_AGE = { '18-24': '18-24', '25-34': '25-34', '35-44': '35-44', '45-54': '45-54', '55+': '55-64 + 65+ (DV360 splits these)' };
const audienceClean = [];
for (const [dim, rows] of Object.entries(groupBy(audience, a => a.dimension))) {
  const sum = rows.reduce((s, a) => s + a.share, 0);
  for (const a of rows) {
    const notes = [];
    const first = a === rows[0]; // notes about the whole dimension go on its first row only
    if (dim === 'gender' && first) notes.push('no unknown bucket (DV360 has one). 100% known usually means unknowns were filled in');
    if (dim === 'age' && first) notes.push('no under-18 or unknown bucket');
    if (dim === 'age' && a.bucket === '55+') notes.push('one bucket here, two in DV360');
    if (dim === 'household_income' && first) {
      notes.push(`adds to ${sum} (rounding?). Monthly or yearly not stated, source not stated. DV360 uses percentile tiers instead: Top 10%, 11-20%, 21-30%, 31-40%, 41-50%, Lower 50%`);
    }
    audienceClean.push({
      site: a.site,
      dimension: dim,
      bucket: ascii(a.bucket),
      share_pct_reported: a.share,
      share_pct_normalised: sum === 100 ? a.share : Number((a.share * 100 / sum).toFixed(2)),
      approx_users_m: Number((a.reach * a.share / 100).toFixed(2)),
      dv360_bucket: dim === 'gender' ? a.bucket : dim === 'age' ? (DV360_AGE[a.bucket] || '?') : 'no match (see note)',
      note: notes.join('; '),
    });
  }
}
const female = audience.find(a => a.dimension === 'gender' && /female/i.test(a.bucket));
const age2534 = audience.find(a => a.dimension === 'age' && a.bucket === '25-34');
let womenEstimate = null;
if (female && age2534) {
  const share = female.share * age2534.share / 100;
  womenEstimate = { share_pct: Number(share.toFixed(1)), users_m: Number((female.reach * share / 100).toFixed(1)) };
  audienceClean.push({
    site: female.site,
    dimension: 'derived (NOT reliable)',
    bucket: 'Female 25-34, only if gender and age were independent',
    share_pct_reported: '',
    share_pct_normalised: womenEstimate.share_pct,
    approx_users_m: womenEstimate.users_m,
    dv360_bucket: 'Female + 25-34',
    note: `${female.share}% x ${age2534.share}% assumes gender and age are independent, which they usually aren't. Only there to size the question; the real number needs a gender x age table`,
  });
}

// =====================================================================
// 5. write everything
// =====================================================================
const CLEAN_COLS = ['property_id', 'property', 'publisher', 'environment', 'device', 'category', 'primary_language', 'languages', 'media_types',
  'reach_m_reported', 'floor_cpm_inr_reported', 'status', 'status_reason', 'sold_programmatically', 'own_seat_on',
  'reach_note', 'floor_note', 'what_changed', 'raw_rows', 'ids', 'issue_ids', 'checked_on'];
writeCsv(p('data', 'clean', 'inventory_clean.csv'), clean, CLEAN_COLS);

const mappingRows = mapping.map(({ r, env, prop }) => {
  const notes = [];
  const siblings = prop ? rowsByProp[prop.id].map(m => m.r.row).filter(n => n !== r.row) : [];
  if (siblings.length) notes.push(`same property as row ${siblings.join(', ')}`);
  const ev = prop && evidenceFor(prop.id);
  for (const [store, s] of Object.entries(ev?.stores || {})) {
    if (s.title && s.title.toLowerCase() === r.site_or_app.toLowerCase() && prop.aliases[0][0] !== r.site_or_app) {
      notes.push(`name is the ${store === 'ios' ? 'iOS App Store' : 'Play Store'} title of ${s.id}`);
    }
  }
  return {
    row: r.row, site_or_app: r.site_or_app, platform: r.platform, environment: r.environment, media_type: r.media_type,
    reach_m: r.reach_m, floor_cpm_inr: r.floor_cpm_inr, language: r.language,
    environment_clean: env,
    property_id: prop?.id || 'NO MATCH',
    status: prop ? STATUS[prop.decision] : '',
    note: notes.join('; '),
  };
});
writeCsv(p('data', 'clean', 'row_mapping.csv'), mappingRows);

const topRank = Object.fromEntries(log.top5.map(t => [t.id, t]));
const issueRows = [...log.issues]
  .sort((a, b) => (topRank[a.top5]?.rank ?? 99) - (topRank[b.top5]?.rank ?? 99))
  .map(i => ({
    id: i.id,
    top5: topRank[i.top5] ? `#${topRank[i.top5].rank} ${topRank[i.top5].title}` : '',
    severity: i.severity,
    rows: i.rows,
    field: i.field,
    issue: i.issue,
    evidence: i.evidence,
    why_it_matters: i.why_it_matters,
    fix: i.fix,
    found_by: i.found_by,
  }));
writeCsv(p('data', 'clean', 'issues.csv'), issueRows);
writeCsv(p('data', 'clean', 'audience_split_tv9hindi_clean.csv'), audienceClean);
writeCsv(p('data', 'clean', 'auto_checks.csv'), checks);

// totals across the distinct ads.txt files (ndtv.com and ndtv.in serve the same file -> counted once)
let supply = null;
if (evidence) {
  const seen = new Set();
  supply = { files: 0, checked: 0, own: 0, own_legacy: 0, name_match: 0, intermediary: 0, other_publisher: 0, confidential: 0, not_found: 0 };
  for (const ev of evidence.properties) {
    if (!ev.snapshot || !ev.direct_check || seen.has(ev.snapshot.sha256)) continue;
    seen.add(ev.snapshot.sha256);
    supply.files++;
    supply.checked += ev.direct_check.checked;
    for (const [k, v] of Object.entries(ev.direct_check.counts)) supply[k] += v;
  }
  supply.not_found_pct = Number((100 * supply.not_found / supply.checked).toFixed(1));
}

writeJson(p('data', 'clean', 'clean.json'), {
  _about: 'Everything npm run clean produced, in one file. The web demo and the doc read this.',
  snapshot_date: evidence?.snapshot_date || SNAPSHOT_DATE,
  inventory: clean,
  row_mapping: mappingRows,
  checks,
  top5: log.top5,
  issues: log.issues,
  audience: { site: audience[0]?.site, reach_m: audience[0]?.reach, rows: audienceClean, women_25_34_if_independent: womenEstimate },
  supply_totals: supply,
});

const byStatus = groupBy(clean, c => c.status);
const fromExport = clean.filter(c => c.raw_rows.length).length;
console.log(`\n== ${raw.length} raw rows -> ${fromExport} properties (+${clean.length - fromExport} added from the audience view)`);
for (const s of ['ready', 'check', 'restricted', 'removed']) {
  console.log(`   ${s.padEnd(10)} ${(byStatus[s] || []).map(c => c.property_id).join(', ')}`);
}
if (supply) {
  console.log(`\n== supply path, ${supply.files} distinct ads.txt / app-ads.txt files`);
  console.log(`   DIRECT lines checked in sellers.json: ${supply.checked}, seat not listed there: ${supply.not_found} (${supply.not_found_pct}%), publisher's own seat: ${supply.own} (+${supply.name_match} by name only)`);
}
console.log(`\nwrote data/clean/: inventory_clean.csv, row_mapping.csv, issues.csv, audience_split_tv9hindi_clean.csv, auto_checks.csv, clean.json`);
