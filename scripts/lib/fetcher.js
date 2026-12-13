import { looksLikeHtml } from './adstxt.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
let browser = null;

function blocked(status, body) {
  if ([401, 403, 429, 503].includes(status)) return true;
  return /access denied|attention required|just a moment|request blocked/i.test(String(body).slice(0, 3000));
}

async function plainFetch(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'text/plain,text/html;q=0.9,*/*;q=0.8' },
    redirect: 'follow',
    signal: AbortSignal.timeout(30000),
  });
  const body = await res.text();
  return {
    url,
    finalUrl: res.url,
    status: res.status,
    contentType: res.headers.get('content-type') || '',
    body,
    method: 'fetch',
  };
}

async function getBrowser() {
  if (!browser) {
    const puppeteer = (await import('puppeteer')).default;
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  }
  return browser;
}

async function browserFetch(url) {
  const b = await getBrowser();
  const page = await b.newPage();
  try {
    await page.setUserAgent(UA);
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const status = res ? res.status() : 0;
    const contentType = res ? res.headers()['content-type'] || '' : '';
    // text files render inside a <pre>, so innerText gives the raw file back.
    // for html pages we also want lang + title
    const info = await page.evaluate(() => ({
      text: document.body ? document.body.innerText : '',
      lang: document.documentElement.getAttribute('lang'),
      title: document.title,
    }));
    return {
      url,
      finalUrl: page.url(),
      status,
      contentType,
      body: contentType.includes('html') ? await page.content() : info.text,
      lang: info.lang,
      title: info.title,
      method: 'browser',
    };
  } finally {
    await page.close();
  }
}

// main entry. never throws - errors come back in .error
export async function fetchText(url) {
  let first;
  try {
    first = await plainFetch(url);
    if (!blocked(first.status, first.body)) return first;
  } catch (e) {
    first = { url, status: 0, body: '', error: e.message, method: 'fetch' };
  }
  try {
    const second = await browserFetch(url);
    second.note = `plain fetch got ${first.status || first.error}, retried in headless Chrome`;
    return second;
  } catch (e) {
    return { ...first, error: (first.error ? first.error + ' | ' : '') + 'browser: ' + e.message };
  }
}

// is this response a real ads.txt / app-ads.txt? (soft 404s come back as 200 + html)
export function isValidAdsFile(res) {
  if (!res || res.status !== 200 || !res.body) return false;
  if (looksLikeHtml(res.body)) return false;
  return /,\s*(direct|reseller)/i.test(res.body);
}

// homepage language + title (for checking the language column)
export async function pageInfo(url) {
  const res = await fetchText(url);
  if (res.lang !== undefined) {
    return { url, finalUrl: res.finalUrl, status: res.status, lang: res.lang, title: res.title, method: res.method };
  }
  const head = String(res.body || '').slice(0, 20000);
  const lang = (head.match(/<html[^>]*\blang=["']?([\w-]+)/i) || [])[1] || null;
  const title = ((head.match(/<title[^>]*>([^<]*)/i) || [])[1] || '').trim() || null;
  return { url, finalUrl: res.finalUrl, status: res.status, lang, title, method: res.method, error: res.error };
}

export async function closeBrowser() {
  if (browser) await browser.close();
  browser = null;
}
