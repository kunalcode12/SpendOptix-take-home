// web demo. Plain JS, reads data.json (built by `npm run web`).
// search-core.js is the same file the CLI uses, copied in by build-web.js
import { parseQuery, chips, runSearch, LANG_NAMES } from './search-core.js';

const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uniq = arr => [...new Set(arr)];
const DEFAULT_Q = 'Hindi news, mobile, Uttar Pradesh, women 25-34, floor under Rs 100';
const STATUSES = ['ready', 'check', 'restricted', 'removed'];
const SEVERITIES = ['Critical', 'High', 'Medium', 'Low'];

let DATA = null;

const badge = s => `<span class="badge b-${esc(s)}">${esc(s)}</span>`;
const langList = codes => (codes && codes.length ? codes.map(c => LANG_NAMES[c] || c).join(', ') : '-');
function langShort(r) {
  const n = r.languages.length;
  if (!n) return '-';
  if (n <= 2) return langList(r.languages);
  const main = r.primary_language ? LANG_NAMES[r.primary_language] : null;
  return main ? `${main} +${n - 1}` : `${n} languages`;
}
const reachText = r => (r.reach_m_reported.length ? `${r.reach_m_reported.join(' / ')}M` : '-');
const floorText = r => (r.floor_cpm_inr_reported.length ? `Rs ${uniq(r.floor_cpm_inr_reported).join(' / ')}` : '-');
const flag = note => (note ? ` <span class="flag" title="${esc(note)}">!</span>` : '');
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

// ---------- tabs ----------
function showTab(name) {
  document.querySelectorAll('.tab').forEach(s => { s.hidden = s.id !== `tab-${name}`; });
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  history.replaceState(null, '', `${location.pathname}${location.search}#${name}`);
}

// ---------- search ----------
function doSearch() {
  const text = $('#q').value.trim();
  const q = parseQuery(text);
  const { results, near, excluded, cantAnswer } = runSearch(DATA.inventory, q);
  const hidden = excluded.filter(x => !x.notRelevant);
  const others = excluded.length - hidden.length;
  const ch = chips(q);

  let h = '<div class="chips">';
  h += ch.length
    ? ch.map(c => `<span class="chip ${c.applied ? '' : 'off'}">${esc(c.label)}${c.applied ? '' : ' (not in the data)'}</span>`).join('')
    : '<span class="muted small">No filters recognised, showing everything that can be bought.</span>';
  h += '</div>';

  if (cantAnswer.length) {
    h += `<div class="box warn"><h3>Can't answer this part yet</h3><ul>${cantAnswer.map(c => `<li>${esc(c)}</li>`).join('')}</ul></div>`;
  }
  h += `<h2>${results.length} result${results.length === 1 ? '' : 's'} <span class="muted small">(best first: main language over one-of-many, ready over needs-check, app over mixed web for "mobile")</span></h2>`;
  if (!results.length) h += '<p class="muted">Nothing matches every filter. See the near misses below.</p>';
  h += results.map((x, i) => card(x, i + 1, false)).join('');

  if (near.length) {
    h += `<h2>Near misses <span class="muted small">(one thing doesn't match)</span></h2>`;
    h += near.map(x => card(x, '~', true)).join('');
  }
  if (hidden.length) {
    h += `<details class="box"><summary><b>${hidden.length} hidden</b> <span class="muted small">removed or restricted, listed so nothing disappears silently</span></summary><ul>`;
    h += hidden.map(x => `<li>${badge(x.row.status)} <button class="linkbtn" data-open="${esc(x.row.property_id)}">${esc(x.row.property)}</button>: ${esc(x.reasons.join('; '))}</li>`).join('');
    h += '</ul></details>';
  }
  if (others) h += `<p class="muted small">${others} more are a different language or device, or miss on two things.</p>`;
  $('#search-out').innerHTML = h;
}

function card(x, rank, isNear) {
  const r = x.row;
  return `<div class="result">
    <div class="rank">${rank}</div>
    <div>
      <div class="name">${esc(r.property)} ${badge(r.status)}</div>
      <div class="meta">${esc(r.publisher)} · ${esc(r.environment)} (${esc(r.device)}) · ${esc(langList(r.languages))}</div>
      ${isNear ? `<div class="why"><b>Doesn't match:</b> ${esc(x.fails.join('; '))}</div>` : ''}
      ${x.why.length ? `<div class="why">${esc(x.why.join(' · '))}</div>` : ''}
      ${x.notes.length ? `<ul class="notes">${x.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    </div>
    <div class="side">
      <div>reach ${esc(reachText(r))}${flag(r.reach_note)}</div>
      <div>floor ${esc(floorText(r))}${flag(r.floor_note)}</div>
      <div><button class="linkbtn" data-open="${esc(r.property_id)}">evidence</button></div>
    </div>
  </div>`;
}

// ---------- inventory ----------
function renderInventory(filter) {
  const inv = DATA.inventory;
  const count = s => inv.filter(r => r.status === s).length;
  $('#status-filter').innerHTML = [['all', `all (${inv.length})`], ...STATUSES.map(s => [s, `${s} (${count(s)})`])]
    .map(([k, label]) => `<button data-status="${k}" class="${k === filter ? 'active' : ''}">${label}</button>`).join('');

  const rows = inv.filter(r => filter === 'all' || r.status === filter);
  $('#inv-table').innerHTML = `<thead><tr>
      <th>Property</th><th>Env</th><th>Languages</th><th class="num">Reach (reported)</th><th class="num">Floor (reported)</th>
      <th>Sold programmatically?</th><th>Status</th><th>Raw rows</th>
    </tr></thead>
    <tbody>${rows.map(r => `<tr data-open="${esc(r.property_id)}" class="${r.status === 'removed' ? 'dim' : ''}">
      <td><b>${esc(r.property)}</b><div class="muted small">${esc(r.publisher)}</div></td>
      <td>${esc(r.environment)}</td>
      <td title="${esc(langList(r.languages))}">${esc(langShort(r))}</td>
      <td class="num">${esc(reachText(r))}${flag(r.reach_note)}</td>
      <td class="num">${esc(floorText(r))}${flag(r.floor_note)}</td>
      <td class="small">${esc(r.sold_programmatically)}</td>
      <td>${badge(r.status)}</td>
      <td>${r.raw_rows.length ? esc(r.raw_rows.join(', ')) : '<span class="muted">none</span>'}</td>
    </tr>`).join('')}</tbody>`;
}

// ---------- evidence drawer ----------
function seatTable(title, seats) {
  return `<p class="small"><b>${esc(title)}</b></p><div class="table-wrap"><table>
    <thead><tr><th>Exchange</th><th>Seller ID</th><th>Name in sellers.json</th><th>Domain</th><th>Line</th></tr></thead>
    <tbody>${seats.map(s => `<tr><td>${esc(s.exchange)}</td><td class="mono">${esc(s.seller_id)}</td><td>${esc(s.name)}${s.legacy ? ' <span class="muted">(old company)</span>' : ''}</td><td>${esc(s.domain || '-')}</td><td>${esc(s.line)}</td></tr>`).join('')}</tbody>
  </table></div>`;
}

function openDrawer(id) {
  const r = DATA.inventory.find(x => x.property_id === id);
  if (!r) return;
  const e = r.evidence;
  const raws = DATA.row_mapping.filter(m => r.raw_rows.includes(Number(m.row)));
  const issues = DATA.issues.filter(i => r.issue_ids.includes(i.id));

  let h = `<h2>${esc(r.property)}</h2>
    <p>${badge(r.status)} ${esc(r.status_reason)}</p>
    <div class="kv">
      <div>Property ID</div><div class="mono">${esc(r.property_id)}</div>
      <div>Publisher</div><div>${esc(r.publisher)}</div>
      <div>IDs</div><div class="mono">${esc(r.ids.join(', '))}</div>
      <div>Environment</div><div>${esc(r.environment)} (${esc(r.device)})</div>
      <div>Category</div><div>${esc(r.category)}</div>
      <div>Languages</div><div>${esc(langList(r.languages))}${r.primary_language ? ` <span class="muted">(main: ${esc(LANG_NAMES[r.primary_language] || r.primary_language)})</span>` : ''}</div>
      <div>Reach, as reported</div><div>${esc(reachText(r))}${r.reach_note ? `<div class="small muted">${esc(r.reach_note)}</div>` : ''}</div>
      <div>Floor, as reported</div><div>${esc(floorText(r))}${r.floor_note ? `<div class="small muted">${esc(r.floor_note)}</div>` : ''}</div>
    </div>`;

  h += '<h3>What the export said</h3>';
  if (raws.length) {
    h += `<div class="table-wrap"><table><thead><tr><th>Row</th><th>site_or_app</th><th>platform / environment</th><th>media</th><th>reach_m</th><th>floor</th><th>language</th></tr></thead><tbody>
      ${raws.map(m => `<tr><td>${esc(m.row)}</td><td>${esc(m.site_or_app)}</td><td>${esc(m.platform)} / ${esc(m.environment)}</td><td>${esc(m.media_type)}</td><td>${esc(m.reach_m)}</td><td>${esc(m.floor_cpm_inr)}</td><td>${esc(m.language)}</td></tr>`).join('')}
    </tbody></table></div>`;
  } else {
    h += '<p class="muted small">Not in the export. Only in the audience view.</p>';
  }
  if (r.what_changed.length) h += `<h3>What I changed</h3><ul class="small">${r.what_changed.map(c => `<li>${esc(c)}</li>`).join('')}</ul>`;

  h += '<h3>Is it sold programmatically?</h3>';
  if (!e) {
    h += '<p class="muted small">Not checked.</p>';
  } else {
    h += `<p><b>${esc(e.verdict_text)}</b></p>`;
    if (e.file) {
      h += `<p class="small">File: <a href="${esc(e.file.url)}" target="_blank" rel="noopener">${esc(e.file.url)}</a> (live) ·
        <a href="evidence/${esc(e.file.name)}" target="_blank">snapshot from ${esc(fmtDate(e.file.fetched_at))}</a> ·
        sha256 <span class="mono">${esc(e.file.sha256.slice(0, 12))}...</span></p>`;
    } else {
      h += `<p class="small">${e.attempts.map(a => `${esc(a.url)} returned HTTP ${esc(a.status)}`).join('<br>')}</p>`;
    }
    if (e.summary) {
      const s = e.summary;
      const vars = Object.entries(s.variables || {}).map(([k, v]) => `${k.toUpperCase()}=${v.join(', ')}`).join('; ');
      h += `<p class="small">${s.lines} lines: ${s.direct} DIRECT, ${s.reseller} RESELLER (${s.reseller_pct}% resellers), ${s.ad_systems} different ad systems.${vars ? ` Declares ${esc(vars)}.` : ''}</p>`;
    }
    if (e.ownerdomain_check && e.ownerdomain_check !== 'no OWNERDOMAIN declared') h += `<p class="small">OWNERDOMAIN check: ${esc(e.ownerdomain_check)}</p>`;
    if (e.direct_check && e.direct_check.checked) {
      const c = e.direct_check.counts;
      h += `<p class="small">I looked up ${e.direct_check.checked} DIRECT lines in the exchanges' sellers.json (${e.direct_check.on_other_exchanges} more are on exchanges I didn't load):
        publisher's own seat <b>${c.own}</b>${c.own_legacy ? ` (+${c.own_legacy} under pre-merger names)` : ''},
        right name but no matching domain ${c.name_match}, resellers / intermediaries ${c.intermediary},
        someone else's publisher seat ${c.other_publisher}, confidential ${c.confidential},
        <b>seat not listed in sellers.json ${c.not_found}</b>.</p>`;
    }
    if (e.own_seats.length) h += seatTable("Publisher's own seats (sellers.json domain = publisher's domain)", e.own_seats);
    if (e.likely_own.length) h += seatTable('Probably theirs too (name matches, domain missing or google.com)', e.likely_own);
    if (e.other_publisher_examples.length) {
      h += `<p class="small">Seats marked DIRECT that belong to other companies, e.g. ${e.other_publisher_examples.map(s => `${esc(s.exchange)} ${esc(s.seller_id)} = ${esc(s.name)} (${esc(s.domain || 'no domain')})`).join('; ')}</p>`;
    }
    if (e.dead_examples.length) {
      h += `<p class="small">DIRECT seats the exchange's sellers.json doesn't list, e.g. ${e.dead_examples.map(s => `${esc(s.exchange)} ${esc(s.seller_id)} (line ${esc(s.line)})`).join('; ')}</p>`;
    }
    if (e.lookalikes) {
      h += `<p class="small"><b>Look-alikes:</b> ${e.lookalikes.count} seats on ${e.lookalikes.distinct_domains} other domains use the same name, e.g. ${esc(e.lookalikes.examples.slice(0, 5).join(', '))}</p>`;
    }
    if (e.page) {
      h += `<h3>Page language</h3><p class="small">${esc(e.page.url)} declares <code>lang="${esc(e.page.lang)}"</code>`;
      h += e.extra_pages.map(x => `<br>${esc(x.url)} declares <code>lang="${esc(x.lang)}"</code>`).join('');
      h += '</p>';
    }
    const stores = Object.entries(e.stores || {});
    if (stores.length) {
      h += '<h3>Store listings</h3><ul class="small">';
      h += stores.map(([k, s]) => s.error
        ? `<li>${esc(k)}: lookup failed (${esc(s.error)})</li>`
        : `<li>${esc(k)}: <a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a> by ${esc(s.developer)}, ${esc(s.age_rating || '')}${s.installs ? `, ${esc(s.installs)} installs` : ''}, site ${esc(s.developer_url || '-')}</li>`).join('');
      h += '</ul>';
    }
  }
  if (r.benchmarks && r.benchmarks.length) {
    h += `<h3>Outside numbers I compared against</h3><ul class="small">${r.benchmarks.map(b => `<li>${esc(b.label)}. <a href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.source)}</a></li>`).join('')}</ul>`;
  }
  if (issues.length) {
    h += `<h3>Issues on this row</h3><ul class="small">${issues.map(i => `<li><b>${esc(i.id)}</b> ${badge(i.severity)} ${esc(i.issue)}</li>`).join('')}</ul>`;
  }
  h += `<p class="muted small">Checked on ${esc(fmtDate(r.checked_on))}.</p>`;

  $('#drawer-body').innerHTML = h;
  $('#drawer').hidden = false;
  $('#backdrop').hidden = false;
  $('#drawer').scrollTop = 0;
}
function closeDrawer() {
  $('#drawer').hidden = true;
  $('#backdrop').hidden = true;
}

// ---------- issues ----------
function renderIssues(sev) {
  const rankOf = Object.fromEntries(DATA.top5.map(t => [t.id, t.rank]));
  $('#top5').innerHTML = `<div class="top5">${DATA.top5.map(t => `<div class="box">
      <span class="n">${t.rank}</span><b>${esc(t.title)}</b>
      <div class="muted small">rows ${esc(t.rows)}</div>
      <p class="small">${esc(t.why)}</p>
      <p class="small"><b>Fix:</b> ${esc(t.fix)}</p>
    </div>`).join('')}</div>`;

  const count = s => DATA.issues.filter(i => i.severity === s).length;
  $('#sev-filter').innerHTML = [['all', `all (${DATA.issues.length})`], ...SEVERITIES.map(s => [s, `${s} (${count(s)})`])]
    .map(([k, label]) => `<button data-sev="${k}" class="${k === sev ? 'active' : ''}">${label}</button>`).join('');

  $('#issue-list').innerHTML = DATA.issues.filter(i => sev === 'all' || i.severity === sev).map(i => `<details class="issue">
      <summary><b>${esc(i.id)}</b> ${badge(i.severity)} ${esc(i.issue)} <span class="muted small">· rows ${esc(i.rows)}${i.top5 ? ` · top-5 #${rankOf[i.top5]}` : ''}</span></summary>
      <div class="body">
        <p><b>Evidence:</b> ${esc(i.evidence)}</p>
        <p><b>Why it matters:</b> ${esc(i.why_it_matters)}</p>
        <p><b>Fix:</b> ${esc(i.fix)}</p>
        <p class="muted small">Found by: ${esc(i.found_by)}</p>
      </div>
    </details>`).join('');

  $('#auto-checks').innerHTML = DATA.checks.map(c => `<li><b>${esc(c.check)}</b>${c.rows ? ` <span class="muted">(rows ${esc(c.rows)})</span>` : ''}: ${esc(c.detail)}</li>`).join('');
}

// ---------- audience ----------
function renderAudience() {
  const a = DATA.audience;
  const tv9 = DATA.inventory.find(r => r.property_id === 'web:tv9hindi.com');
  const rows = a.rows.filter(x => !x.dimension.startsWith('derived'));
  const derived = a.rows.find(x => x.dimension.startsWith('derived'));
  const audienceIssues = DATA.issues.filter(i => /audience/i.test(i.rows));

  let h = `<div class="box info"><b>${esc(a.site)}</b>, ${esc(a.reach_m)}M reach. This split is in the console, but the site has no row in the export.
    I checked it anyway: it's a real Hindi news site${tv9 && tv9.own_seat_on.length ? `, sold through its own seats on ${esc(tv9.own_seat_on.join(', '))}` : ''}.
    ${tv9 ? `<button class="linkbtn" data-open="${esc(tv9.property_id)}">evidence</button>` : ''}</div>`;

  h += `<div class="table-wrap"><table><thead><tr><th>Dimension</th><th>Bucket</th><th class="num">Share (reported)</th><th class="num">~Users (M)</th><th>DV360 targeting bucket</th><th>Note</th></tr></thead><tbody>
    ${rows.map(x => `<tr><td>${esc(x.dimension)}</td><td>${esc(x.bucket)}</td><td class="num">${esc(x.share_pct_reported)}%</td><td class="num">${esc(x.approx_users_m)}</td><td>${esc(x.dv360_bucket)}</td><td class="small">${esc(x.note)}</td></tr>`).join('')}
  </tbody></table></div>
  <p class="muted small">~Users = 18M x share. It inherits every problem the 18M has (18 = 20 x 0.9, same pattern as most rows).</p>`;

  if (derived) {
    h += `<div class="box warn"><h3>"Women 25-34" can't be read off this split</h3>
      <p>The split gives gender and age separately. The only way to get women 25-34 is to multiply: ${esc(derived.share_pct_normalised)}% of the audience, about ${esc(derived.approx_users_m)}M.
      That's only true if gender and age are independent, and on news sites they usually aren't. I'd show this as "unknown, needs a gender x age table" and not as a number.</p></div>`;
  }
  h += `<h3>Problems with the split</h3><ul class="small">${audienceIssues.map(i => `<li><b>${esc(i.id)}</b> ${badge(i.severity)} ${esc(i.issue)}: ${esc(i.evidence)}</li>`).join('')}</ul>`;
  $('#audience-out').innerHTML = h;
}

// ---------- about ----------
function renderAbout() {
  const t = DATA.supply_totals;
  const groups = uniq(DATA.sources.map(s => s.group));
  let h = `<div class="box">
    <h3>What this is</h3>
    <p>The 16 rows from the brief's Discover Inventory export, cleaned and checked against public sources. Every row is matched to a real property with
    IDs (domain, App Store id, Play Store package), its ads.txt / app-ads.txt is fetched and saved, and every DIRECT seller line is looked up in that exchange's sellers.json.
    Nothing is edited silently: removed rows stay in the data with a reason, and reach / floor are shown as reported, with flags.</p>
  </div>
  <h3>How it's built</h3>
  <ol class="small">
    <li><code>npm run verify</code>: app stores, ads.txt / app-ads.txt, page language, sellers.json from ${DATA.exchanges_checked.length} exchanges. Saves dated snapshots with sha256.</li>
    <li><code>npm run clean</code>: runs the checks on the raw export, matches rows to properties, writes the cleaned CSVs and the issue log.</li>
    <li><code>npm run web</code> builds this page, <code>npm run search</code> runs the same search in the terminal.</li>
  </ol>
  <h3>What "own seat" means here</h3>
  <p class="small">A seller account in ads.txt only counts as the publisher's own if the exchange's sellers.json lists it with the publisher's domain (or the OWNERDOMAIN it declares).
  A matching company name alone counts as "probably theirs". Everything else is a reseller, a monetisation partner, or a seat the exchange doesn't list at all
  (closed, mistyped, or the sellers.json is incomplete).</p>`;
  if (t) {
    h += `<h3>Across all ${t.files} files</h3>
    <p class="small">${t.checked.toLocaleString()} DIRECT lines looked up. <b>${t.not_found} (${t.not_found_pct}%) name a seat the exchange's sellers.json doesn't list.</b>
    ${t.own} are the publisher's own seat, ${t.name_match} more carry the publisher's name, ${t.intermediary} are intermediaries, ${t.other_publisher} are other publishers' seats.
    (ndtv.com and ndtv.in serve the same file, counted once.)</p>`;
  }
  h += `<h3>Exchanges checked</h3><p class="small">${DATA.exchanges_checked.map(x => `${esc(x.exchange)}${x.error ? ' (failed)' : ` (${Number(x.total_seats).toLocaleString()} seats)`}`).join(', ')}</p>
  <h3>What I couldn't check</h3>
  <ul class="small">
    <li>Seats on exchanges outside these ${DATA.exchanges_checked.length} (and SpotX, whose sellers.json is gone).</li>
    <li>CTV store IDs for JioHotstar (Samsung / LG / Fire TV have no public lookup).</li>
    <li>Real reach, state split or gender x age for any property. Those need first-party or bid-stream data.</li>
    <li>Which platform each row came from. The export doesn't say.</li>
  </ul>
  <h3>Sources</h3>`;
  for (const g of groups) {
    h += `<p class="small"><b>${esc(g)}</b></p><ul class="small">${DATA.sources.filter(s => s.group === g).map(s => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)}</a></li>`).join('')}</ul>`;
  }
  $('#about-out').innerHTML = h;
}

// ---------- start ----------
async function main() {
  try {
    DATA = await fetch('data.json').then(r => r.json());
  } catch (err) {
    $('#search-out').innerHTML = '<div class="box warn">Could not load data.json. If you opened index.html straight from disk, run <code>npm run serve</code> instead (browsers block fetch on file://).</div>';
    return;
  }
  $('#snap').textContent = fmtDate(DATA.snapshot_date);

  $('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });
  $('#search-form').addEventListener('submit', e => { e.preventDefault(); doSearch(); });
  document.querySelectorAll('[data-q]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); $('#q').value = a.dataset.q; doSearch(); }));
  $('#status-filter').addEventListener('click', e => { const b = e.target.closest('button'); if (b) renderInventory(b.dataset.status); });
  $('#sev-filter').addEventListener('click', e => { const b = e.target.closest('button'); if (b) renderIssues(b.dataset.sev); });
  document.addEventListener('click', e => { const t = e.target.closest('[data-open]'); if (t) openDrawer(t.dataset.open); });
  $('#drawer-close').addEventListener('click', closeDrawer);
  $('#backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });

  $('#q').value = new URLSearchParams(location.search).get('q') || DEFAULT_Q;
  doSearch();
  renderInventory('all');
  renderIssues('all');
  renderAudience();
  renderAbout();

  const tab = location.hash.slice(1);
  if (tab && document.getElementById(`tab-${tab}`)) showTab(tab);
}

main();
