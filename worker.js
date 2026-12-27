// 진입점검 서버 알림 (Cloudflare Worker)
// 1분마다 시세를 확인하고 ntfy 앱으로 알림을 보냅니다. 주문 기능은 없고, 거래소 키도 쓰지 않습니다(공개 시세만 읽음).
// 필요 설정: KV 바인딩 이름 "KV", Cron Trigger "* * * * *"

const H = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...H, 'content-type': 'application/json; charset=utf-8' } });
const fmt = n => n >= 1000 ? (+n).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : (+n).toFixed(2);
const coinOf = s => s.replace('USDT', '');

async function gj(u) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 6000);
  try { const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: c.signal }); if (!r.ok) throw new Error(r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
const ema = (a, n) => { const k = 2 / (n + 1); let e = a[0]; return a.map(x => e = x * k + e * (1 - k)); };
function trendLast(K) {
  if (!K || K.length < 60) return null;
  const C = K.map(x => x.c), N = C.length, e50 = ema(C, 50)[N - 1], e200 = ema(C, 200)[N - 1], p = C[N - 1];
  let atr = 0, fu = 0, fl = 0, dir = 1;
  for (let i = 0; i < N; i++) {
    const k = K[i], tr = i ? Math.max(k.h - k.l, Math.abs(k.h - C[i - 1]), Math.abs(k.l - C[i - 1])) : k.h - k.l;
    atr = i < 10 ? (atr * i + tr) / (i + 1) : (atr * 9 + tr) / 10;
    const md = (k.h + k.l) / 2, ub = md + 3 * atr, lb = md - 3 * atr;
    if (i === 0) { fu = ub; fl = lb; } else { fu = (ub < fu || C[i - 1] > fu) ? ub : fu; fl = (lb > fl || C[i - 1] < fl) ? lb : fl; }
    if (dir === 1 && C[i] < fl) dir = -1; else if (dir === -1 && C[i] > fu) dir = 1;
  }
  const es = p > e50 && p > e200 ? 1 : p < e50 && p < e200 ? -1 : 0;
  return es === dir ? dir : 0;
}
function rsiLast(C) {
  let ag = 0, al = 0, r = 50;
  for (let i = 1; i < C.length; i++) {
    const d = C[i] - C[i - 1], g = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= 14) { ag += g / 14; al += l / 14; } else { ag = (ag * 13 + g) / 14; al = (al * 13 + l) / 14; }
    if (i >= 14) r = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return r;
}

// 추세선·지지저항: 앱(index.html)의 tlCalc, srCalc와 같은 규칙
const TF = { '5m': 3e5, '15m': 9e5, '1h': 36e5, '2h': 72e5, '4h': 144e5, '1d': 864e5, '3d': 2592e5, '1w': 6048e5, '1M': 2592e6 };
const TFN = { '5m': '5분', '15m': '15분', '1h': '1시간', '2h': '2시간', '4h': '4시간', '1d': '일봉', '3d': '3일봉', '1w': '주봉', '1M': '월봉' };
function tlCalc(K, tf) {
  const NN = K.length, out = []; if (NN <= 20) return out;
  const M = Math.min(180, NN), s0 = NN - M, w = Math.max(2, Math.round(M / 25)), ph = [], pl = [], LG = TF[tf] >= 864e5, F = LG ? Math.log : (v => v), FI = LG ? Math.exp : (v => v);
  for (let i = s0 + w; i < NN - w; i++) { let h = 1, l = 1; for (let j = i - w; j <= i + w; j++) { if (K[j].h > K[i].h) h = 0; if (K[j].l < K[i].l) l = 0; } if (h) ph.push(i); if (l) pl.push(i); }
  let tol = 0; for (let i = s0; i < NN; i++) tol += F(K[i].h) - F(K[i].l); tol = tol / M * 0.25;
  const tl = (pv, g, sg) => {
    let best = null;
    // 고점(저점) 사이는 2w봉 이상, 그렇게 해서 선이 하나도 없을 때만 w봉 이상으로 다시 찾음
    for (const gap of [2 * w, w]) { if (best) break; for (const a0 of pv) {
      let b0 = -1, s1 = 0; for (const i of pv) { if (i < a0 + gap) continue; const sl = (g(i) - g(a0)) / (i - a0); if (b0 < 0 || sg * (sl - s1) > 0) { b0 = i; s1 = sl; } }
      if (b0 < 0 || sg * s1 >= 0) continue;
      let t = 0; for (const i of pv) if (i >= a0 && Math.abs(g(i) - g(a0) - s1 * (i - a0)) <= tol) t++;
      const sc = t * 1e6 - Math.abs(g(a0) + s1 * (NN - 1 - a0) - F(K[NN - 1].c)) / (tol || 1); if (!best || sc > best.sc) best = { a: a0, bs: s1, sc };
    } }
    if (best) out.push({ sg, v: FI(g(best.a) + best.bs * (NN - 1 - best.a)) });
  };
  tl(ph, i => F(K[i].h), 1); tl(pl, i => F(K[i].l), -1); return out;
}
function srCalc(K, price) {
  const N = K.length, piv = [], w = N < 80 ? 2 : 5;
  for (let i = Math.max(w, N - 300); i < N - w; i++) { let h = 1, l = 1; for (let j = i - w; j <= i + w; j++) { if (K[j].h > K[i].h) h = 0; if (K[j].l < K[i].l) l = 0; } if (h) piv.push(K[i].h); if (l) piv.push(K[i].l); }
  piv.sort((a, b) => a - b); const cl = [];
  for (const q of piv) { const g = cl[cl.length - 1]; if (g && Math.abs(q - g.p) / g.p < 0.006) { g.sum += q; g.n++; g.p = g.sum / g.n; } else cl.push({ p: q, sum: q, n: 1 }); }
  const up = cl.filter(g => g.p > price * 1.002), dn = cl.filter(g => g.p < price * 0.998).reverse();
  return { res: up[0], sup: dn[0], res2: up[1], sup2: dn[1] };
}
// 같은 알림은 ms 동안 한 번만
const once = (st, k, ms) => { const n = Date.now(); if (st[k] && n - st[k] < ms) return false; st[k] = n; return true; };

// 시세: OKX → 바이낸스 → 코인베이스(현물) 순서로 시도
async function candles(sym, iv, lim) {
  const coin = coinOf(sym), OB = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '2h': '2H', '4h': '4H', '1d': '1Dutc', '3d': '3Dutc', '1w': '1Wutc', '1M': '1Mutc' };
  if (!OB[iv]) throw new Error('tf');
  try { const j = await gj(`https://www.okx.com/api/v5/market/candles?instId=${coin}-USDT-SWAP&bar=${OB[iv]}&limit=${Math.min(lim, 300)}`); if (j.code === '0' && j.data.length) return { src: 'okx', k: j.data.map(r => ({ t: +r[0], h: +r[2], l: +r[3], c: +r[4] })).reverse() }; } catch (_) {}
  try { const j = await gj(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=${iv}&limit=${lim}`); if (Array.isArray(j) && j.length) return { src: 'binance', k: j.map(r => ({ t: +r[0], h: +r[2], l: +r[3], c: +r[4] })) }; } catch (_) {}
  const g = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 3600, '1d': 86400 }[iv];
  if (!g) throw new Error('tf');
  const j = await gj(`https://api.exchange.coinbase.com/products/${coin}-USD/candles?granularity=${g}`);
  let k = j.map(r => ({ t: r[0] * 1000, l: +r[1], h: +r[2], c: +r[4] })).reverse();
  if (iv === '4h') { const m = []; for (const x of k) { const b = Math.floor(x.t / 144e5) * 144e5, q = m[m.length - 1]; if (q && q.t === b) { q.h = Math.max(q.h, x.h); q.l = Math.min(q.l, x.l); q.c = x.c; } else m.push({ ...x, t: b }); } k = m; }
  return { src: 'coinbase', k };
}
async function funding(sym) {
  try { const j = await gj(`https://www.okx.com/api/v5/public/funding-rate?instId=${coinOf(sym)}-USDT-SWAP`); if (j.data && j.data[0]) return +j.data[0].fundingRate; } catch (_) {}
  try { const j = await gj(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${sym}`); return +j.lastFundingRate; } catch (_) {}
  return null;
}
async function lsRatio(sym) {
  try { const j = await gj(`https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${coinOf(sym)}&period=1H`); if (j.data && j.data.length) { const r = j.data.slice().sort((a, b) => +b[0] - +a[0])[0]; return +r[1]; } } catch (_) {}
  try { const j = await gj(`https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=${sym}&period=1h&limit=1`); if (j.length) return +j[j.length - 1].longShortRatio; } catch (_) {}
  return null;
}
const EVN = [[/core pce/i, '근원 PCE 물가'], [/pce/i, 'PCE 물가'], [/core cpi/i, '근원 CPI'], [/cpi/i, '소비자물가 CPI'], [/ppi/i, '생산자물가 PPI'], [/federal funds rate|fomc statement/i, 'FOMC 금리 결정'], [/fomc press/i, '파월 기자회견'], [/non-farm/i, '고용지표 (비농업)'], [/unemployment rate/i, '실업률'], [/unemployment claims/i, '실업수당 청구'], [/gdp/i, 'GDP 성장률'], [/retail sales/i, '소매판매'], [/ism/i, 'ISM 지수'], [/jolts/i, '구인건수 JOLTS'], [/fed chair|powell/i, '연준 의장 발언']];
async function calendar(env) {
  let c = await env.KV.get('cal', 'json');
  if (c && Date.now() - c.at < 6 * 36e5) return c.ev;
  const ev = [];
  for (const u of ['https://nfs.faireconomy.media/ff_calendar_thisweek.json', 'https://nfs.faireconomy.media/ff_calendar_nextweek.json']) {
    try { const j = await gj(u); for (const e of j) { if (e.country !== 'USD' || e.impact !== 'High') continue; const m = EVN.find(r => r[0].test(e.title || '')); ev.push({ t: new Date(e.date).getTime(), n: m ? m[1] : e.title }); } } catch (_) {}
  }
  const seen = new Set(), out = ev.filter(e => { const k = e.t + e.n; if (seen.has(k)) return false; seen.add(k); return true; });
  await env.KV.put('cal', JSON.stringify({ at: Date.now(), ev: out }));
  return out;
}

async function push(cfg, title, message, priority = 4, tag) {
  await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ topic: cfg.topic, title, message, priority, tags: tag ? [tag] : undefined, click: cfg.app || undefined }) });
}

async function light(sym, ev, prev) {
  const [a, b, c, f, ls] = await Promise.all([candles(sym, '15m', 100), candles(sym, '1h', 300), candles(sym, '4h', 300), funding(sym), lsRatio(sym)]);
  const t1 = trendLast(b.k), t4 = trendLast(c.k), r15 = rsiLast(a.k.map(x => x.c));
  if (t1 == null || t4 == null) return null;
  const big = t1 === 1 && t4 === 1 ? 1 : t1 === -1 && t4 === -1 ? -1 : 0, side = big === -1 ? -1 : 1;
  const lp = ls == null ? null : Math.round(ls / (ls + 1) * 100), n = Date.now();
  const evNear = ev.find(e => e.t > n - 30 * 6e4 && e.t < n + 2 * 36e5);
  const on = prev === side, ok2 = on ? (side > 0 ? r15 < 55 : r15 > 45) : (side > 0 ? r15 <= 45 : r15 >= 55);
  const ok3 = side > 0 ? !((f != null && f > 0.0003) || (lp != null && lp >= 65)) : !((f != null && f < -0.00005) || (lp != null && 100 - lp >= 60));
  const st = big !== 0 && ok2 && ok3 && !evNear ? side : 0;
  const why = big === 0 ? `1시간 ${t1 > 0 ? '↑' : t1 < 0 ? '↓' : '→'} · 4시간 ${t4 > 0 ? '↑' : t4 < 0 ? '↓' : '→'} 엇갈림`
    : !ok2 ? `15분 RSI ${r15.toFixed(0)} · ${side > 0 ? '눌림 대기' : '반등 대기'}`
    : !ok3 ? '펀딩비·쏠림 과열' : evNear ? `${evNear.n} 앞뒤` : `1시간·4시간 ${side > 0 ? '상승' : '하락'} · 15분 RSI ${r15.toFixed(0)}`;
  return { st, why, price: a.k[a.k.length - 1].c };
}

async function run(env) {
  const cfg = await env.KV.get('cfg', 'json');
  if (!cfg || !cfg.topic) return;
  const st = (await env.KV.get('st', 'json')) || {};
  const before = JSON.stringify(st);
  const t = cfg.t || {};
  const syms = new Set([cfg.sym || 'BTCUSDT', ...(cfg.alerts || []).map(a => a.sym), ...Object.keys(cfg.pos || {}).filter(k => cfg.pos[k])]);
  const px = {};
  for (const sym of syms) { try { const m = await candles(sym, '1m', 20), k = m.k.slice(-3); px[sym] = { c: k[k.length - 1].c, a: k[0].c, h: Math.max(...k.map(x => x.h)), l: Math.min(...k.map(x => x.l)), src: m.src, m: m.k }; } catch (_) {} }
  // 알림 끝에 붙는 내 포지션 한 줄: 방향(dir)이 내 포지션에 불리하면 손절가를 함께 알려 준다
  const sd = q => q.side === 'short' ? '숏' : '롱';
  const mine = (sym, dir) => { const q = (cfg.pos || {})[sym]; if (!q) return ''; const bad = dir && (q.side === 'short' ? dir > 0 : dir < 0);
    return `\n내 ${sd(q)} 포지션${dir ? (bad ? '에 불리한 방향' : '에 유리한 방향') : ''}${q.sl ? ` · 손절가 ${fmt(q.sl)}` : ''}${q.liq ? ` · 청산가 ${fmt(q.liq)}` : ''}`; };
  // 1. 직접 정한 가격 알림
  st.fired = st.fired || [];
  for (const a of cfg.alerts || []) {
    if (st.fired.includes(a.id)) continue;
    const p = px[a.sym]; if (!p) continue;
    if (a.dir > 0 ? p.h >= a.p : p.l <= a.p) { await push(cfg, `${coinOf(a.sym)} ${fmt(a.p)} 도달 ${a.dir > 0 ? '↑' : '↓'}`, `직접 정해 둔 가격 ${fmt(a.p)}에 ${a.dir > 0 ? '올라왔습니다' : '내려왔습니다'}\n현재가 ${fmt(p.c)}${mine(a.sym)}`, 5, 'bell'); st.fired.push(a.id); }
  }
  st.fired = st.fired.slice(-50);
  // 2. 손절가·청산가
  for (const [sym, q] of Object.entries(cfg.pos || {})) {
    if (!q) continue; const p = px[sym]; if (!p) continue; const cn = coinOf(sym);
    if (t.sl && q.sl) { const k = 'sl' + sym, hit = q.side === 'long' ? p.l <= q.sl : p.h >= q.sl;
      if (hit && !st[k]) { st[k] = 1; await push(cfg, `${cn} ${sd(q)} 손절가 도달 ${fmt(q.sl)}`, `정해 둔 손절가 ${fmt(q.sl)}에 닿았습니다\n현재가 ${fmt(p.c)}\n뜻: 계획한 손실 한도입니다. 정리할지 지금 확인하세요`, 5, 'warning'); }
      else if (!hit && st[k] && Math.abs(p.c / q.sl - 1) > 0.005) delete st[k]; }
    if (t.liq && q.liq) { const k = 'lq' + sym, d = Math.abs(p.c / q.liq - 1);
      if (d < 0.02 && !st[k]) { st[k] = 1; await push(cfg, `${cn} ${sd(q)} 청산가 근접 (${(d * 100).toFixed(2)}% 남음)`, `청산가 ${fmt(q.liq)}까지 ${(d * 100).toFixed(2)}% 남았습니다\n현재가 ${fmt(p.c)}\n뜻: 더 가면 강제 청산됩니다. 증거금 추가나 포지션 축소를 점검하세요`, 5, 'rotating_light'); }
      else if (d > 0.03 && st[k]) delete st[k]; }
  }
  // 3. 지지·저항 돌파, 추세선 돌파·이탈 (앱에서 보던 시간봉 기준), 급등락
  { const sym = cfg.sym || 'BTCUSDT', tf = cfg.tf || '15m', p = px[sym], cn = coinOf(sym), tn = TFN[tf] || tf, tb = /봉$/.test(tn) ? tn : tn + '봉';
    if (p && (t.sr || t.tl) && TF[tf]) { try {
      const K = (await candles(sym, tf, 300)).k, a = p.a, b = p.c;
      if (t.sr && K.length > 30) {
        // 15분 전 가격 기준으로 선을 잡아서, 막 넘은 선이 목록에서 빠지지 않게 한다
        const ref = p.m[Math.max(0, p.m.length - 16)].c, { res, sup, res2, sup2 } = srCalc(K, ref);
        if (res && a < res.p && b >= res.p && once(st, 'r' + sym + Math.round(res.p), 18e5)) await push(cfg, `${cn} 저항 돌파 ↑ ${fmt(res.p)}`, `${tb} 기준 저항 ${fmt(res.p)} 위로 올라왔습니다\n현재가 ${fmt(b)}\n${res2 ? `다음 저항 ${fmt(res2.p)} · ` : ''}되돌림 지지 ${fmt(res.p)}\n뜻: 상승이 이어질 수 있습니다. 다시 ${fmt(res.p)} 아래로 내려오면 속임수${mine(sym, 1)}`, 4, 'chart_with_upwards_trend');
        if (sup && a > sup.p && b <= sup.p && once(st, 's' + sym + Math.round(sup.p), 18e5)) await push(cfg, `${cn} 지지 이탈 ↓ ${fmt(sup.p)}`, `${tb} 기준 지지 ${fmt(sup.p)} 아래로 내려왔습니다\n현재가 ${fmt(b)}\n${sup2 ? `다음 지지 ${fmt(sup2.p)} · ` : ''}되돌림 저항 ${fmt(sup.p)}\n뜻: 하락이 이어질 수 있습니다. 다시 ${fmt(sup.p)} 위로 올라오면 속임수${mine(sym, -1)}`, 4, 'chart_with_downwards_trend');
      }
      if (t.tl) for (const q of tlCalc(K, tf)) {
        if (q.sg > 0 && a < q.v && b >= q.v && once(st, 'td' + sym + tf, 18e5)) await push(cfg, `${cn} ${tn} 하락 추세선 돌파 ↑ ${fmt(q.v)}`, `${tb}의 고점들을 이은 하락 추세선 ${fmt(q.v)} 위로 올라왔습니다\n현재가 ${fmt(b)}\n뜻: 내리막 흐름이 약해졌다는 신호입니다. 봉이 선 위에서 마감하는지 확인하세요${mine(sym, 1)}`, 4, 'chart_with_upwards_trend');
        if (q.sg < 0 && a > q.v && b <= q.v && once(st, 'tu' + sym + tf, 18e5)) await push(cfg, `${cn} ${tn} 상승 추세선 이탈 ↓ ${fmt(q.v)}`, `${tb}의 저점들을 이은 상승 추세선 ${fmt(q.v)} 아래로 내려왔습니다\n현재가 ${fmt(b)}\n뜻: 오르막 흐름이 약해졌다는 신호입니다. 봉이 선 아래에서 마감하는지 확인하세요${mine(sym, -1)}`, 4, 'chart_with_downwards_trend');
      }
    } catch (_) {} }
    if (p && t.spk && p.m.length >= 6) { const c0 = p.m[p.m.length - 6].c, d = (p.c / c0 - 1) * 100;
      if (Math.abs(d) >= 1 && once(st, 'sp' + sym, 18e5)) await push(cfg, `${cn} 5분 ${d > 0 ? '급등 ↑' : '급락 ↓'} ${d > 0 ? '+' : ''}${d.toFixed(2)}%`, `5분 동안 ${fmt(c0)} → ${fmt(p.c)} (${d > 0 ? '+' : ''}${d.toFixed(2)}%)\n뜻: 변동성이 갑자기 커졌습니다. 손절가와 청산가를 점검하세요${mine(sym, d > 0 ? 1 : -1)}`, 5, 'zap'); }
    for (const k of Object.keys(st)) if (/^(r|s|td|tu|sp)[A-Z]/.test(k) && Date.now() - st[k] > 864e5) delete st[k]; }
  // 4. 경제 일정, 5. 신호등
  let ev = [];
  if (t.ev || t.lt) { try { ev = await calendar(env); } catch (_) {} }
  if (t.ev) { const n = Date.now();
    for (const e of ev) { const df = e.t - n, k = 'e' + e.t;
      if (df > 0 && df <= 30 * 6e4 && !st[k]) { st[k] = 1; await push(cfg, `30분 후 ${e.n} 발표`, `${new Date(e.t + 9 * 36e5).toISOString().slice(11, 16)} (한국 시간) 발표 예정\n뜻: 발표 전후로 가격이 크게 흔들릴 수 있습니다. 배율을 낮추거나 진입을 미루세요`, 4, 'calendar'); } }
    for (const k of Object.keys(st)) if (k[0] === 'e' && +k.slice(1) < n - 864e5) delete st[k]; }
  if (t.lt) { const sym = cfg.sym || 'BTCUSDT';
    try { const k = 'lt' + sym, r = await light(sym, ev, st[k]); if (r) { const now = Date.now(), N = st['ln' + sym] || null;
      st[k] = r.st;
      if (!N) st['ln' + sym] = { c: r.st, ct: now, s: r.st, t: 0 };
      else {
        if (r.st !== N.c) { N.c = r.st; N.ct = now; }
        // 5분 이상 유지 + 30분에 한 번만
        if (N.c !== N.s && now - N.ct >= 5 * 6e4 && now - N.t >= 30 * 6e4) {
          const pv = N.s; N.s = N.c; N.t = now;
          if (N.c) await push(cfg, `${coinOf(sym)} 신호등 ${N.c > 0 ? '🟢 롱 자리' : '🔴 숏 자리'}`, `${r.why} · 5분 유지 확인됨 · 현재가 ${fmt(r.price)}`, 5, N.c > 0 ? 'green_circle' : 'red_circle');
          else if (pv) await push(cfg, `${coinOf(sym)} 신호등 꺼짐 (${pv > 0 ? '롱' : '숏'} → 쉬기)`, `${r.why} · 들고 있다면 익절·손절을 점검하세요`, 4, 'white_circle');
        }
        st['ln' + sym] = N;
      } } } catch (_) {} }
  // 무료 한도(하루 쓰기 1000회) 안에서: 바뀐 게 있거나 30분마다 한 번만 저장
  const cur = cfg.sym || 'BTCUSDT';
  if (JSON.stringify(st) !== before || !st.run || Date.now() - st.run > 30 * 6e4) {
    st.run = Date.now(); if (px[cur]) { st.px = px[cur].c; st.src = px[cur].src; }
    await env.KV.put('st', JSON.stringify(st));
  }
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: H });
    if (!env.KV) return J({ ok: false, err: 'KV 연결 안 됨: 설정 → 바인딩에서 KV 이름으로 추가하세요' }, 500);
    const u = new URL(req.url);
    const stored = await env.KV.get('cfg', 'json');
    if (u.pathname === '/config' && req.method === 'POST') {
      const b = await req.json().catch(() => null);
      if (!b || !b.key || !b.cfg) return J({ ok: false, err: 'bad' }, 400);
      if (stored && stored.key && stored.key !== b.key) return J({ ok: false, err: '다른 휴대폰이 이미 연결되어 있습니다' }, 403);
      const pos = { ...(stored && stored.pos || {}), ...(b.cfg.pos || {}) };
      await env.KV.put('cfg', JSON.stringify({ ...b.cfg, pos, key: b.key }));
      return J({ ok: true });
    }
    if (u.pathname === '/config') {
      if (!stored || stored.key !== u.searchParams.get('key')) return J({ ok: false, err: 'key' }, 403);
      const st = (await env.KV.get('st', 'json')) || {};
      return J({ ok: true, fired: st.fired || [], run: st.run || null, px: st.px || null, src: st.src || null, cron: !!st.run });
    }
    if (u.pathname === '/test' && req.method === 'POST') {
      const b = await req.json().catch(() => null);
      if (!stored || !b || stored.key !== b.key) return J({ ok: false, err: 'key' }, 403);
      await push(stored, '진입점검 서버 알림 테스트', '이 알림이 보이면 앱을 꺼도 알림을 받을 수 있습니다', 4, 'white_check_mark');
      return J({ ok: true });
    }
    return J({ ok: true, name: '진입점검 서버 알림', configured: !!stored });
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(run(env)); },
};
