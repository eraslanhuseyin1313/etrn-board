// Shared Recruit Board logic, used by:
//   local/local-scrape.mjs  (reads DragonStats on your own PC and writes a scan file)
//   index.html              (the "Tarama dosyasını yükle" button saves that file to Supabase)
//   scrape.mjs              (the old GitHub Action scraper)
// It has no imports, so it runs both in Node and in the browser.

export const FORMAT = 'etrn-scan';
export const GAIN_DAYS = 7, KEEP_DAYS = 60; // must cover the 40-day migration cooldown on the board
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Row layout (must match FIELDS in index.html): ... 7 merits, 9 enemy merits, 17 kills, 18 dead, 19 healed,
// 46 last login, 47-51 daily changes, 52 merit gain, 53 kill gain (over gain_days),
// 54 maxed decorations, 55 war pets with 3-star skills.
const I = { id: 1, p: 5, m: 7, em: 9, kill: 17, dead: 18, heal: 19, ll: 46 };
const compact = r => [r[I.id], r[I.p], r[I.m], r[I.kill], r[I.dead], r[I.heal], r[I.em]];

// Runs inside the DragonStats page. Returns null until the player table data is in memory.
export const EXTRACT = (waitedMs) => {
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
      d(p.power, o && o.power), d(s.totalMerits, os.totalMerits), d(s.UnitKill, os.UnitKill), d(s.NumberOfHeal, os.NumberOfHeal), d(s.NumberOfDeath, os.NumberOfDeath),
      null, null, s.maxedDecorations, s.warPets3StarSkills];
  });
  const P = scans[1];
  const prevRows = P ? P.map(p => { const s = p.stats || {}; return [p.player_id, p.power, s.totalMerits, s.UnitKill, s.NumberOfDeath, s.NumberOfHeal, s.enemy_pvpmoney]; }) : null;
  return { at: L[0].scanned_at, n: L.length, rows, prevAt: P ? P[0].scanned_at : null, prevRows };
};

// Opens one dashboard in a Playwright page and waits for the player data.
// opts.onFail(page) runs once before giving up, for screenshots.
export async function scrapeOne(page, id, opts = {}) {
  await page.goto(`https://dragonstats.com/dashboard/${id}#players`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    await sleep(1000);
    // The dashboard is one long page; the players table only mounts once its section is on screen.
    await page.evaluate(() => { const s = document.getElementById('players'); if (s) s.scrollIntoView({ block: 'start' }); }).catch(() => {});
    const r = await page.evaluate(EXTRACT, Date.now() - t0).catch(() => null);
    if (r && r.n) return r;
  }
  const seen = await page.evaluate(() => {
    const main = document.querySelector('main') || document.body;
    return { url: location.href, title: document.title, tables: document.querySelectorAll('table').length,
      players: !!document.getElementById('players'), text: main.innerText.replace(/\s+/g, ' ').slice(0, 600) };
  }).catch(() => ({}));
  if (opts.onFail) await opts.onFail(page).catch(() => {});
  throw new Error(`player table did not load (url: ${seen.url}, page: "${seen.title}", tables: ${seen.tables}, #players section: ${seen.players}, main text: "${seen.text}")`);
}

// Checks a scan file before anything is saved. Returns an error message, or '' when it looks right.
export function checkScanFile(d) {
  if (!d || d.format !== FORMAT) return 'Bu bir tarama dosyası değil (format alanı yok).';
  if (!Array.isArray(d.results)) return 'Dosyada results listesi yok.';
  for (const r of d.results) {
    if (!Number.isInteger(r.kingdom) || typeof r.at !== 'string' || isNaN(Date.parse(r.at)) || !Array.isArray(r.rows) || !r.rows.length)
      return `Krallık ${r && r.kingdom} kaydı bozuk.`;
    if (r.rows.some(x => !Array.isArray(x) || x.length < 52)) return `Krallık ${r.kingdom} satırları beklenen biçimde değil.`;
    if (r.prevRows != null && !Array.isArray(r.prevRows)) return `Krallık ${r.kingdom} önceki tarama satırları bozuk.`;
  }
  return '';
}

const dayOf = iso => iso.slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

// Saves history and adds the merit / kill gain since about GAIN_DAYS ago to each row.
async function withHistory(sb, kingdom, r, log) {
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
  if (error) log(`#${kingdom}: history not saved - ${error.message}`);
  return gainDays;
}

// Saves a scan file (or the Action's results) to Supabase, then posts to Discord.
// data: { started_at, results: [{ kingdom, dashboard_id, at, n, rows, prevAt, prevRows }], failed: [kingdom, ...] }
// opts: { log(msg), webhook, boardUrl }
export async function ingest(sb, data, opts = {}) {
  const log = opts.log || (() => {});
  const started = data.started_at || new Date().toISOString();
  let ok = 0; const failed = (data.failed || []).map(String); const ALL = []; let ref = 0;
  for (const r of data.results) {
    const kingdom = r.kingdom;
    try {
      let gainDays = null;
      try { gainDays = await withHistory(sb, kingdom, r, log); } catch (e) { log(`#${kingdom}: history step failed - ${e.message}`); }
      const rec = { kingdom, dashboard_id: r.dashboard_id, scanned_at: r.at, n: r.n || r.rows.length, rows: r.rows, gain_days: gainDays, fetched_at: new Date().toISOString() };
      let { error: e } = await sb.from('kingdom_scans').upsert(rec);
      if (e && /gain_days/.test(e.message)) { delete rec.gain_days; ({ error: e } = await sb.from('kingdom_scans').upsert(rec)); }
      if (e) throw new Error('save failed: ' + e.message);
      log(`#${kingdom}: ${rec.n} players (scan ${r.at}${gainDays ? `, gains over ${gainDays}d` : ''})`);
      r.rows.forEach(row => ALL.push({ row, gainDays, at: Date.parse(r.at) }));
      ref = Math.max(ref, Date.parse(r.at));
      ok++;
    } catch (err) {
      log(`#${kingdom}: ${err.message}`);
      failed.push(String(kingdom));
    }
  }
  await sb.from('scrape_runs').insert({ started_at: started, finished_at: data.finished_at || new Date().toISOString(), ok, failed: failed.join(',') });
  await sb.from('player_history').delete().lt('day', addDays(new Date().toISOString().slice(0, 10), -KEEP_DAYS));
  log(`Done: ${ok} saved, ${failed.length} failed${failed.length ? ' (' + failed.join(', ') + ')' : ''}`);
  try { await postDiscord(sb, { ok, failed, ALL, ref, log, webhook: opts.webhook, boardUrl: opts.boardUrl }); }
  catch (e) { log('Discord step failed: ' + e.message); }
  return { ok, failed };
}

// ---------- Discord: tonight's best new candidates ----------
// Same score and "active fighter" rule as the board: active in the last 3 days and in the top 3% for
// merit or kill gain. Players that already have a status, are ignored, or were posted in the last 14 days are skipped.
async function postDiscord(sb, { ok, failed, ALL, ref, log, webhook, boardUrl }) {
  let WEBHOOK = webhook || '';
  if (!WEBHOOK) { const { data } = await sb.from('app_settings').select('value').eq('key', 'discord_webhook').maybeSingle(); WEBHOOK = (data && data.value || '').trim(); }
  if (!/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//.test(WEBHOOK)) { log('Discord: no webhook link set on the site, skipped.'); return; }
  if (!ALL.length) return;
  let P = ALL.map(({ row, gainDays, at }) => ({
    k: row[0], id: row[1], n: String(row[2] ?? ''), a: String(row[3] ?? ''), p: row[5] || 0, tp: row[6] || 0, m: row[8] || 0 /* KvK merits */, em: row[9] || 0, kill: row[17] || 0,
    ll: row[I.ll], at: at || ref, gm: row[52] ?? row[48], gk: row[53] ?? row[49], gd: gainDays || 1,
  }));
  // Players keep their ID when they move kingdom: use only the newest scan's row, and match marks by ID.
  { const by = new Map(); P.forEach(p => { const c = by.get(String(p.id)); if (!c || p.at > c.at) by.set(String(p.id), p); }); P = P.filter(p => by.get(String(p.id)) === p); }
  const idOf = k => k.slice(k.indexOf(':') + 1);
  P.forEach(p => { p.ago = p.ll ? Math.max(0, (p.at - p.ll) / 864e5) : 999; /* days before that kingdom's own scan */ const peak = Math.max(p.tp, p.p); /* enemy merits vs peak power */ p.pk = peak; p.mp = peak > 0 ? p.em / peak * 100 : 0; });
  const pct = key => { const v = P.map(p => p[key] || 0).sort((a, b) => a - b), n = v.length; return x => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (v[m] < (x || 0)) lo = m + 1; else hi = m; } return lo / n; }; };
  const pgm = pct('gm'), pgk = pct('gk');
  const lg = (v, lo, hi) => !(v > lo) ? 0 : v >= hi ? 1 : Math.log(v / lo) / Math.log(hi / lo);
  P.forEach(p => {
    p.sc = Math.round(100 * (.35 * lg(p.m, 1e6, 1e8) + .3 * lg(p.em, 1e6, 1e8) + .25 * Math.min(p.mp / 50, 1) + .1 * lg(p.pk, 2e7, 3e8)));
    p.fighter = p.ago <= 3 && ((p.gm > 0 && pgm(p.gm) >= .97) || (p.gk > 0 && pgk(p.gk) >= .97));
  });
  const marks = {}, posted = new Set();
  for (let i = 0; ; i += 1000) {
    const { data } = await sb.from('player_marks').select('pkey,status,ignored').order('pkey').range(i, i + 999);
    (data || []).forEach(m => { if (m.ignored || m.status) marks[idOf(m.pkey)] = m; }); if (!data || data.length < 1000) break;
  }
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  for (let i = 0; ; i += 1000) {
    const { data } = await sb.from('discord_posted').select('pkey').gt('posted_at', since).range(i, i + 999);
    (data || []).forEach(m => posted.add(idOf(m.pkey))); if (!data || data.length < 1000) break;
  }
  const fmt = n => { if (n == null || isNaN(n)) return '–'; const a = Math.abs(n); return a >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n)); };
  const pick = P.filter(p => { const k = String(p.id), m = marks[k]; return p.fighter && p.sc >= 50 && !posted.has(k) && !(m && (m.ignored || m.status)); })
    .sort((a, b) => b.sc - a.sc).slice(0, 10);
  const head = `**Gece taraması bitti:** ${ok} krallık, ${P.length.toLocaleString('tr-TR')} oyuncu${failed.length ? ` · başarısız: ${failed.join(', ')}` : ''}.`;
  const embeds = pick.length ? [{
    title: `Bu gecenin yeni adayları (${pick.length})`,
    url: boardUrl || undefined,
    color: 0xa3162b,
    description: pick.map((p, i) => `**${i + 1}. ${p.n.replace(/[*_`~|>]/g, '')}** · ID ${p.id} · #${p.k}${p.a ? ' · ' + p.a.replace(/[*_`~|>]/g, '') : ''}\n` +
      `Skor **${p.sc}** · ${fmt(p.p)} güç · ${fmt(p.m)} KvK merit · ${fmt(p.em)} düşman merit · son ${p.gd} günde +${fmt(p.gm)} merit, +${fmt(p.gk)} kill`).join('\n\n').slice(0, 4000),
    footer: { text: 'Aktif savaşçılar: son 3 günde girmiş, merit veya kill artışında ilk %3. Durumu olan ve yok sayılanlar hariç.' },
  }] : [];
  const body = { content: head + (pick.length ? '' : '\nBu gece yeni aday çıkmadı.'), embeds, allowed_mentions: { parse: [] } };
  const res = await fetch(WEBHOOK, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) { log(`Discord: post failed (${res.status}) ${await res.text()}`); return; }
  if (pick.length) await sb.from('discord_posted').upsert(pick.map(p => ({ pkey: p.k + ':' + p.id, posted_at: new Date().toISOString() })));
  log(`Discord: posted ${pick.length} candidates.`);
}
