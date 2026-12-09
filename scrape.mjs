// Recruit Board nightly scraper.
// Reads the kingdom list from Supabase, opens each DragonStats dashboard in a headless browser,
// takes the latest scan (and the previous one for daily changes) and saves it to Supabase.
import { chromium } from 'playwright';
import { createClient } from '@supabase/supabase-js';

const URL = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_KEY;
if (!URL || !KEY) { console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY secret.'); process.exit(1); }
const sb = createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Runs inside the DragonStats page. Returns null until the player table data is in memory.
const EXTRACT = (waitedMs) => {
  const tbl = document.querySelector('table');
  if (!tbl) return null;
  const fk = Object.keys(tbl).find(k => k.startsWith('__reactFiber'));
  let f = fk && tbl[fk], q = null;
  for (let i = 0; i < 25 && f; i++) { const p = f.memoizedProps; if (p && p.playersQuery && p.playersQuery.playersByUpdateId) { q = p.playersQuery; break; } f = f.return; }
  if (!q) return null;
  const ids = Object.keys(q.playersByUpdateId).filter(i => (q.playersByUpdateId[i] || []).length);
  if (!ids.length || (ids.length < 2 && waitedMs < 8000)) return null;
  const scans = ids.map(i => q.playersByUpdateId[i]).sort((a, b) => new Date(b[0].scanned_at) - new Date(a[0].scanned_at));
  const L = scans[0], prev = {};
  (scans[1] || []).forEach(p => prev[p.player_id] = p);
  const rows = L.map(p => {
    const s = p.stats || {}, o = prev[p.player_id], os = (o && o.stats) || {};
    const d = (a, b) => (o && a != null && b != null) ? a - b : null;
    const wm = ['weekMeritsArchers', 'weekMeritsCavalry', 'weekMeritsInfantry', 'weekMeritsMages', 'weekMeritsOther'].reduce((a, x) => a + (s[x] || 0), 0);
    return [p.server_id, p.player_id, p.name, p.alliance || '', s.faction, p.power, s.TopPower, s.totalMerits, s.kvk_merits, s.enemy_pvpmoney, wm,
      s.meritsInfantry, s.meritsCavalry, s.meritsArchers, s.meritsMages, s.meritsOther, s.abyssMerits, s.UnitKill, s.NumberOfDeath, s.NumberOfHeal,
      s.t4_dead_num, s.t5_dead_num, s.t4_heal_num, s.t5_heal_num, s.t4_bad_hurt, s.t5_bad_hurt, s.VictoryTimes, s.FailureTimes, s.AttackCityTimes, s.ScoutTimes,
      s.castleLevel, s.maxUnitTier, s.kvkJoinCnt, s.kvkWinCnt, s.legendaryArtifacts, s.awakenedLegendaryHeroes, s.gemsSpent, s.loginStreakDays, s.HelpTimes,
      s.CollectedVolume, s.CountOfTrade, s.arenaClassTier, s.sunsetBestRank, s.yeanJoinCnt, s.yeanWinCnt, s.castleServerId, s.lastLoginTime,
      d(p.power, o && o.power), d(s.totalMerits, os.totalMerits), d(s.UnitKill, os.UnitKill), d(s.NumberOfHeal, os.NumberOfHeal), d(s.NumberOfDeath, os.NumberOfDeath)];
  });
  return { at: L[0].scanned_at, n: L.length, rows };
};

async function scrapeOne(page, kingdom, id) {
  await page.goto(`https://dragonstats.com/dashboard/${id}#players`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    await sleep(1000);
    const r = await page.evaluate(EXTRACT, Date.now() - t0).catch(() => null);
    if (r && r.n) return r;
  }
  throw new Error('player table did not load');
}

const started = new Date().toISOString();
const { data: kds, error } = await sb.from('kingdoms').select('kingdom,dashboard_id').order('kingdom');
if (error) { console.error('Could not read kingdom list:', error.message); process.exit(1); }
console.log(`Scraping ${kds.length} kingdoms`);

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 1400, height: 900 },
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  locale: 'en-US',
});
let page = await ctx.newPage();
let ok = 0; const failed = [];

for (const { kingdom, dashboard_id } of kds) {
  let done = false;
  for (let attempt = 1; attempt <= 2 && !done; attempt++) {
    try {
      const r = await scrapeOne(page, kingdom, dashboard_id);
      const { error: e } = await sb.from('kingdom_scans').upsert({
        kingdom, dashboard_id, scanned_at: r.at, n: r.n, rows: r.rows, fetched_at: new Date().toISOString(),
      });
      if (e) throw new Error('save failed: ' + e.message);
      console.log(`#${kingdom}: ${r.n} players (scan ${r.at})`);
      ok++; done = true;
    } catch (err) {
      console.log(`#${kingdom}: attempt ${attempt} failed - ${err.message}`);
      try { await page.close(); } catch {}
      page = await ctx.newPage();
      await sleep(5000);
    }
  }
  if (!done) failed.push(kingdom);
  await sleep(1500); // be gentle with DragonStats
}

await browser.close();
await sb.from('scrape_runs').insert({ started_at: started, finished_at: new Date().toISOString(), ok, failed: failed.join(',') });
console.log(`Done: ${ok} saved, ${failed.length} failed${failed.length ? ' (' + failed.join(', ') + ')' : ''}`);
if (ok === 0) process.exit(1); // makes GitHub email you that the run failed
