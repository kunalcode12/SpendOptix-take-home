// npm run web
// builds the static demo in web/ (no framework, no build step on the server - Vercel just serves the folder)
//   web/data.json        cleaned data + the evidence behind each row
//   web/search-core.js   copied from scripts/lib so the browser runs the exact same search as the CLI
//   web/evidence/        copies of the ads.txt snapshots so the "open file" links work on the deployed site
import fs from 'node:fs';
import path from 'node:path';
import { p, readJson, writeJson, ensureDir } from './lib/util.js';

const clean = readJson(p('data', 'clean', 'clean.json'));
const ev = fs.existsSync(p('evidence', 'verification.json')) ? readJson(p('evidence', 'verification.json')) : null;
const props = readJson(p('registry', 'properties.json')).properties;

// keep only what the evidence drawer shows, verification.json is ~160KB
function evidenceFor(id) {
  const e = ev?.properties.find(x => x.id === id);
  if (!e) return null;
  const f = e.ads_file;
  const pick = s => ({ exchange: s.exchange, seller_id: s.seller_id, name: s.name, domain: s.domain, seller_type: s.seller_type, line: s.line, legacy: !!s.legacy });
  return {
    verdict: e.verdict,
    verdict_text: e.verdict_text,
    attempts: (e.attempts || []).map(a => ({ url: a.url, status: a.status, valid: a.valid })),
    file: e.snapshot ? { name: e.snapshot.file, url: f?.url, sha256: e.snapshot.sha256, fetched_at: e.snapshot.fetched_at } : null,
    summary: f ? { lines: f.lines, direct: f.direct, reseller: f.reseller, reseller_pct: f.reseller_pct, ad_systems: f.ad_systems, variables: f.variables } : null,
    ownerdomain_check: e.ownerdomain_check || null,
    page: e.page ? { url: e.page.finalUrl || e.page.url, lang: e.page.lang, title: e.page.title } : null,
    extra_pages: (e.extra_pages || []).map(x => ({ url: x.finalUrl || x.url, lang: x.lang })),
    stores: Object.fromEntries(Object.entries(e.stores || {}).map(([k, s]) => [k, { id: s.id, title: s.title, developer: s.developer || s.seller, developer_url: s.developer_url, age_rating: s.age_rating, installs: s.installs, url: s.store_url, error: s.error }])),
    direct_check: e.direct_check || null,
    own_seats: (e.own_seats || []).map(pick),
    likely_own: (e.likely_own_seats || []).slice(0, 6).map(pick),
    dead_examples: (e.examples?.not_found || []).slice(0, 4).map(pick),
    other_publisher_examples: (e.examples?.other_publisher || []).slice(0, 4).map(pick),
    lookalikes: e.lookalikes ? { count: e.lookalikes.count, distinct_domains: e.lookalikes.distinct_domains, examples: e.lookalikes.examples.map(x => x.domain) } : null,
  };
}

const benchmarksFor = id => props.find(x => x.id === id)?.benchmarks || [];

const out = {
  built_from: 'data/clean/clean.json + evidence/verification.json (npm run web)',
  snapshot_date: clean.snapshot_date,
  exchanges_checked: (ev?.exchanges_checked || []).map(x => ({ exchange: x.exchange, total_seats: x.total_seats, error: x.error })),
  supply_totals: clean.supply_totals,
  inventory: clean.inventory.map(r => ({ ...r, evidence: evidenceFor(r.property_id), benchmarks: benchmarksFor(r.property_id) })),
  row_mapping: clean.row_mapping,
  checks: clean.checks,
  top5: clean.top5,
  issues: clean.issues,
  audience: clean.audience,
  sources: readJson(p('registry', 'sources.json')).sources,
};

const WEB = p('web');
writeJson(path.join(WEB, 'data.json'), out);
fs.copyFileSync(p('scripts', 'lib', 'search-core.js'), path.join(WEB, 'search-core.js'));

let copied = 0;
if (ev) {
  const src = p('evidence', 'snapshots', ev.snapshot_date);
  const dst = path.join(WEB, 'evidence');
  fs.rmSync(dst, { recursive: true, force: true });
  ensureDir(dst);
  for (const f of fs.readdirSync(src)) {
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
    copied++;
  }
}
console.log(`wrote web/data.json (${out.inventory.length} properties), web/search-core.js, ${copied} files in web/evidence/`);
