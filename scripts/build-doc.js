// npm run doc
// doc/takehome.html -> doc/SpendOptix_TakeHome_Kunal_Sharma.pdf (A4, rendered with headless Chrome)
// fills {{REPO_URL}} / {{DEMO_URL}} from doc/links.json and complains if the PDF goes over 2 pages (the brief's limit)
import fs from 'node:fs';
import puppeteer from 'puppeteer';
import { p, readJson } from './lib/util.js';

const links = readJson(p('doc', 'links.json'));
let html = fs.readFileSync(p('doc', 'takehome.html'), 'utf8');
for (const [key, value] of Object.entries(links)) {
  if (!key.startsWith('_')) html = html.replaceAll(`{{${key}}}`, value);
}
const unfilled = html.match(/\{\{\w+\}\}/g);
if (unfilled) console.log('unfilled placeholders:', [...new Set(unfilled)].join(', '));
if (/YOUR-USERNAME/.test(html)) console.log('note: doc/links.json still has the placeholder repo link');

const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
await page.setContent(html, { waitUntil: 'load' });
const pdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
await browser.close();

const out = p('doc', 'SpendOptix_TakeHome_Kunal_Sharma.pdf');
fs.writeFileSync(out, pdf);
const pages = (Buffer.from(pdf).toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
console.log(`wrote doc/SpendOptix_TakeHome_Kunal_Sharma.pdf (${pages} page${pages === 1 ? '' : 's'})`);
if (pages > 2) {
  console.log('!! over the 2-page limit, cut something');
  process.exitCode = 1;
}
