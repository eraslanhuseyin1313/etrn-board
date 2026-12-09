// Recruit Board scraper for the GitHub Action.
// Note: DragonStats does not send its data to GitHub's servers any more, so this usually fails there.
// Use local/tara.cmd on your own PC instead and upload the file on the site.
// Reads the kingdom list from Supabase, opens each DragonStats dashboard in a headless browser
// and saves the results with the shared logic in board-core.mjs.
import { chromium } from 'playwright';
import { createClient } from '@supabase/supabase-js';
import { scrapeOne, ingest } from './board-core.mjs';

const URL = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_KEY;
const GR = (process.env.GITHUB_REPOSITORY || '').split('/');
const BOARD_URL = process.env.BOARD_URL || (GR.length === 2 ? `https://${GR[0].toLowerCase()}.github.io/${GR[1]}/` : '');
if (!URL || !KEY) { console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY secret.'); process.exit(1); }
const sb = createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const started = new Date().toISOString();
const { data: kds, error } = await sb.from('kingdoms').select('kingdom,dashboard_id').order('kingdom');
if (error) { console.error('Could not read kingdom list:', error.message); process.exit(1); }
console.log(`Scraping ${kds.length} kingdoms`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-US' });
let page = await ctx.newPage();
let shotTaken = false;
const onFail = async p => { if (!shotTaken) { shotTaken = true; await p.screenshot({ path: 'failure.png' }); } };
const results = [], failed = [];

for (const { kingdom, dashboard_id } of kds) {
  let done = false;
  for (let attempt = 1; attempt <= 2 && !done; attempt++) {
    try {
      const r = await scrapeOne(page, dashboard_id, { onFail });
      results.push({ kingdom, dashboard_id, ...r });
      done = true;
    } catch (err) {
      console.log(`#${kingdom}: attempt ${attempt} failed - ${err.message}`);
      try { await page.close(); } catch {}
      page = await ctx.newPage();
      await sleep(5000);
    }
  }
  if (!done) failed.push(kingdom);
  if (!results.length && failed.length >= 3) { console.log('First 3 kingdoms all failed; stopping early.'); break; }
  await sleep(1500); // be gentle with DragonStats
}
await browser.close();

const { ok } = await ingest(sb, { started_at: started, results, failed }, { log: m => console.log(m), webhook: process.env.DISCORD_WEBHOOK_URL, boardUrl: BOARD_URL });
if (ok === 0) process.exit(1); // makes GitHub email you that the run failed
