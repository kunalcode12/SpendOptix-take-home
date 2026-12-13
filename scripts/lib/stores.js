// app store lookups - used to find the developer website (that's where app-ads.txt lives)
// iOS: Apple's public lookup API. Android: google-play-scraper (no key needed).
import gplay from 'google-play-scraper';

export async function appStoreLookup(id) {
  try {
    const res = await fetch(`https://itunes.apple.com/lookup?id=${id}&country=in`, { signal: AbortSignal.timeout(20000) });
    const json = await res.json();
    const a = json.results && json.results[0];
    if (!a) return { id, error: 'not found in IN store' };
    return {
      id,
      title: a.trackName,
      bundle_id: a.bundleId,
      seller: a.sellerName,
      developer_url: a.sellerUrl || null,
      genre: a.primaryGenreName,
      age_rating: a.contentAdvisoryRating,
      ui_languages: a.languageCodesISO2A || [],
      store_url: a.trackViewUrl ? a.trackViewUrl.split('?')[0] : null,
    };
  } catch (e) {
    return { id, error: e.message };
  }
}

export async function playStoreLookup(appId) {
  try {
    const a = await gplay.app({ appId, country: 'in', lang: 'en' });
    return {
      id: appId,
      title: a.title,
      developer: a.developer,
      developer_url: a.developerWebsite || null,
      genre: a.genre,
      age_rating: a.contentRating,
      installs: a.installs,
      store_url: a.url,
    };
  } catch (e) {
    return { id: appId, error: e.message };
  }
}
