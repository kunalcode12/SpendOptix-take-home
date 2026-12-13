// npm run verify
// For every property in registry/properties.json:
//   1. look up the app in the App Store / Play Store -> developer website
//   2. fetch ads.txt (web) or app-ads.txt (apps, CTV) and save a dated snapshot
//   3. read the page language (web)
//   4. check every DIRECT line against the exchange's sellers.json
// Output: evidence/verification.json, evidence/verification.md, evidence/snapshots/<date>/*
import fs from 'node:fs';
import path from 'node:path';
import { p, readJson, writeJson, sha256, SNAPSHOT_DATE, ensureDir, hostOf } from './lib/util.js';
import { parseAdsTxt, summarize } from './lib/adstxt.js';
import { fetchText, isValidAdsFile, pageInfo, closeBrowser } from './lib/fetcher.js';
import { appStoreLookup, playStoreLookup } from './lib/stores.js';
import { EXCHANGES, exchangeFor, loadSeats, classify, seatSummary, normDomain } from './lib/sellers.js';

// `node scripts/verify.js --md-only` re-writes verification.md from the saved json, no crawling
if (process.argv.includes('--md-only')) {
  fs.writeFileSync(p('evidence', 'verification.md'), renderMarkdown(readJson(p('evidence', 'verification.json'))));
  console.log('re-wrote evidence/verification.md from evidence/verification.json');
  process.exit(0);
}

const registry = readJson(p('registry', 'properties.json'));
const SNAP_DIR = p('evidence', 'snapshots', SNAPSHOT_DATE);
ensureDir(SNAP_DIR);
const manifest = [];

const TWO_LEVEL_TLDS = ['co.in', 'org.in', 'net.in', 'co.uk', 'com.au'];
function rootDomain(host) {
  const parts = host.split('.');
  const lastTwo = parts.slice(-2).join('.');
  return TWO_LEVEL_TLDS.includes(lastTwo) ? parts.slice(-3).join('.') : lastTwo;
}

function snapshotName(url) {
  const u = new URL(url);
  return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\//g, '_')}`;
}

// try the candidate URLs in order, keep the first real ads file.
// same url twice in one run (JioHotstar app + CTV use the same app-ads.txt) -> fetch once, one manifest entry
const fetchedUrls = new Map();
async function getAdsFile(urls, propId) {
  const attempts = [];
  for (const url of urls) {
    const res = fetchedUrls.get(url) || await fetchText(url);
    fetchedUrls.set(url, res);
    const valid = isValidAdsFile(res);
    const attempt = { url, final_url: res.finalUrl || null, status: res.status, method: res.method, valid, note: res.note, error: res.error };
    attempts.push(attempt);
    console.log(`   ${valid ? 'ok  ' : 'fail'} ${res.status} ${url}${res.method === 'browser' ? ' (headless chrome)' : ''}`);
    if (valid) {
      const file = snapshotName(res.finalUrl || url);
      let entry = manifest.find(m => m.file === file);
      if (entry) {
        entry.properties.push(propId);
      } else {
        fs.writeFileSync(path.join(SNAP_DIR, file), res.body);
        entry = { properties: [propId], url, final_url: res.finalUrl, status: res.status, method: res.method, fetched_at: new Date().toISOString(), bytes: Buffer.byteLength(res.body), sha256: sha256(res.body), file };
        manifest.push(entry);
      }
      return { attempts, body: res.body, snapshot: entry };
    }
  }
  return { attempts, body: null, snapshot: null };
}

const results = [];

for (const prop of registry.properties) {
  console.log(`\n== ${prop.id}`);
  const out = { id: prop.id, name: prop.name, publisher: prop.publisher, environment: prop.environment, stores: {}, page: null, extra_pages: [] };

  // 1. stores
  if (prop.ios_id) out.stores.ios = await appStoreLookup(prop.ios_id);
  if (prop.android_id) out.stores.android = await playStoreLookup(prop.android_id);
  if (prop.android_tv_id) out.stores.android_tv = await playStoreLookup(prop.android_tv_id);
  for (const [k, s] of Object.entries(out.stores)) console.log(`   ${k}: ${s.title || s.error} -> ${s.developer_url || '-'}`);

  // 2. which file to fetch
  let urls;
  if (prop.environment === 'web') {
    urls = [`https://${prop.domain}/ads.txt`, `https://www.${prop.domain}/ads.txt`];
  } else {
    const hosts = [];
    for (const s of Object.values(out.stores)) {
      const h = hostOf(s.developer_url);
      if (h) hosts.push(h, rootDomain(h));
    }
    if (prop.app_ads_domain) hosts.push(prop.app_ads_domain);
    out.developer_hosts = [...new Set(hosts)];
    urls = out.developer_hosts.map(h => `https://${h}/app-ads.txt`);
  }
  const got = await getAdsFile(urls, prop.id);
  out.attempts = got.attempts;
  out.snapshot = got.snapshot;
  if (got.body) {
    const parsed = parseAdsTxt(got.body);
    out._parsed = parsed; // removed before saving
    out.ads_file = { url: got.snapshot.final_url || got.snapshot.url, ...summarize(parsed), variables: parsed.variables };
  }

  // 3. page language (web only, skip the ones that obviously have no inventory)
  if (prop.environment === 'web' && prop.decision !== 'removed') {
    out.page = await pageInfo(`https://${prop.domain}/`);
    console.log(`   page lang=${out.page.lang} title="${(out.page.title || '').slice(0, 60)}"`);
  }
  for (const url of prop.extra_pages || []) {
    const info = await pageInfo(url);
    out.extra_pages.push(info);
    console.log(`   extra page ${url} lang=${info.lang}`);
  }
  results.push(out);
}

// 4. sellers.json cross-check
console.log('\n== loading sellers.json files');
const needed = new Map(EXCHANGES.map(e => [e.system, new Set()]));
const ownerDomains = new Set();
for (const [i, prop] of registry.properties.entries()) {
  const r = results[i];
  [...(prop.owner_domains || []), ...(prop.legacy_domains || [])].forEach(d => ownerDomains.add(normDomain(d)));
  if (!r._parsed) continue;
  (r._parsed.variables.ownerdomain || []).forEach(d => ownerDomains.add(normDomain(d)));
  for (const rec of r._parsed.records) {
    const ex = exchangeFor(rec.system);
    if (ex && rec.relationship === 'DIRECT') needed.get(ex.system).add(rec.sellerId.toLowerCase());
  }
}

// look-alike check (only sarkariresult for now): seats on the exchanges that use the same name
const lookalikes = registry.properties
  .filter(x => x.lookalike_pattern)
  .map(x => ({ id: x.id, re: new RegExp(x.lookalike_pattern, 'i'), own: new Set((x.owner_domains || []).map(normDomain)) }));

const seatData = {};
const exchangesChecked = [];
for (const ex of EXCHANGES) {
  try {
    seatData[ex.system] = await loadSeats(ex, needed.get(ex.system), ownerDomains, lookalikes);
    const m = seatData[ex.system].meta;
    exchangesChecked.push({ exchange: ex.name, system: ex.system, url: ex.url, total_seats: m.total_seats, fetched_at: m.fetched_at });
    console.log(`   ${ex.name}: ${m.total_seats.toLocaleString()} seats`);
  } catch (e) {
    seatData[ex.system] = { error: e.message };
    exchangesChecked.push({ exchange: ex.name, system: ex.system, url: ex.url, error: e.message });
    console.log(`   ${ex.name}: FAILED ${e.message}`);
  }
}

for (const [i, prop] of registry.properties.entries()) {
  const r = results[i];
  if (!r._parsed) {
    const statuses = r.attempts.map(a => a.status);
    const all4xx = statuses.length && statuses.every(s => s >= 400 && s < 500);
    r.verdict = all4xx ? 'not_sold' : 'unknown';
    continue;
  }
  const own = new Set([...(prop.owner_domains || []), ...(r._parsed.variables.ownerdomain || [])].map(normDomain));
  const legacy = new Set((prop.legacy_domains || []).map(normDomain));
  const nameRe = prop.name_patterns ? new RegExp(prop.name_patterns, 'i') : null;
  const counts = { own: 0, own_legacy: 0, name_match: 0, intermediary: 0, other_publisher: 0, confidential: 0, not_found: 0 };
  const buckets = { own: [], own_legacy: [], name_match: [], intermediary: [], other_publisher: [], not_found: [] };
  let unchecked = 0;
  const direct = r._parsed.records.filter(x => x.relationship === 'DIRECT');

  for (const rec of direct) {
    const ex = exchangeFor(rec.system);
    const data = ex && seatData[ex.system];
    if (!data || data.error) { unchecked++; continue; }
    const seat = data.byId.get(rec.sellerId.toLowerCase());
    const cls = classify(seat, own, legacy, nameRe);
    counts[cls]++;
    if (buckets[cls]) buckets[cls].push({ ...seatSummary(ex, rec.sellerId, seat), line: rec.line });
  }

  // own seats that exist on an exchange but aren't in this file (interesting, not necessarily bad)
  const listed = new Set(direct.map(x => `${exchangeFor(x.system)?.system}|${x.sellerId.toLowerCase()}`));
  const notInFile = [];
  for (const ex of EXCHANGES) {
    const data = seatData[ex.system];
    if (!data || data.error) continue;
    for (const d of prop.owner_domains || []) {
      for (const s of data.byDomain.get(normDomain(d)) || []) {
        if (!listed.has(`${ex.system}|${String(s.seller_id).toLowerCase()}`)) notInFile.push(seatSummary(ex, s.seller_id, s));
      }
    }
  }

  const dedupe = arr => [...new Map(arr.map(s => [`${s.system}|${s.seller_id}`, s])).values()];
  r.direct_check = { direct_lines: direct.length, checked: direct.length - unchecked, on_other_exchanges: unchecked, counts };
  r.own_seats = dedupe([...buckets.own, ...buckets.own_legacy.map(s => ({ ...s, legacy: true }))]);
  r.likely_own_seats = dedupe(buckets.name_match);
  r.examples = {
    other_publisher: dedupe(buckets.other_publisher).slice(0, 6),
    intermediary: dedupe(buckets.intermediary).slice(0, 6),
    not_found: dedupe(buckets.not_found).slice(0, 6),
  };
  r.own_seats_not_in_file = dedupe(notInFile).slice(0, 10);

  // does OWNERDOMAIN line up with the domain on the publisher's own seats?
  const ownerVals = r._parsed.variables.ownerdomain || [];
  const ownSeatDomains = new Set(r.own_seats.map(s => s.domain));
  const owner = `OWNERDOMAIN=${ownerVals.join(',')}`;
  if (!ownerVals.length) r.ownerdomain_check = 'no OWNERDOMAIN declared';
  else if (!ownSeatDomains.size) r.ownerdomain_check = `${owner} (no own seats on the exchanges checked, nothing to compare)`;
  else if (ownerVals.every(v => ownSeatDomains.has(normDomain(v)))) r.ownerdomain_check = `${owner} matches the publisher's seats`;
  else r.ownerdomain_check = `${owner} but the publisher's own seats use ${[...ownSeatDomains].join(', ')}`;

  const systems = new Set(r._parsed.records.map(x => x.system));
  const onlySelf = [...systems].every(s => own.has(normDomain(s)));
  if (onlySelf) r.verdict = 'own_platform_only';
  else if (r.own_seats.length) r.verdict = 'sold_own_seat';
  else if (r.likely_own_seats.length) r.verdict = 'sold_likely_own';
  else r.verdict = 'resold_only';
}

// look-alike sellers (same name, different domain) - only for properties that asked for it
for (const [i, prop] of registry.properties.entries()) {
  if (!prop.lookalike_pattern) continue;
  const hits = [];
  for (const ex of EXCHANGES) {
    const data = seatData[ex.system];
    if (!data || data.error) continue;
    for (const s of data.lookalikeHits.get(prop.id) || []) hits.push(seatSummary(ex, s.seller_id, s));
  }
  results[i].lookalikes = {
    count: hits.length,
    distinct_domains: [...new Set(hits.map(h => h.domain).filter(Boolean))].length,
    examples: hits.filter(h => h.domain).slice(0, 8),
  };
}

const VERDICT_TEXT = {
  sold_own_seat: "Yes - sold through the publisher's own seat(s)",
  sold_likely_own: "Yes - seats carry the publisher's name, but sellers.json doesn't confirm the domain",
  resold_only: "Yes, but only through other companies' seats (no seat with the publisher's domain on the exchanges checked)",
  own_platform_only: "Only the publisher's own ad platform is authorised - no SSP can sell it",
  not_sold: 'No - there is no ads.txt / app-ads.txt at all',
  unknown: "Couldn't check (blocked or error)",
};

for (const r of results) {
  r.verdict_text = VERDICT_TEXT[r.verdict];
  delete r._parsed;
}

const output = {
  snapshot_date: SNAPSHOT_DATE,
  run_at: new Date().toISOString(),
  method: 'ads.txt / app-ads.txt fetched live (headless Chrome when blocked), every DIRECT line looked up in the exchange sellers.json. A seat counts as "own" only if its sellers.json domain equals the publisher domain or OWNERDOMAIN. Names of individuals in sellers.json are withheld.',
  exchanges_checked: exchangesChecked,
  properties: results,
};
writeJson(p('evidence', 'verification.json'), output);
writeJson(path.join(SNAP_DIR, 'manifest.json'), manifest);
fs.writeFileSync(p('evidence', 'verification.md'), renderMarkdown(output));
await closeBrowser();
console.log('\nwrote evidence/verification.json, evidence/verification.md and', manifest.length, 'snapshots');

function renderMarkdown(o) {
  const lines = [];
  lines.push(`# Verification report (snapshot ${o.snapshot_date})`, '');
  lines.push('Generated by `npm run verify`. Raw files are in `evidence/snapshots/` with sha256 hashes in `manifest.json`.', '');
  lines.push('**How to read "own seat":** the seller account in ads.txt is looked up in that exchange\'s sellers.json. It only counts as the publisher\'s own if the sellers.json domain is the publisher\'s domain. Everything else is a reseller, a monetisation partner, or a seat the exchange doesn\'t list at all (closed, mistyped, or the sellers.json is incomplete).', '');
  lines.push('| Property | Sold programmatically? | File | Lines (DIRECT / RESELLER) | Own seats found on | DIRECT lines whose seat isn\'t in sellers.json |');
  lines.push('|---|---|---|---|---|---|');
  for (const r of o.properties) {
    const f = r.ads_file;
    const ownOn = [...new Set((r.own_seats || []).map(s => s.exchange))].join(', ') || '-';
    lines.push(`| ${r.name} | ${r.verdict_text} | ${f ? f.url : (r.attempts || []).map(a => `${a.url} -> ${a.status}`).join('<br>')} | ${f ? `${f.lines} (${f.direct} / ${f.reseller})` : '-'} | ${ownOn} | ${r.direct_check ? `${r.direct_check.counts.not_found} of ${r.direct_check.checked} checked` : '-'} |`);
  }
  lines.push('', `Exchanges checked: ${o.exchanges_checked.map(e => e.error ? `${e.exchange} (failed)` : e.exchange).join(', ')}.`, '');
  for (const r of o.properties) {
    lines.push(`## ${r.name}`, '');
    lines.push(`- **Verdict:** ${r.verdict_text}`);
    for (const [k, s] of Object.entries(r.stores)) {
      lines.push(`- **${k} store:** ${s.error ? s.error : `${s.title} (${s.bundle_id || s.id}), developer site ${s.developer_url || '-'}, ${s.age_rating || ''}${s.installs ? ', ' + s.installs + ' installs' : ''}`}`);
    }
    if (r.page) lines.push(`- **Homepage:** lang="${r.page.lang}", title "${r.page.title || ''}"${r.page.method === 'browser' ? ' (needed headless Chrome)' : ''}`);
    for (const e of r.extra_pages) lines.push(`- **Also checked:** ${e.url} lang="${e.lang}"`);
    for (const a of r.attempts || []) lines.push(`- fetched ${a.url} -> ${a.status}${a.method === 'browser' ? ' via headless Chrome' : ''}${a.valid ? ' (valid)' : ''}`);
    if (r.ads_file) {
      const f = r.ads_file;
      lines.push(`- **${f.url}:** ${f.lines} lines, ${f.direct} DIRECT / ${f.reseller} RESELLER (${f.reseller_pct}% reseller), ${f.ad_systems} ad systems`);
      const vars = Object.entries(f.variables).map(([k, v]) => `${k.toUpperCase()}=${v.join(', ')}`).join('; ');
      if (vars) lines.push(`- **Declared:** ${vars}`);
      if (r.ownerdomain_check) lines.push(`- **OWNERDOMAIN check:** ${r.ownerdomain_check}`);
    }
    if (r.direct_check) {
      const c = r.direct_check.counts;
      lines.push(`- **DIRECT lines checked against sellers.json:** ${r.direct_check.checked} (another ${r.direct_check.on_other_exchanges} are on exchanges I didn't check)`);
      lines.push(`  - own seat: ${c.own}, own under a legacy domain: ${c.own_legacy}, publisher's name but no/different domain: ${c.name_match}, intermediary: ${c.intermediary}, someone else's publisher seat: ${c.other_publisher}, confidential: ${c.confidential}, **not listed in sellers.json: ${c.not_found}**`);
      if (r.own_seats.length) lines.push(`- **Own seats:** ${r.own_seats.map(s => `${s.exchange} ${s.seller_id} "${s.name}" (${s.domain})${s.legacy ? ' [legacy]' : ''}`).join('; ')}`);
      if (r.likely_own_seats.length) lines.push(`- **Likely own (name matches, domain missing/different):** ${r.likely_own_seats.map(s => `${s.exchange} ${s.seller_id} "${s.name}" (${s.domain || 'no domain'})`).join('; ')}`);
      if (r.examples.other_publisher.length) lines.push(`- **Other publishers' seats declared DIRECT (examples):** ${r.examples.other_publisher.map(s => `${s.exchange} ${s.seller_id} "${s.name}" (${s.domain || 'no domain'})`).join('; ')}`);
      if (r.examples.not_found.length) lines.push(`- **Seats not listed in sellers.json (examples):** ${r.examples.not_found.map(s => `${s.exchange} ${s.seller_id}`).join('; ')}`);
      if (r.own_seats_not_in_file.length) lines.push(`- **Publisher seats on exchanges but not in this file:** ${r.own_seats_not_in_file.map(s => `${s.exchange} ${s.seller_id} "${s.name}"`).join('; ')}`);
    }
    if (r.lookalikes) {
      lines.push(`- **Look-alike sellers:** ${r.lookalikes.count} seats across the checked exchanges use the same name on ${r.lookalikes.distinct_domains} other domains, e.g. ${r.lookalikes.examples.map(s => s.domain).join(', ')}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
