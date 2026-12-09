// Recruit Board local scan.
// Opens each tracked kingdom's DragonStats dashboard on this PC and writes one scan file
// (etrn-tarama-YYYY-MM-DD.json) that you upload on the site with "Tarama dosyasını yükle".
// No Supabase keys are needed here.
//
// Usage: double-click tara.cmd, or run   node local-scrape.mjs [kingdoms.json] [--show]
//   kingdoms.json  the list from the site's "Krallık listesini indir" button.
//                  Looked for here first, then in your Downloads folder.
//   --show         opens a visible browser window instead of a hidden one.
import { chromium } from 'playwright';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrapeOne, FORMAT } from '../board-core.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const downloads = join(homedir(), 'Downloads');
const args = process.argv.slice(2);
const show = args.includes('--show');
const listArg = args.find(a => !a.startsWith('--'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PAUSE_MS = 3000; // pause between kingdoms, to be gentle with DragonStats

const listPath = [listArg && resolve(listArg), join(here, 'kingdoms.json'), join(downloads, 'kingdoms.json')].find(p => p && existsSync(p));
if (!listPath) {
  console.error('kingdoms.json bulunamadı. Sitede "Takım ve krallıklar" bölümündeki "Krallık listesini indir" butonuna bas,');
  console.error('dosyayı İndirilenler klasörüne veya bu klasöre kaydet, sonra tekrar çalıştır.');
  process.exit(1);
}
let kds;
try {
  kds = JSON.parse(readFileSync(listPath, 'utf8'));
  if (!Array.isArray(kds) || !kds.every(k => Number.isInteger(k.kingdom) && /^[a-z0-9]+$/i.test(k.dashboard_id || ''))) throw new Error('beklenen biçimde değil');
} catch (e) { console.error(`${listPath} okunamadı: ${e.message}`); process.exit(1); }

console.log(`${kds.length} krallık taranacak (liste: ${listPath})`);
const started = new Date().toISOString();
const browser = await chromium.launch({ headless: !show });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-US' });
let page = await ctx.newPage();
const results = [], failed = [];

for (const [i, { kingdom, dashboard_id }] of kds.entries()) {
  let done = false;
  for (let attempt = 1; attempt <= 2 && !done; attempt++) {
    try {
      const r = await scrapeOne(page, dashboard_id);
      results.push({ kingdom, dashboard_id, ...r });
      console.log(`[${i + 1}/${kds.length}] #${kingdom}: ${r.n} oyuncu (tarama ${r.at})`);
      done = true;
    } catch (err) {
      console.log(`[${i + 1}/${kds.length}] #${kingdom}: deneme ${attempt} olmadı - ${err.message.slice(0, 300)}`);
      try { await page.close(); } catch {}
      page = await ctx.newPage();
      await sleep(5000);
    }
  }
  if (!done) failed.push(kingdom);
  if (!results.length && failed.length >= 3) { console.log('İlk 3 krallığın hepsi olmadı; durduruluyor.'); break; }
  await sleep(PAUSE_MS);
}
await browser.close();

if (!results.length) { console.error('Hiç krallık okunamadı, dosya yazılmadı.'); process.exit(1); }
const out = join(existsSync(downloads) ? downloads : here, `etrn-tarama-${started.slice(0, 10)}.json`);
writeFileSync(out, JSON.stringify({ format: FORMAT, version: 1, started_at: started, finished_at: new Date().toISOString(), results, failed }));
console.log(`\nBitti: ${results.length} krallık okundu, ${failed.length} olmadı${failed.length ? ' (' + failed.join(', ') + ')' : ''}.`);
console.log(`Dosya: ${out}`);
console.log('Şimdi sitede "Tarama dosyasını yükle" butonuna bas ve bu dosyayı seç.');
