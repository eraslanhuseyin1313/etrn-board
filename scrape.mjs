// Recruit Board nightly scraper.
// Reads the kingdom list from Supabase, opens each DragonStats dashboard in a headless browser,
// takes the latest scan (and the previous one for daily changes) and saves it to Supabase.
// It also keeps a nightly history (for charts and 7-day gains) and, when DISCORD_WEBHOOK_URL is set,
// posts the night's best new candidates to Discord.
import { chromium } from 'playwright';
import { createClient } from '@supabase/supabase-js';

const URL = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_KEY;
let WEBHOOK = process.env.DISCORD_WEBHOOK_URL || '';
const GR = (process.env.GITHUB_REPOSITORY || '').split('/');
const BOARD_URL = process.env.BOARD_URL || (GR.length === 2 ? `https://${GR[0].toLowerCase()}.github.io/${GR[1]}/` : '');
if (!URL || !KEY) { console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY secret.'); process.exit(1); }
const sb = createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let shotTaken = false; // screenshot of the first failed page, uploaded by the workflow
const GAIN_DAYS = 7, KEEP_DAYS = 120;

// Row layout (must match FIELDS in index.html): ... 7 merits, 9 enemy merits, 17 kills, 18 dead, 19 healed,
// 46 last login, 47-51 daily changes, 52 merit gain, 53 kill gain (over gain_days).
const I = { id: 1, p: 5, m: 7, em: 9, kill: 17, dead: 18, heal: 19, ll: 46 };
const compact = r => [r[I.id], r[I.p], r[I.m], r[I.kill], r[I.dead], r[I.heal], r[I.em]];

// Runs inside the DragonStats page. Returns null until the player table data is in memory.
const EXTRACT = (waitedMs) => {
  // The dashboard has several tables; find the one whose React props hold the players query.
  let q = null;
  for (const tbl of document.querySelectorAll('table')) {
    const fk = Object.keys(tbl).find(k => k.startsWith('__reactFiber'));
    let f = fk && tbl[fk];
    for (let i = 0; i < 40 && f; i++) { const p = f.memoizedProps; if (p && p.playersQuery && p.playersQuery.playersByUpdateId) { q = p.playersQuery; break; } f = f.return; }
    if (q) break;
  }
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
  const P = scans[1];
  const prevRows = P ? P.map(p => { const s = p.stats || {}; return [p.player_id, p.power, s.totalMerits, s.UnitKill, s.NumberOfDeath, s.NumberOfHeal, s.enemy_pvpmoney]; }) : null;
  return { at: L[0].scanned_at, n: L.length, rows, prevAt: P ? P[0].scanned_at : null, prevRows };
};

async function scrapeOne(page, kingdom, id) {
  await page.goto(`https://dragonstats.com/dashboard/${id}#players`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    await sleep(1000);
    // The dashboard is one long page now; the players table only mounts once its section is on screen.
    await page.evaluate(() => { const s = document.getElementById('players'); if (s) s.scrollIntoView({ block: 'start' }); }).catch(() => {});
    const r = await page.evaluate(EXTRACT, Date.now() - t0).catch(() => null);
    if (r && r.n) return r;
  }
  const seen = await page.evaluate(() => {
    const main = document.querySelector('main') || document.body;
    return { url: location.href, title: document.title, tables: document.querySelectorAll('table').length,
      players: !!document.getElementById('players'), text: main.innerText.replace(/\s+/g, ' ').slice(0, 600) };
  }).catch(() => ({}));
  if (!shotTaken) { shotTaken = true; await page.screenshot({ path: 'failure.png', fullPage: false }).catch(() => {}); }
  throw new Error(`player table did not load (url: ${seen.url}, page: "${seen.title}", tables: ${seen.tables}, #players section: ${seen.players}, main text: "${seen.text}")`);
}

const dayOf = iso => iso.slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

// Saves history and adds the merit / kill gain since about GAIN_DAYS ago to each row.
async function withHistory(kingdom, r) {
  const today = dayOf(r.at);
  if (r.prevRows && r.prevAt && dayOf(r.prevAt) < today) {
    await sb.from('player_history').upsert({ kingdom, day: dayOf(r.prevAt), rows: r.prevRows }, { onConflict: 'kingdom,day', ignoreDuplicates: true });
  }
  const { data: base } = await sb.from('player_history').select('day,rows').eq('kingdom', kingdom)
    .gte('day', addDays(today, -GAIN_DAYS)).lt('day', today).order('day').limit(1);
  let gainDays = null;
  if (base && base.length) {
    gainDays = daysBetween(base[0].day, today);
    const old = {};
    base[0].rows.forEach(x => old[x[0]] = x);
    r.rows.forEach(row => {
      const o = old[row[I.id]];
      row[52] = o && row[I.m] != null && o[2] != null ? row[I.m] - o[2] : null;
      row[53] = o && row[I.kill] != null && o[3] != null ? row[I.kill] - o[3] : null;
    });
  } else r.rows.forEach(row => { row[52] = null; row[53] = null; });
  const { error } = await sb.from('player_history').upsert({ kingdom, day: today, rows: r.rows.map(compact) }, { onConflict: 'kingdom,day' });
  if (error) console.log(`#${kingdom}: history not saved - ${error.message}`);
  return gainDays;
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
let ok = 0; const failed = []; const ALL = []; let ref = 0;

for (const { kingdom, dashboard_id } of kds) {
  let done = false;
  for (let attempt = 1; attempt <= 2 && !done; attempt++) {
    try {
      const r = await scrapeOne(page, kingdom, dashboard_id);
      let gainDays = null;
      try { gainDays = await withHistory(kingdom, r); } catch (e) { console.log(`#${kingdom}: history step failed - ${e.message}`); }
      const rec = { kingdom, dashboard_id, scanned_at: r.at, n: r.n, rows: r.rows, gain_days: gainDays, fetched_at: new Date().toISOString() };
      let { error: e } = await sb.from('kingdom_scans').upsert(rec);
      if (e && /gain_days/.test(e.message)) { delete rec.gain_days; ({ error: e } = await sb.from('kingdom_scans').upsert(rec)); } // new SQL not run yet
      if (e) throw new Error('save failed: ' + e.message);
      console.log(`#${kingdom}: ${r.n} players (scan ${r.at}${gainDays ? `, gains over ${gainDays}d` : ''})`);
      r.rows.forEach(row => ALL.push({ row, gainDays }));
      ref = Math.max(ref, Date.parse(r.at));
      ok++; done = true;
    } catch (err) {
      console.log(`#${kingdom}: attempt ${attempt} failed - ${err.message}`);
      try { await page.close(); } catch {}
      page = await ctx.newPage();
      await sleep(5000);
    }
  }
  if (!done) failed.push(kingdom);
  if (ok === 0 && failed.length >= 3) { console.log('First 3 kingdoms all failed; stopping early. See failure.png in the run artifacts.'); break; }
  await sleep(1500); // be gentle with DragonStats
}

await browser.close();
await sb.from('scrape_runs').insert({ started_at: started, finished_at: new Date().toISOString(), ok, failed: failed.join(',') });
await sb.from('player_history').delete().lt('day', addDays(new Date().toISOString().slice(0, 10), -KEEP_DAYS));
console.log(`Done: ${ok} saved, ${failed.length} failed${failed.length ? ' (' + failed.join(', ') + ')' : ''}`);

// ---------- Discord: tonight's best new candidates ----------
// Same score and "active fighter" rule as the board: active in the last 3 days and in the top 3% for
// merit or kill gain. Players that already have a status, are ignored, or were posted in the last 14 days are skipped.
async function postDiscord() {
  if (!WEBHOOK) { const { data } = await sb.from('app_settings').select('value').eq('key', 'discord_webhook').maybeSingle(); WEBHOOK = (data && data.value || '').trim(); }
  if (!/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//.test(WEBHOOK)) { console.log('Discord: no webhook link set on the site, skipped.'); return; }
  if (!ALL.length) return;
  const P = ALL.map(({ row, gainDays }) => ({
    k: row[0], id: row[1], n: row[2], a: row[3], p: row[5] || 0, m: row[7] || 0, em: row[9] || 0, kill: row[17] || 0,
    ll: row[I.ll], gm: row[52] ?? row[48], gk: row[53] ?? row[49], gd: gainDays || 1,
  }));
  P.forEach(p => { p.ago = p.ll ? (ref - p.ll) / 864e5 : 999; p.mp = p.p > 0 ? p.em / p.p * 100 : 0; });
  const pct = key => { const v = P.map(p => p[key] || 0).sort((a, b) => a - b), n = v.length; return x => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (v[m] < (x || 0)) lo = m + 1; else hi = m; } return lo / n; }; };
  const pm = pct('m'), pk = pct('kill'), pp = pct('p'), pr = pct('mp'), pe = pct('em'), pgm = pct('gm'), pgk = pct('gk');
  P.forEach(p => {
    const a = p.ago <= 3 ? 1 : p.ago <= 7 ? .85 : p.ago <= 30 ? .6 : .3;
    p.sc = Math.round(100 * a * (.3 * pm(p.m) + .25 * pk(p.kill) + .2 * pp(p.p) + .15 * pr(p.mp) + .1 * pe(p.em)));
    p.fighter = p.ago <= 3 && ((p.gm > 0 && pgm(p.gm) >= .97) || (p.gk > 0 && pgk(p.gk) >= .97));
  });
  const marks = {}, posted = new Set();
  for (let i = 0; ; i += 1000) {
    const { data } = await sb.from('player_marks').select('pkey,status,ignored').range(i, i + 999);
    (data || []).forEach(m => marks[m.pkey] = m); if (!data || data.length < 1000) break;
  }
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  for (let i = 0; ; i += 1000) {
    const { data } = await sb.from('discord_posted').select('pkey').gt('posted_at', since).range(i, i + 999);
    (data || []).forEach(m => posted.add(m.pkey)); if (!data || data.length < 1000) break;
  }
  const fmt = n => { if (n == null || isNaN(n)) return '–'; const a = Math.abs(n); return a >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n)); };
  const pick = P.filter(p => { const k = p.k + ':' + p.id, m = marks[k]; return p.fighter && p.sc >= 50 && !posted.has(k) && !(m && (m.ignored || m.status)); })
    .sort((a, b) => b.sc - a.sc).slice(0, 10);
  const head = `**Gece taraması bitti:** ${ok} krallık, ${P.length.toLocaleString('tr-TR')} oyuncu${failed.length ? ` · başarısız: ${failed.join(', ')}` : ''}.`;
  const embeds = pick.length ? [{
    title: `Bu gecenin yeni adayları (${pick.length})`,
    url: BOARD_URL || undefined,
    color: 0xa3162b,
    description: pick.map((p, i) => `**${i + 1}. ${p.n.replace(/[*_`~|>]/g, '')}** · ID ${p.id} · #${p.k}${p.a ? ' · ' + p.a.replace(/[*_`~|>]/g, '') : ''}\n` +
      `Skor **${p.sc}** · ${fmt(p.p)} güç · ${fmt(p.m)} merit · ${fmt(p.kill)} kill · son ${p.gd} günde +${fmt(p.gm)} merit, +${fmt(p.gk)} kill`).join('\n\n').slice(0, 4000),
    footer: { text: 'Aktif savaşçılar: son 3 günde girmiş, merit veya kill artışında ilk %3. Durumu olan ve yok sayılanlar hariç.' },
  }] : [];
  const body = { content: head + (pick.length ? '' : '\nBu gece yeni aday çıkmadı.'), embeds, allowed_mentions: { parse: [] } };
  const res = await fetch(WEBHOOK, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) { console.log(`Discord: post failed (${res.status}) ${await res.text()}`); return; }
  if (pick.length) await sb.from('discord_posted').upsert(pick.map(p => ({ pkey: p.k + ':' + p.id, posted_at: new Date().toISOString() })));
  console.log(`Discord: posted ${pick.length} candidates.`);
}
try { await postDiscord(); } catch (e) { console.log('Discord step failed:', e.message); }

if (ok === 0) process.exit(1); // makes GitHub email you that the run failed
