// sellers.json: each exchange publishes who owns each seller account (seat).
// ads.txt says "seat X on exchange Y may sell my inventory, DIRECT or RESELLER".
// sellers.json on exchange Y says "seat X belongs to <name>, <domain>, PUBLISHER/INTERMEDIARY".
// Putting the two together tells you whether the publisher really sells through its own seat.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { p, ensureDir } from './util.js';

// exchanges I check (the big ones DV360 buys from + what shows up most in Indian ads.txt files).
// SpotX's old sellers.json is gone (it's Magnite now) so it's not here.
export const EXCHANGES = [
  { system: 'google.com', name: 'Google Ad Manager / AdX', url: 'https://storage.googleapis.com/adx-rtb-dictionaries/sellers.json' },
  { system: 'pubmatic.com', name: 'PubMatic', url: 'https://pubmatic.com/sellers.json' },
  { system: 'rubiconproject.com', name: 'Magnite', url: 'https://rubiconproject.com/sellers.json' },
  { system: 'indexexchange.com', name: 'Index Exchange', url: 'https://indexexchange.com/sellers.json' },
  { system: 'openx.com', name: 'OpenX', url: 'https://openx.com/sellers.json' },
  { system: 'appnexus.com', name: 'Microsoft Monetize (Xandr)', url: 'https://appnexus.com/sellers.json' },
  { system: 'smartadserver.com', name: 'Equativ', url: 'https://smartadserver.com/sellers.json' },
  { system: 'inmobi.com', name: 'InMobi', url: 'https://inmobi.com/sellers.json' },
  { system: 'triplelift.com', name: 'TripleLift', url: 'https://triplelift.com/sellers.json' },
  { system: 'sharethrough.com', name: 'Sharethrough', url: 'https://sharethrough.com/sellers.json' },
  { system: 'onetag.com', name: 'OneTag', url: 'https://onetag.com/sellers.json' },
  { system: 'lijit.com', name: 'Sovrn', url: 'https://lijit.com/sellers.json' },
  { system: 'themediagrid.com', name: 'MediaGrid (Criteo)', url: 'https://themediagrid.com/sellers.json' },
  { system: 'tremorhub.com', name: 'Magnite Streaming (ex-Telaria/Tremor)', url: 'https://tremorhub.com/sellers.json', alsoFor: ['telaria.com'] },
  { system: 'freewheel.tv', name: 'FreeWheel', url: 'https://freewheel.tv/sellers.json' },
  { system: 'media.net', name: 'Media.net', url: 'https://media.net/sellers.json' },
  { system: 'smaato.com', name: 'Smaato', url: 'https://smaato.com/sellers.json' },
  { system: 'teads.tv', name: 'Teads', url: 'https://teads.tv/sellers.json' },
  { system: 'video.unrulymedia.com', name: 'Nexxen (Unruly)', url: 'https://video.unrulymedia.com/sellers.json' },
  { system: '33across.com', name: '33Across', url: 'https://33across.com/sellers.json' },
  { system: 'amxrtb.com', name: 'AMX', url: 'https://amxrtb.com/sellers.json' },
];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CACHE = p('.cache', 'sellers');
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;

export function exchangeFor(system) {
  return EXCHANGES.find(e => e.system === system || (e.alsoFor || []).includes(system));
}

export function normDomain(d) {
  if (!d) return null;
  return String(d).toLowerCase().trim()
    .replace(/^https?:\/\//, '').replace(/\/.*$/, '')
    .replace(/^(www|m)\./, '');
}

// download once, reuse for a week (google's file alone is ~100 MB, so it stays out of git)
async function download(ex) {
  ensureDir(CACHE);
  const file = path.join(CACHE, `${ex.system}.json`);
  const metaFile = path.join(CACHE, `${ex.system}.meta.json`);
  if (fs.existsSync(file) && fs.existsSync(metaFile)) {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    if (Date.now() - new Date(meta.fetched_at).getTime() < MAX_AGE_MS) return { file, meta };
  }
  const res = await fetch(ex.url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(300000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));
  const meta = { system: ex.system, url: ex.url, final_url: res.url, fetched_at: new Date().toISOString(), bytes: fs.statSync(file).size };
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));
  return { file, meta };
}

// load an exchange's sellers.json but only keep the seats we care about:
// the seller ids our properties list, any seat whose domain is one of our publishers' domains,
// and seats that look like copies of a name we're worried about (look-alike sites)
export async function loadSeats(ex, neededIds, ownerDomains, lookalikes = []) {
  const { file, meta } = await download(ex);
  let json;
  try {
    json = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (e) {
    throw new Error('could not parse sellers.json: ' + e.message);
  }
  const all = Array.isArray(json.sellers) ? json.sellers : [];
  const byId = new Map();
  const byDomain = new Map();
  const lookalikeHits = new Map(lookalikes.map(l => [l.id, []]));
  for (const s of all) {
    const id = String(s.seller_id).trim().toLowerCase();
    const dom = normDomain(s.domain);
    if (neededIds.has(id)) byId.set(id, s);
    if (dom && ownerDomains.has(dom)) {
      if (!byDomain.has(dom)) byDomain.set(dom, []);
      byDomain.get(dom).push(s);
    }
    for (const l of lookalikes) {
      if ((l.re.test(s.name || '') || l.re.test(s.domain || '')) && !l.own.has(dom)) lookalikeHits.get(l.id).push(s);
    }
  }
  return { meta: { ...meta, total_seats: all.length }, byId, byDomain, lookalikeHits };
}

// what is this DIRECT line really?
// own          = sellers.json domain is the publisher's domain (the only thing I count as proof)
// own_legacy   = domain of an old brand of the same company (voot.com for JioStar)
// name_match   = name looks like the publisher but the domain is missing/different -> "likely own", not proof
export function classify(seat, own, legacy, nameRe) {
  if (!seat) return 'not_found'; // seller id isn't listed in the exchange's sellers.json (closed seat, typo, or incomplete file)
  if (seat.is_confidential === 1 || seat.is_confidential === true || seat.is_confidential === '1') return 'confidential';
  const d = normDomain(seat.domain);
  if (d && own.has(d)) return 'own';
  if (d && legacy.has(d)) return 'own_legacy';
  if (nameRe && nameRe.test(seat.name || '')) return 'name_match';
  const type = String(seat.seller_type || '').toUpperCase();
  if (type === 'PUBLISHER') return 'other_publisher'; // someone else's publisher account declared DIRECT
  return 'intermediary'; // INTERMEDIARY or BOTH, with a domain that isn't the publisher's
}

// sellers.json files contain names of individual people. I don't want to republish those,
// so anything that doesn't look like a company name gets replaced.
const COMPANY = /\b(ltd|limited|llc|inc|pvt|private|gmbh|sas?|srl|s\.l|co|corp|corporation|company|media|digital|technolog\w*|network|group|games|studios?|holdings?|fz\w*|dmcc|pte|bv|ag|plc|llp|solutions|ventures|labs|ads|advertising|publish\w*|news|tv|entertainment|enterprises|international|interactive|broadcast\w*|infotech|software|tech|marketing|agency|exchange|apps?|online|services|global|india|systems|partners|platform|mobile|communications|proprietary|ortb|pg|eb|ob|via)\b/i;
const letters = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
export function safeName(seat) {
  if (!seat) return null;
  if (!seat.name) return seat.is_confidential ? '(confidential)' : '(no name)';
  const name = String(seat.name).trim();
  const type = String(seat.seller_type || '').toUpperCase();
  if (type === 'INTERMEDIARY' || type === 'BOTH') return name; // people don't run resale businesses as themselves, mostly
  if (COMPANY.test(name)) return name;
  const label = letters((normDomain(seat.domain) || '').split('.')[0]);
  const firstWord = letters(name.split(/\s+/)[0]);
  if (label.length >= 2 && (letters(name).includes(label) || (firstWord.length >= 3 && label.includes(firstWord)))) return name;
  return 'individual (name withheld)';
}

export function seatSummary(ex, sellerId, seat) {
  return {
    exchange: ex.name,
    system: ex.system,
    seller_id: sellerId,
    name: safeName(seat),
    domain: seat ? normDomain(seat.domain) : null,
    seller_type: seat ? String(seat.seller_type || '').toUpperCase() || null : null,
  };
}
