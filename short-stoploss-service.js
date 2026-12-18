'use strict';
// 키움 대주 StopLoss (2026-11-19, 정책 docs/KIWOOM_SHORT_STOPLOSS.md)
//  - 대주(대주매도 보유분)가 감시가 이상으로 오르면 대주상환(kt10006, crd_deal_tp "77", 공식 명세에 없는 값)을 자동으로 낸다.
//  - 감시 단위: 잔고의 한 행(종목 + 대출일). 시세는 키움 ka10001을 감시 종목마다 1초 간격으로 조회한다
//    (VI 모니터가 같은 앱키로 키움 웹소켓을 쓰므로 두 번째 웹소켓을 열지 않는다).
//  - 주문은 SHORT_STOPLOSS=on인 서버에서만 낸다(enabled()). 꺼져 있으면 잔고 · 감시 조건만 다룬다.
//  - 발동은 한 번만: 주문 전에 "발동"을 파일에 먼저 쓰고, 재시작 뒤에는 같은 건을 다시 발동하지 않는다.
//  - 현물(side 'spot', 2026-11-29 사용자 결정, 주문창 현물 탭): 같은 엔진으로 방향만 반대. 현금 · 융자 보유분이 손절가 이하로 내리거나
//    목표가 이상으로 오르면 매도한다(현금 kt10001 · 융자 kt10007 신용구분 33 · 대출일). 주문은 SPOT_STOPLOSS=on인 서버에서만.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ACTIVE = new Set(['발동', '주문접수', '정정중', '미체결']);
const ENDED = new Set(['체결완료', '부분체결', '실패', '만료', '잔고없음', '확인 필요']);
const kstParts = t => { const d = new Date(t + 9 * 3600000); return { day: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), weekday: d.getUTCDay(), time: d.toISOString().slice(11, 19) }; };
const num = v => Number(String(v ?? '').replace(/[^0-9.-]/g, '')) || 0;
const abs = v => Math.abs(num(v));
const code6 = v => String(v || '').replace(/^A/, '').replace(/_(NX|AL)$/, '').trim();
const ymd = s => String(s || '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');

// KRX 호가단위(2023-01 개편). ETF는 2,000원 미만 1원 · 이상 5원(2026-12-08 추가, 069500 · 252670 호가로 확인). ETN은 다루지 않는다.
function tick(p, etf) { if (etf) return p < 2000 ? 1 : 5; return p < 2000 ? 1 : p < 5000 ? 5 : p < 20000 ? 10 : p < 50000 ? 50 : p < 200000 ? 100 : p < 500000 ? 500 : 1000; }
function addTicks(price, n, etf) { let p = price; for (let i = 0; i < n; i++) p += tick(p, etf); return p; }
function floorTick(p, etf) { const t = tick(p, etf); return Math.floor(p / t) * t; }
// 호가단위로 올림(가격대 경계를 넘으면 위 가격대의 단위로 다시 올림)
function ceilTick(p, etf) { const t = tick(p, etf), c = Math.ceil(p / t) * t; return tick(c, etf) === t ? c : Math.ceil(p / tick(c, etf)) * tick(c, etf); }
// 청산 조건(2026-11-28 사용자 결정, docs/KIWOOM_SHORT_STOPLOSS.md): 손절(현재가 ≥ 감시가) · 익절 목표가(현재가 ≤ 목표가) · 익절 트레일링(N분봉 종가 ≥ M이평).
// 켠 것 중 먼저 맞는 쪽으로 같은 주문 방식(체결가 +틱 지정가 · 추격 정정)으로 상환한다. 각자 자기 조건만 본다(손절을 끄면 오르는 쪽은 아무도 안 봄).
// 예전 건(2026-11-28 이전)은 stopOn이 없어 손절 · 원만 켠 건으로 본다.
const stopActive = w => w.stopOn !== false && w.trigger > 0;
const targetActive = w => !!(w.profitOn && w.targetOn && w.target > 0);
const trailActive = w => !!(w.profitOn && w.trailOn && w.trailMin > 0 && w.trailMa > 0);
const TRAIL_MINUTES = [1, 3, 5, 10, 15, 30, 60];
const won = n => Number(n || 0).toLocaleString('ko-KR');
// 판정 문구: 손절만 켠 건은 예전과 같은 "KRX 7,290 < 7,300"
function condText(w, hi, lo = hi, spot = false) {
    const parts = [];
    // 현물: 손절은 가장 낮은 체결 ≤ 손절가, 목표가는 가장 높은 체결 ≥ 목표가
    if (stopActive(w)) parts.push(spot ? `${lo <= w.trigger ? '≤' : '>'} ${won(w.trigger)}` : `${hi >= w.trigger ? '≥' : '<'} ${won(w.trigger)}`);
    if (targetActive(w)) parts.push(spot ? `목표 ${hi >= w.target ? '≥' : '<'} ${won(w.target)}` : `목표 ${lo <= w.target ? '≤' : '>'} ${won(w.target)}`);
    return parts.join(' · ');
}
// 진입의 이평 기준(2026-12-13 사용자 결정): 값 칸 없이 이평값 자체와 비교한다.
// ma5 · ma10 · ma20: 종목수급 분봉의 일봉 기준 이평과 같은 식 — (앞선 N-1거래일 종가 합 + 오늘 시가) ÷ N (public/day-ma.js, docs/MINUTE_DAILY_MA.md).
// m15x88: 통합(_AL) 15분봉의 끝난 봉 88개 종가 평균(화면 이름 '15분봉 2이평').
const ENTRY_MA = { ma5: { n: 5, label: '실시간 5이평' }, ma10: { n: 10, label: '실시간 10이평' }, ma20: { n: 20, label: '실시간 20이평' }, m15x88: { bars: 88, label: '15분봉 2이평' } };
// 키움 ka10080 분봉 행 → [{ t(봉 시작 ms), close, open }] 오래된 것부터. cntr_tm은 봉 시작 시각(docs/CONCENTRATION_CHART.md)
function minuteBars(rows) {
    return (Array.isArray(rows) ? rows : []).map(r => {
        const c = String(r.cntr_tm || '');
        return { t: /^\d{14}$/.test(c) ? Date.parse(`${c.slice(0, 4)}-${c.slice(4, 6)}-${c.slice(6, 8)}T${c.slice(8, 10)}:${c.slice(10, 12)}:${c.slice(12, 14)}+09:00`) : NaN, close: Math.abs(Number(String(r.cur_prc || '').replace(/[^0-9.-]/g, '')) || 0), open: Math.abs(Number(String(r.open_pric || '').replace(/[^0-9.-]/g, '')) || 0) };
    }).filter(b => Number.isFinite(b.t) && b.close > 0).sort((a, b) => a.t - b.t);
}
// 추격 한도 가격: 발동가 × (1 + %)를 호가단위로 내림, 상한가 이하.
function chaseCap(firePrice, pct, upper, etf) { const cap = floorTick(firePrice * (1 + pct / 100), etf); return upper ? Math.min(upper, cap) : cap; }
// 정정 차례별 가격(1회: 매도1호가 + N틱, 2회: + 2N틱, 3회: 한도). 항상 한도 이하.
function repriceFor(attempt, ask, ticks, cap, etf) {
    if (attempt >= 3 || !ask) return cap;
    return Math.min(cap, addTicks(ask, attempt === 1 ? ticks : ticks * 2, etf));
}
// 현물 매도(2026-11-29): 위 셋의 거울. N틱 아래 · 추격 하한(발동가 × (1 − %)를 호가단위로 올림, 하한가 이상) · 정정가(매수1호가 − N틱, 하한 이상)
function subTicks(price, n, etf) { let p = price; for (let i = 0; i < n && p > 1; i++) p -= tick(p - 1, etf); return Math.max(1, p); }
function chaseFloor(firePrice, pct, lower, etf) { const cap = ceilTick(firePrice * (1 - pct / 100), etf); return lower ? Math.max(lower, cap) : cap; }
function repriceDown(attempt, bid, ticks, cap, etf) {
    if (attempt >= 3 || !bid) return cap;
    return Math.max(cap, subTicks(bid, attempt === 1 ? ticks : ticks * 2, etf));
}
// KRX 시가 단일가 랜덤엔드(09:00:00~09:00:30): 09:00 정각 SOR 매도가 09:00:21 · 09:00:27에야 체결되는 동안
// 정정 3회가 한도까지 내려간 일이 있어(2026-12-02 실계좌) 이 30초에는 정정하지 않는다. NXT 메인마켓도 09:00:30에 연다.
function openingRandomEnd(t) { const s = Math.floor((t / 1000 + 9 * 3600) % 86400); return s >= 9 * 3600 && s < 9 * 3600 + 30; }
const AUCTION_SKIP_TEXT = seg => `${seg.label} · 예상체결가 호가는 의미가 없어 판정 · 주문하지 않음`;
// 시간대별 주문 거래소(평일, 특수일 시간표는 아직 반영하지 않음).
function segmentAt(t, openDate) {
    const { day, minutes: m, weekday } = kstParts(t);
    if (weekday === 0 || weekday === 6) return null;
    if (openDate && openDate(day) === false) return null;
    if (m >= 480 && m < 530) return { id: 'NXT_PRE', ex: 'NXT', label: 'NXT 프리마켓' };
    if (m >= 530 && m < 540) return { id: 'HOLD', ex: null, label: '보류(08:50~09:00)' };
    // dual: KRX · NXT 체결을 모두 판정하고 NXT 거래 종목은 SOR로 낸다. auction: 단일가(체결 없음) → 예상체결가로 판정, 1초 조회, 정정 미룸
    if (m >= 540 && m < 920) return { id: 'KRX', ex: 'KRX', dual: true, label: 'KRX 정규장' };
    if (m >= 920 && m < 930) return { id: 'KRX_CLOSE', ex: 'KRX', auction: true, label: 'KRX 종가 단일가' };
    // 2026-09-14 개편 뒤 장 마감 이후(2026-11-24 실계좌 접수 시험, outputs/kiwoom-short-cover-20261124):
    // 15:30~15:40 NXT 애프터 단일가 — NXT 대주상환 접수됨(15:40 체결), 사용자 결정으로 미리 접수
    // 15:40~16:00 KRX는 "장종료되었습니다" 거부 → NXT만
    // 16:00~20:00 KRX · NXT 애프터마켓 — KRX · SOR 모두 접수됨 → NXT 거래 종목은 SOR, 비대상은 KRX
    if (m >= 930 && m < 940) return { id: 'NXT_SINGLE', ex: 'NXT', auction: true, label: 'NXT 애프터 단일가(15:40 체결)' };
    if (m >= 940 && m < 960) return { id: 'NXT_AFTER', ex: 'NXT', label: 'NXT 애프터마켓' };
    if (m >= 960 && m < 1200) return { id: 'AFTER', ex: 'KRX', dual: true, label: 'KRX · NXT 애프터마켓' };
    return null;
}
// 유효기간 자동 조정: 만기일 이후 → 만기일, 오늘 이전 → 오늘, 휴장일 → 직전 거래일.
function adjustUntil(value, { today, maturity, openDate, label = '대주 만기일' }) {
    const notes = [];
    let s = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : today;
    if (maturity && s > maturity) { s = maturity; notes.push(`${label}(${maturity}) 이후라 만기일로 맞췄습니다`); }
    if (s < today) { s = today; notes.push('오늘 이전이라 오늘로 맞췄습니다'); }
    const isOpen = d => { const w = new Date(d + 'T00:00:00Z').getUTCDay(); return w !== 0 && w !== 6 && (!openDate || openDate(d) !== false); };
    if (!isOpen(s)) {
        const original = s; let d = new Date(s + 'T00:00:00Z'), guard = 0;
        do { d.setUTCDate(d.getUTCDate() - 1); } while (!isOpen(d.toISOString().slice(0, 10)) && ++guard < 30);
        s = d.toISOString().slice(0, 10); notes.push(`휴장일(${original})이라 직전 거래일 ${s}로 맞췄습니다`);
    }
    return { value: s, note: notes.join(' · ') };
}
function addMonth(day) { const d = new Date(day + 'T00:00:00Z'); const m = d.getUTCMonth(); d.setUTCMonth(m + 1); if (d.getUTCMonth() !== (m + 1) % 12) d.setUTCDate(0); return d.toISOString().slice(0, 10); }

// realtime: VI 모니터의 공용 키움 웹소켓(vi-monitor-service sharedRealtime). 있으면 0B(체결)로 바로 판정하고 조회는 5초 간격 보조로 줄인다.
function createShortStopLoss({ directory, http, getToken, rejectToken = () => {}, enabled = () => false, openDate = () => null, now = Date.now, log = () => {}, wait = ms => new Promise(r => setTimeout(r, ms)), tickMs = 1000, balanceMs = 30000, realtime = null, testCodes = () => [], realtimeLogMs = 30000, rtGroups = { quote: '3', account: '4' }, side = 'short', entryEnabled = () => false, nxtOpenEnabled = () => false, isEtf = async () => false, dayMa = null }) {
    fs.mkdirSync(directory, { recursive: true });
    const spot = side === 'spot', NAME = spot ? '현물 StopLoss' : '대주 StopLoss', ACT = spot ? '매도' : '대주상환';
    // 발동 판정: 대주는 손절 ≥ · 목표가 ≤, 현물은 손절 ≤ · 목표가 ≥
    const stopHit = (w, p) => spot ? p <= w.trigger : p >= w.trigger, targetHit = (w, p) => spot ? p >= w.target : p <= w.target;
    const file = path.join(directory, 'state.json');
    let state = { watches: [], entries: [], halted: false, haltedReason: '', haltedAt: 0 };
    try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(saved.watches)) state = { ...state, ...saved }; } catch {}
    if (!Array.isArray(state.entries)) state.entries = [];
    let account = null, lots = [], lotsAt = 0, lotsError = '', viewedAt = 0, timer = null, ticking = false, uncl = 0, unclD1 = 0, unclD2 = 0;
    const nxtCache = new Map(), running = new Set();
    // ---- 공용 실시간(0B 체결 · 00 주문체결 · 04 잔고) ----
    let rtItems = null, rtAccount = false, rtCounts = {}, rtOrders = [], rtLogAt = 0, lastPollAt = 0;
    function syncRealtime() {
        if (!realtime) return;
        const items = [];
        for (const w of state.watches) if (w.status === '감시중' && w.enabled) { items.push(w.code); if (w.nxt) items.push(w.code + '_NX'); }
        for (const c of testCodes()) if (/^[0-9A-Z]{6}$/.test(c)) items.push(c, c + '_NX');
        const key = [...new Set(items)].sort().join(',');
        if (key !== rtItems) { rtItems = key; try { realtime.set(rtGroups.quote, key ? key.split(',') : [], ['0B']); } catch (e) { log(NAME + ' 실시간 등록 오류: ' + e.message); } }
        if (!rtAccount && rtGroups.account && enabled()) { rtAccount = true; try { realtime.set(rtGroups.account, [''], ['00', '04']); } catch (e) { log(NAME + ' 실시간 등록 오류: ' + e.message); } }
    }
    function onReal(d) {
        const type = String(d.type || ''), item = String(d.item || ''), v = d.values || {};
        // 공용 웹소켓은 VI 모니터 앱키(첫 계좌)의 연결이라 00 · 04는 그 계좌 것만 온다. 다른 계좌(rtGroups.account 없음)는 무시하고 조회로 확인한다.
        if ((type === '00' || type === '04') && !rtGroups.account) return;
        (rtCounts[type] = rtCounts[type] || {})[item || '-'] = (rtCounts[type][item || '-'] || 0) + 1;
        if (type === '00') {
            rtOrders.push({ at: now(), 주문번호: v['9203'], 종목: v['9001'], 상태: v['913'], 구분: v['905'], 신용: v['922'], 대출일: v['923'], 수량: v['900'], 가격: v['901'], 미체결: v['902'], 체결가: v['910'], 체결량: v['911'], 거래소: v['2135'] }); if (rtOrders.length > 200) rtOrders.shift();
            noteOrderEvent(v);
            return;
        }
        if (type !== '0B') return;
        const price = abs(v['10']); if (!price) return;
        const ex = /_NX$/.test(item) ? 'NXT' : 'KRX', code = code6(item), seg = segmentAt(now(), openDate);
        // KRX 정규장(09:00~15:20) · 애프터마켓(16:00~20:00)에는 KRX와 NXT 체결을 모두 본다. 그 밖에는 주문 거래소의 체결만. 단일가에는 0B로 판정하지 않는다.
        if (!seg || seg.auction || !enabled() || state.halted) return;
        if (seg.ex !== ex && !(seg.dual && ex === 'NXT')) return;
        for (const w of state.watches) {
            if (w.code !== code || w.status !== '감시중' || !w.enabled || running.has(w.id) || (ex === 'NXT' && !w.nxt) || etfOff(w, seg)) continue;
            if (!stopActive(w) && !targetActive(w)) continue; // 트레일링만 켠 건은 봉이 끝날 때 판정
            w.lastCheck = { at: now(), ex, price, live: true, text: `${ex} ${price.toLocaleString('ko-KR')} ${condText(w, price, price, spot)} · 실시간` };
            const reason = stopActive(w) && stopHit(w, price) ? '손절' : targetActive(w) && targetHit(w, price) ? '목표가' : '';
            if (reason) void fire(w, price, seg, ex, '실시간', false, reason);
        }
    }
    // 00 이벤트(내 주문 접수 · 체결 · 정정 · 취소)를 주문번호별로 모아 둔다. 체결량은 '체결' 이벤트의 단위체결량(915, 없으면 911)을 더한다.
    const ordEvents = new Map(), wakers = new Map();
    function noteOrderEvent(v) {
        const ordNo = String(v['9203'] || '').trim(); if (!ordNo) return;
        const e = ordEvents.get(ordNo) || { io: '', crd: '', qty: 0, unfilled: 0, filled: 0, prices: [], status: '', at: 0 };
        e.io = String(v['905'] || e.io).trim(); e.crd = String(v['922'] || e.crd).trim(); e.qty = abs(v['900']) || e.qty; e.unfilled = abs(v['902']); e.status = String(v['913'] || '').trim(); e.at = now();
        if (e.status === '체결') { const q = abs(v['915']) || abs(v['911']); const p = abs(v['914']) || abs(v['910']); if (q) { e.filled += q; if (p) e.prices.push(p); } }
        ordEvents.set(ordNo, e);
        if (ordEvents.size > 500) ordEvents.delete(ordEvents.keys().next().value);
        for (const w of [...state.watches, ...state.entries]) if ((w.orders || []).some(o => (o.ordNos || []).includes(ordNo))) { const wake = wakers.get(w.id); if (wake) { wakers.delete(w.id); wake(); } }
    }
    // 정해진 시간을 기다리되, 그 감시 건의 00 이벤트가 오면 바로 깬다.
    function waitFor(w, ms) { return Promise.race([wait(ms), new Promise(resolve => wakers.set(w.id, resolve))]).finally(() => wakers.delete(w.id)); }
    if (realtime) realtime.onReal(onReal);
    // 30초 점검 기록(realtime-날짜.jsonl): 2026-11-20 사용자 결정 — 끝나지 않은 감시 건이 있을 때만 남기고, 파일은 당일 것만 둔다(지난 날짜는 지움).
    let rtLogDay = '';
    function pruneRealtimeLogs(day) {
        try { for (const name of fs.readdirSync(directory)) if (/^realtime-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && name !== 'realtime-' + day + '.jsonl') fs.rmSync(path.join(directory, name), { force: true }); } catch {}
    }
    function realtimeLog() {
        if (!realtime || now() - rtLogAt < realtimeLogMs) return;
        const day = kstParts(now()).day;
        if (day !== rtLogDay) { rtLogDay = day; pruneRealtimeLogs(day); }
        if (!state.watches.some(w => !ENDED.has(w.status))) { rtCounts = {}; rtOrders.splice(0); return; }
        rtLogAt = now();
        const line = { at: new Date(now()).toISOString(), connected: !!realtime.connected(), viState: realtime.state?.(), status: realtime.status?.(), items: rtItems ? rtItems.split(',') : [], counts: rtCounts, orders00: rtOrders.splice(0),
            // 감시 건별 상태 · 마지막 판정(파일에는 사건 때만 저장되므로 여기서 1분마다 남겨 감시가 실제로 도는지 확인한다)
            watches: state.watches.filter(w => !ENDED.has(w.status)).map(w => ({ id: w.id, name: w.name, status: w.status, enabled: w.enabled, trigger: stopActive(w) ? w.trigger : 0, target: targetActive(w) ? w.target : 0, trail: trailActive(w) ? `${w.trailMin}분 ${w.trailMa}이평` : '', lastCheck: w.lastCheck ? { at: new Date(w.lastCheck.at).toISOString(), text: w.lastCheck.text, live: !!w.lastCheck.live } : null })) };
        rtCounts = {};
        try { fs.appendFileSync(path.join(directory, 'realtime-' + kstParts(now()).day + '.jsonl'), JSON.stringify(line) + '\n'); } catch {}
    }
    const save = () => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(state, null, 1)); fs.renameSync(tmp, file); };
    const event = (w, kind, text, data) => { w.log = w.log || []; w.log.push({ at: now(), kind, text, ...(data ? { data } : {}) }); if (w.log.length > 300) w.log.splice(0, w.log.length - 300); };

    // 재시작: 주문이 걸려 있던 건은 추적만 이어 가고, 주문 전 "발동"에서 멈춘 건은 다시 발동하지 않는다.
    for (const w of state.watches) {
        if (w.status === '발동' && !(w.orders || []).some(o => o.ordNos?.length)) { w.status = '확인 필요'; w.enabled = false; event(w, '재시작', '주문 전에 서버가 멈췄습니다. 영웅문에서 주문 여부를 확인하세요.'); }
    }
    // 예전 건(2026-11-28 이전): 손절 · 원만 켠 건
    for (const w of state.watches) if (w.stopOn === undefined) Object.assign(w, { stopOn: w.trigger > 0, stopMode: 'price', profitOn: false, targetOn: false, trailOn: false });
    save();

    // 키움 REST: 조회는 한도 오류 때 다시 시도, 주문(order=true)은 절대 다시 보내지 않는다.
    const lastByApi = new Map(); let lastAny = 0;
    const slow = new Set(['kt00018', 'kt00009', 'kt00005']);
    async function call(endpoint, api, body, { order = false } = {}) {
        for (let attempt = 0; attempt < (order ? 1 : 4); attempt++) {
            const gap = Math.max(lastAny + 220, (lastByApi.get(api) || 0) + (slow.has(api) ? 1100 : 220)) - now();
            if (gap > 0) await wait(gap);
            lastAny = now(); lastByApi.set(api, lastAny);
            let data;
            try {
                const r = await http.post('https://api.kiwoom.com/api/dostk/' + endpoint, body, { headers: { 'Content-Type': 'application/json;charset=UTF-8', authorization: 'Bearer ' + await getToken(), 'api-id': api }, timeout: 10000, validateStatus: () => true });
                data = r.data || {};
                if (r.status === 401 || /token|토큰/i.test(String(data.return_msg || ''))) { rejectToken(); if (!order) continue; }
            } catch (error) { data = { networkError: String(error.message || error) }; if (order) return data; await wait(500); continue; }
            if (!order && /허용된 요청|초과|1700/.test(String(data.return_msg || ''))) { await wait(1000 * (attempt + 1)); continue; }
            return data;
        }
        return { error: '키움 응답 없음' };
    }

    async function loadAccount() {
        if (account) return account;
        const r = await call('acnt', 'ka00001', {});
        // 계좌 표시: 앞 8자리 + 상품코드 2자리(3699-5772-11). 같은 계좌번호의 다른 상품(…-28)을 구분한다(2026-11-21)
        if (r.acctNo) { const a = String(r.acctNo).trim(); account = a.slice(0, 4) + '-' + a.slice(4, 8) + (a.length > 8 ? '-' + a.slice(8) : ''); }
        return account;
    }
    // ETF 여부(2026-12-08): 호가 단위가 다르고, KRX 애프터마켓 대상이 아니라 16:00 이후에는 판정 · 주문하지 않는다.
    const etfCache = new Map();
    async function etfOf(code) { if (!etfCache.has(code)) etfCache.set(code, !!await isEtf(code)); return etfCache.get(code); }
    const requireEtf = code => etfOf(code).catch(() => { throw Object.assign(Error('종목 구분(ETF 여부)을 확인하지 못했습니다. 잠시 뒤 다시 시도하세요'), { status: 503 }); });
    const etfOff = (x, seg) => !!(x.etf && seg && !['KRX', 'KRX_CLOSE', 'HOLD'].includes(seg.id));
    const ETF_OFF_TEXT = 'ETF · KRX 정규장에만 판정';
    async function nxtEligible(code) {
        const day = kstParts(now()).day, hit = nxtCache.get(code);
        if (hit && hit.day === day) return hit.value;
        const r = await call('stkinfo', 'ka10001', { stk_cd: code + '_NX' });
        const value = !!abs(r.base_pric) || !!abs(r.cur_prc);
        nxtCache.set(code, { day, value });
        return value;
    }
    // 그날 상한가 · 하한가(2026-11-23): 대주창 감시가 화살표가 이 범위를 넘지 않게 잔고 행에 붙인다. 하루 동안 바뀌지 않아 종목당 하루 한 번만 조회한다(ka10001 KRX).
    const limitCache = new Map();
    async function priceLimits(code) {
        const day = kstParts(now()).day, hit = limitCache.get(code);
        if (hit && hit.day === day) return hit.value;
        try {
            const r = await call('stkinfo', 'ka10001', { stk_cd: code });
            const value = { upper: abs(r.upl_pric), lower: abs(r.lst_pric) };
            if (value.upper) limitCache.set(code, { day, value });
            return value;
        } catch { return { upper: 0, lower: 0 }; }
    }
    // 잔고 행 종류: 대주는 신용구분명 "대주" · 대출일 행. 현물(2026-11-29)은 현금(신용구분 00) 종목별 한 줄과 융자(신용구분명에 "융자") 대출일별 한 줄.
    // 현물에서 대주 행은 뺀다. 미수는 잔고 종류가 아니라(종목 행에 미수 항목 없음, 2026-11-29 확인) 현금 행에 들어 있다.
    const kindOf = r => {
        const nm = String(r.crd_tp_nm || ''), loan = /^\d{8}$/.test(String(r.crd_loan_dt || '')) && r.crd_loan_dt !== '00000000';
        if (!spot) return /대주/.test(nm) && loan ? 'short' : '';
        if (/대주/.test(nm)) return '';
        if (/융자/.test(nm)) return loan ? 'loan' : '';
        return String(r.crd_tp || '') === '00' || !nm.trim() ? 'cash' : '';
    };
    const keyOf = (r, kind) => code6(r.stk_cd) + ':' + (kind === 'cash' ? 'cash' : r.crd_loan_dt);
    // 잔고: kt00018 개별(대출일별) + ka10085 만기일 · 신용이자. 현물은 계좌 현금미수금(kt00005)도 읽는다.
    async function loadLots() {
        const [b, p] = [await call('acnt', 'kt00018', { qry_tp: '2', dmst_stex_tp: 'KRX' }), await call('acnt', 'ka10085', { stex_tp: '0' })];
        if (!Array.isArray(b.acnt_evlt_remn_indv_tot)) { lotsError = b.return_msg || b.error || '잔고 조회 실패'; return lots; }
        const maturity = new Map(), interest = new Map();
        for (const r of p.acnt_prft_rt || []) if (/^\d{8}$/.test(r.loan_dt) && r.loan_dt !== '00000000') { maturity.set(code6(r.stk_cd) + ':' + r.loan_dt, r.expr_dt); interest.set(code6(r.stk_cd) + ':' + r.loan_dt, abs(r.crd_int)); }
        const next = [];
        for (const r of b.acnt_evlt_remn_indv_tot) {
            const kind = kindOf(r); if (!kind) continue;
            const code = code6(r.stk_cd), key = keyOf(r, kind), loan = kind !== 'cash';
            const row = { key, code, kind, name: String(r.stk_nm || '').replace(/^\//, ''), loanDt: loan ? ymd(r.crd_loan_dt) : '', loanRaw: loan ? r.crd_loan_dt : '',
                maturity: loan ? ymd(maturity.get(code + ':' + r.crd_loan_dt) || '') : '', qty: abs(r.rmnd_qty), able: Math.min(abs(r.rmnd_qty), abs(r.trde_able_qty)), sellPrice: abs(r.pur_pric), price: abs(r.cur_prc), pl: num(r.evltv_prft), rate: num(r.prft_rt), purAmt: abs(r.pur_amt) };
            // 가능수량은 보유(rmnd_qty)를 넘지 않게 한다(2026-12-04 OCI홀딩스 대주: 보유 28주인데 trde_able_qty 40주로 미체결 대주매도까지 들어 있어
            // 100%-1주 = 39주 상환이 "대주상환가능수량을 초과" 거부). 체결 안 된 미체결 수량은 감시 · 주문 수량에 넣지 않는다(사용자 결정, 현물도 같음).
            // 같은 종목 현금 행이 둘 이상 오면 한 줄로 합친다(매입단가는 매입금액 가중)
            const same = next.find(l => l.key === key);
            if (same) { same.qty += row.qty; same.able += row.able; same.pl += row.pl; same.purAmt += row.purAmt; if (same.qty) same.sellPrice = Math.round(same.purAmt / same.qty) || same.sellPrice; }
            else next.push(row);
        }
        for (const lot of next) { lot.nxt = await nxtEligible(lot.code); lot.etf = await etfOf(lot.code).catch(() => undefined); Object.assign(lot, await priceLimits(lot.code)); lot.priceEx = 'KRX'; }
        // 이 기능 전에 등록한 감시 건에도 ETF 여부를 채운다(호가 단위)
        let filled = false;
        for (const w of state.watches) if (w.etf === undefined) { const l = next.find(x => x.code === w.code); if (l && l.etf !== undefined) { w.etf = l.etf; filled = true; } }
        if (filled) save();
        // 현재가 · 평가손익 · 수익률은 영웅문 0345(실시간잔고 통합)처럼 마지막 체결 시장 기준(2026-11-26 사용자 요청: 삼성E&A 대주창 1.50% · 0345 1.48%).
        // kt00018은 시장구분이 KRX · NXT뿐이고(통합 없음, 2026-11-26 확인) 평가손익에 수수료 · 세금이 이미 빠져 있다(28 계좌 삼성SDI: 500 - 840 - 840 - 1,684 = -2,864).
        // KRX 정규장(09:00~15:30) 밖은 NXT 체결이 마지막이라 NXT 대상 종목은 NXT 기준 행으로 바꾼다(밤 21시 삼성SDI KRX 421,000 · NXT 421,500).
        const seg = segmentAt(now(), openDate), regular = seg && (seg.id === 'KRX' || seg.id === 'KRX_CLOSE');
        if (!regular && next.some(l => l.nxt)) {
            const n = await call('acnt', 'kt00018', { qry_tp: '2', dmst_stex_tp: 'NXT' }), byKey = new Map();
            for (const r of Array.isArray(n.acnt_evlt_remn_indv_tot) ? n.acnt_evlt_remn_indv_tot : []) { const kind = kindOf(r); if (kind) byKey.set(keyOf(r, kind), r); }
            for (const lot of next) { const r = lot.nxt && byKey.get(lot.key); if (r && abs(r.cur_prc)) Object.assign(lot, { price: abs(r.cur_prc), pl: num(r.evltv_prft), rate: num(r.prft_rt), priceEx: 'NXT' }); }
        }
        // 신용이자(대주 이용료)도 뺀다(2026-11-26 사용자 확인: 0345 삼성E&A 1.48% = (149,498 - 신용이자 2,049) / 신용금액 9,976,000).
        // kt00018 평가손익은 수수료 · 세금만 뺀 값이고, 이자는 ka10085 crd_int에 따로 있다. 수익률은 0345처럼 매입(신용)금액 대비로 다시 계산한다.
        for (const lot of next) { lot.interest = interest.get(lot.key) || 0; lot.pl -= lot.interest; if (lot.purAmt) lot.rate = Math.round(lot.pl / lot.purAmt * 10000) / 100; }
        // 현물: 계좌 현금미수금(2026-11-29 사용자 요청: 계좌 단위 "현금미수금 있음"). 키움은 종목별 미수를 주지 않는다
        if (spot) { const u = await call('acnt', 'kt00005', { dmst_stex_tp: 'KRX' }); if (u && u.return_code === 0) { uncl = abs(u.ch_uncla); unclD1 = Math.max(0, -num(u.entr_d1)); unclD2 = Math.max(0, -num(u.entr_d2)); } } // 당일 = 현금미수금, D+1 · D+2 = 예수금이 마이너스인 만큼(2026-12-18 사용자 요청)
        lots = next; lotsAt = now(); lotsError = '';
        dropGone();
        return lots;
    }

    // 잔고에서 사라진 감시 건 정리(2026-11-29 사용자 지적: 장중 영웅문에서 삼성E&A 대주를 모두 갚았는데 꺼 둔 감시 건이 목록에 남음).
    // 주문 전 건(감시중 · 중지 · 만료)의 대출일 묶음이 잔고 조회에 성공한 두 번 이상, 1분 넘게 계속 없으면 목록에서 지운다.
    // 한 번의 빈 응답으로 감시를 잃지 않게 1분을 둔다. 다른 묶음도 함께 상환(allLots) 건은 같은 종목 묶음이 하나라도 있으면 둔다.
    // 주문이 나간 건 · 끝난 건(체결완료 등)은 결과를 보도록 그대로 둔다. 지운 건의 처리 기록은 서버 로그에 남긴다.
    function dropGone() {
        const keys = new Set(lots.filter(l => l.qty > 0).map(l => l.key)), codes = new Set(lots.filter(l => l.qty > 0).map(l => l.code));
        let dirty = false;
        for (const w of [...state.watches]) {
            if (!['감시중', '중지', '만료'].includes(w.status) || running.has(w.id)) continue;
            if (keys.has(w.lotKey) || w.allLots && codes.has(w.code)) { if (w.missingAt) { delete w.missingAt; dirty = true; } continue; }
            if (!w.missingAt) { w.missingAt = now(); dirty = true; continue; }
            if (now() - w.missingAt < 60000) continue;
            state.watches = state.watches.filter(x => x !== w); dirty = true;
            log(`${NAME} 감시 건 정리: ${w.name}(${w.code}, ${w.loanDt ? '대출일 ' + w.loanDt : '현금'}) ${spot ? '현물' : '대주'} 잔고에서 사라져 목록에서 지움 · 마지막 기록 ${JSON.stringify((w.log || []).slice(-10))}`);
        }
        if (dirty) save();
    }

    const today = () => kstParts(now()).day;
    function publicWatch(w) { const { log: _log, ...rest } = w; return rest; }
    function snapshot() {
        viewedAt = now();
        const seg = segmentAt(now(), openDate);
        return { side, uncl, unclD1, unclD2, enabled: !!enabled(), realtime: realtime ? { connected: !!realtime.connected(), state: realtime.state?.() || '' } : null, account, segment: seg, halted: state.halted, haltedReason: state.haltedReason, haltedAt: state.haltedAt,
            lots, lotsAt, lotsError, watches: [...state.watches.map(publicWatch), ...state.entries.map(publicEntry)], entryEnabled: !!entryEnabled(), now: now() };
    }

    // 할당(2026-11-24): 같은 대출일 묶음에 감시 건을 여러 개 둘 수 있다. 주문 전(감시중 · 중지) 건의 수량은 그 묶음에 할당된 것으로 보고
    // 새 건은 남은 가능수량 안에서만 정한다. %는 등록할 때 남은 수량 기준 주 수(w.shares)로 정하고, 그때 보유수량(w.baseQty)을 남긴다.
    // 주문이 나간 건은 그 수량이 가능수량에서 이미 빠지므로 할당으로 세지 않는다.
    const ALLOC = new Set(['감시중', '중지']);
    // 수량 %: qtyValue −1은 "100%-1주"(2026-11-27 사용자 요청, 가능수량에서 1주를 남김). 그 밖에는 10~100%를 내림, 최소 1주
    const pctShares = (base, v) => v === -1 ? Math.max(0, base - 1) : base >= 1 ? Math.max(1, Math.floor(base * v / 100)) : 0;
    const pctLabel = v => v === -1 ? '100%-1주' : v + '%';
    // 등록(수정) 뒤 보유가 늘면(체결된 수량만, lot.qty) % 건은 늘어난 만큼도 같은 %로 더한다(100%-1주는 늘어난 수량 전부, 2026-12-04 사용자 결정).
    // 주 수로 정한 건은 그대로. 주문 때는 그때 가능수량(보유 이하)을 넘지 않는다.
    const grownShares = (w, lot) => {
        if (w.qtyMode !== 'pct' || !(w.baseQty > 0) || !lot || lot.key !== w.lotKey) return 0;
        const d = lot.qty - w.baseQty;
        return d > 0 ? (w.qtyValue === -1 ? d : Math.floor(d * w.qtyValue / 100)) : 0;
    };
    function watchShares(w, lot) {
        if (w.shares > 0) return w.shares + grownShares(w, lot);
        return w.qtyMode === 'pct' ? pctShares(lot.able, w.qtyValue) : Math.min(w.qtyValue, lot.able);
    }
    function remainingFor(lot, exceptId) {
        const used = state.watches.filter(w => w.lotKey === lot.key && w.id !== exceptId && ALLOC.has(w.status)).reduce((a, w) => a + watchShares(w, lot), 0);
        return Math.max(0, lot.able - used);
    }
    // 청산 조건 읽기. prev는 고치는 건(등록 시 현재가 · 매입단가를 그대로 쓴다)
    function exitConditions(input, lot, prev = {}) {
        const bad = m => { throw Object.assign(Error(m), { status: 400 }); };
        const legacy = input.stopOn === undefined && input.profitOn === undefined;
        const avgPrice = abs(lot?.sellPrice) || abs(prev.avgPrice), regPrice = abs(prev.regPrice) || abs(lot?.price), etf = !!(lot?.etf ?? prev.etf);
        const basisOf = b => b === 'reg' ? regPrice : avgPrice;
        const pct = v => Math.round(Math.abs(num(String(v ?? '').normalize('NFKC'))) * 10) / 10;
        const stopOn = legacy ? true : !!input.stopOn, stopMode = input.stopMode === 'pct' ? 'pct' : 'price', stopBasis = input.stopBasis === 'reg' ? 'reg' : 'avg';
        let trigger = Math.round(num(input.trigger)); const stopPct = pct(input.stopPct);
        if (stopOn && stopMode === 'pct') {
            if (!(stopPct >= 0.1 && stopPct <= 50)) bad('손절 %는 0.1~50%입니다');
            if (!basisOf(stopBasis)) bad('손절 % 기준가(매입단가 · 등록 시 현재가)를 알 수 없습니다');
            trigger = spot ? floorTick(basisOf(stopBasis) * (1 - stopPct / 100), etf) : ceilTick(basisOf(stopBasis) * (1 + stopPct / 100), etf);
        }
        if (stopOn && !(trigger > 0)) bad('감시가를 입력하세요');
        const profitOn = !legacy && !!input.profitOn, targetOn = !!input.targetOn, trailOn = !!input.trailOn;
        const targetMode = input.targetMode === 'price' ? 'price' : 'pct', targetBasis = input.targetBasis === 'reg' ? 'reg' : 'avg';
        let target = Math.round(num(input.target)); const targetPct = pct(input.targetPct);
        if (profitOn && targetOn && targetMode === 'pct') {
            if (!(targetPct >= 0.1 && targetPct <= 50)) bad('목표가 %는 0.1~50%입니다');
            if (!basisOf(targetBasis)) bad('목표가 % 기준가(매입단가 · 등록 시 현재가)를 알 수 없습니다');
            target = spot ? ceilTick(basisOf(targetBasis) * (1 + targetPct / 100), etf) : floorTick(basisOf(targetBasis) * (1 - targetPct / 100), etf);
        }
        if (profitOn && targetOn && !(target > 0)) bad('목표가를 입력하세요');
        const trailMin = Math.round(num(input.trailMin)) || 15, trailMa = Math.round(num(input.trailMa)) || 10;
        if (profitOn && trailOn && !TRAIL_MINUTES.includes(trailMin)) bad('트레일링 분봉은 ' + TRAIL_MINUTES.join(' · ') + '분입니다');
        if (profitOn && trailOn && !(trailMa >= 2 && trailMa <= 120)) bad('트레일링 이평은 2~120입니다');
        const out = { stopOn, stopMode, stopPct, stopBasis, trigger: Math.max(0, trigger || 0), profitOn, targetOn, targetMode, targetPct, targetBasis, target: Math.max(0, target || 0), trailOn, trailMin, trailMa, avgPrice, regPrice };
        if (!stopActive(out) && !targetActive(out) && !trailActive(out)) bad('손절 · 익절(목표가 · 트레일링) 중 하나 이상 켜세요');
        return out;
    }
    function validate(input, lot, remaining = null, prev = {}) {
        const exit = exitConditions(input, lot, prev);
        const ticks = Math.round(num(input.ticks)), chasePct = Math.round(num(input.chasePct));
        const qtyMode = input.qtyMode === 'shares' ? 'shares' : 'pct', qtyValue = Math.round(num(input.qtyValue));
        if (!(ticks >= 1 && ticks <= 10)) throw Object.assign(Error('틱은 1~10입니다'), { status: 400 });
        if (!(chasePct >= 1 && chasePct <= 10)) throw Object.assign(Error('추격 한도는 1~10%입니다'), { status: 400 });
        if (qtyMode === 'pct' && !(qtyValue === -1 || qtyValue >= 10 && qtyValue <= 100 && qtyValue % 10 === 0)) throw Object.assign(Error('수량 %는 10~100%(10% 단위)나 100%-1주입니다'), { status: 400 });
        if (qtyMode === 'shares' && !(qtyValue >= 1)) throw Object.assign(Error('주 수를 입력하세요'), { status: 400 });
        // 남은 가능수량까지만(2026-11-24). 잔고에서 행이 사라진 감시 건을 고칠 때(remaining null)는 검사하지 않는다
        let alloc = {};
        if (remaining != null) {
            if (remaining < 1) throw Object.assign(Error('남은 가능수량이 없습니다(다른 감시 건에 모두 할당)'), { status: 400 });
            if (qtyMode === 'shares' && qtyValue > remaining) throw Object.assign(Error(`남은 가능수량(${remaining}주)보다 많이 설정할 수 없습니다`), { status: 400 });
            if (qtyMode === 'pct' && qtyValue === -1 && remaining < 2) throw Object.assign(Error('100%-1주는 남은 가능수량이 2주 이상일 때만 쓸 수 있습니다'), { status: 400 });
            alloc = { shares: qtyMode === 'shares' ? qtyValue : pctShares(remaining, qtyValue), baseQty: lot.qty };
        } else if (qtyMode === 'shares') alloc = { shares: qtyValue };
        const until = adjustUntil(String(input.until || addMonth(today())), { today: today(), maturity: lot.maturity, openDate, label: spot ? '융자 만기일' : '대주 만기일' });
        return { ...exit, ticks, upperLimit: !!input.upperLimit, fix: input.fix !== false, chasePct, qtyMode, qtyValue,
            allLots: !!input.allLots, cancelPending: input.cancelPending !== false, until: until.value, untilNote: until.note, ...alloc };
    }
    async function createWatch(input) {
        if (!lotsAt) await loadLots();
        const lot = lots.find(l => l.key === input.lotKey);
        if (!lot) throw Object.assign(Error(`${spot ? '현물' : '대주'} 잔고에서 그 행을 찾지 못했습니다`), { status: 404 });
        const etf = lot.etf ?? await requireEtf(lot.code);
        const w = { id: crypto.randomBytes(6).toString('hex'), lotKey: lot.key, code: lot.code, name: lot.name, kind: lot.kind, loanDt: lot.loanDt, loanRaw: lot.loanRaw, maturity: lot.maturity, nxt: lot.nxt, etf,
            ...validate(input, { ...lot, etf }, remainingFor(lot)), enabled: input.enabled !== false, status: '감시중', createdAt: now(), trailFrom: now(), trailLast: 0, lastCheck: null, note: '', orders: [], log: [] };
        if (!w.enabled) w.status = '중지';
        event(w, '등록', `${exitLabel(w)} · ${spot ? '-' : '+'}${w.ticks}틱${w.upperLimit ? (spot ? ' · 하한가' : ' · 상한가') : ''} · 정정 ${w.fix ? '켜짐(한도 ' + w.chasePct + '%)' : '꺼짐'} · ${w.qtyMode === 'pct' ? pctLabel(w.qtyValue) : w.qtyValue + '주'} · ~${w.until}`);
        state.watches.push(w); save();
        return publicWatch(w);
    }
    // 기록용 조건 문구: "손절 ≥ 7,300 · 목표 ≤ 6,700(매입단가 -5%) · 트레일링 15분 10이평"
    function exitLabel(w) {
        const basis = b => b === 'reg' ? '등록 시 현재가' : '매입단가';
        const [so, ss, to, ts] = spot ? ['≤', '-', '≥', '+'] : ['≥', '+', '≤', '-'];
        return [stopActive(w) && `손절 ${so} ${won(w.trigger)}${w.stopMode === 'pct' ? `(${basis(w.stopBasis)} ${ss}${w.stopPct}%)` : ''}`,
            targetActive(w) && `목표 ${to} ${won(w.target)}${w.targetMode === 'pct' ? `(${basis(w.targetBasis)} ${ts}${w.targetPct}%)` : ''}`,
            trailActive(w) && `트레일링 ${w.trailMin}분 ${w.trailMa}이평`].filter(Boolean).join(' · ');
    }
    function find(id) { const w = state.watches.find(x => x.id === id); if (!w) throw Object.assign(Error('감시 건을 찾지 못했습니다'), { status: 404 }); return w; }
    function updateWatch(id, input) {
        const w = find(id);
        if (ACTIVE.has(w.status) || running.has(w.id)) throw Object.assign(Error('주문 처리 중에는 고칠 수 없습니다'), { status: 409 });
        if (['체결완료', '부분체결', '잔고없음'].includes(w.status)) throw Object.assign(Error('끝난 건은 고칠 수 없습니다'), { status: 409 });
        const lot = lots.find(l => l.key === w.lotKey);
        Object.assign(w, validate(input, lot ? { ...lot, maturity: w.maturity } : { maturity: w.maturity }, lot ? remainingFor(lot, w.id) : null, w), { trailFrom: now(), trailLast: 0, trail: null });
        if (w.status === '만료' || w.status === '실패' || w.status === '확인 필요') { w.status = w.enabled ? '감시중' : '중지'; }
        event(w, '수정', `${exitLabel(w)} · ${spot ? '-' : '+'}${w.ticks}틱 · ~${w.until}`);
        save(); return publicWatch(w);
    }
    function setWatchEnabled(id, on) {
        const w = find(id);
        if (ACTIVE.has(w.status) || ENDED.has(w.status) && w.status !== '만료') throw Object.assign(Error('이 건은 감시를 켜고 끌 수 없습니다'), { status: 409 });
        if (w.status === '만료') throw Object.assign(Error('만료된 건은 유효기간을 연장한 뒤 켜세요'), { status: 409 });
        w.enabled = !!on; w.status = on ? '감시중' : '중지'; if (on) { w.trailFrom = now(); w.trailLast = 0; } event(w, on ? '감시' : '중지', on ? '감시를 켰습니다' : '감시를 껐습니다'); save();
        return publicWatch(w);
    }
    function setAllWatches(on) { for (const e of state.entries) if (['진입 대기', '중지'].includes(e.status)) { if (on && e.status === '중지' && e.until < today()) continue; e.enabled = !!on; e.status = on ? '진입 대기' : '중지'; } for (const w of state.watches) if (['감시중', '중지'].includes(w.status)) { if (on && w.status === '중지') { w.trailFrom = now(); w.trailLast = 0; } w.enabled = !!on; w.status = on ? '감시중' : '중지'; } save(); return snapshot(); }
    function removeWatch(id) { const w = find(id); if (ACTIVE.has(w.status) || running.has(w.id)) throw Object.assign(Error('주문 처리 중에는 지울 수 없습니다'), { status: 409 }); state.watches = state.watches.filter(x => x !== w); save(); }
    function historyOf(id) { const w = find(id); return { watch: publicWatch(w), log: w.log || [] }; }
    const isEntry = id => state.entries.some(e => e.id === id);
    const create = input => input?.entry ? createEntry(input) : createWatch(input);
    const update = (id, input) => isEntry(id) ? updateEntry(id, input) : updateWatch(id, input);
    const setEnabled = (id, on) => isEntry(id) ? setEntryEnabled(id, on) : setWatchEnabled(id, on);
    const setAll = on => setAllWatches(on);
    function remove(id) { if (isEntry(id)) { const e = findEntry(id); if (e.status === '진입 중' || running.has(e.id)) throw Object.assign(Error('주문 처리 중에는 지울 수 없습니다'), { status: 409 }); state.entries = state.entries.filter(x => x !== e); save(); return; } removeWatch(id); }
    function history(id) { if (isEntry(id)) { const e = findEntry(id); return { watch: publicEntry(e), log: e.log || [] }; } return historyOf(id); }
    function resume() { state.halted = false; state.haltedReason = ''; save(); return snapshot(); }
    function halt(reason) { state.halted = true; state.haltedReason = reason; state.haltedAt = now(); for (const w of state.watches) if (w.status === '감시중') { w.status = '중지'; w.enabled = false; } for (const e of state.entries) if (e.status === '진입 대기') { e.status = '중지'; e.enabled = false; } save(); log(NAME + ' 전체 중지: ' + reason); }

    // ---- 시세 · 주문 ----
    // 단일가 예상체결가(2026-12-02 측정 · 사용자 결정): ka10001 exp_cntr_pric는 15:20~15:31 내내 빈 값이라
    // ka10007(시세표성정보) exp_cntr_pric를 읽는다. KRX는 15:20 전까지 아침 시가 예상가가 남아 있다가 15:20:01쯤 바뀌므로
    // KRX 종가 단일가는 15:20:05부터만 쓴다. NXT는 단일가가 아니면 "-0"(→ 0, 없음). 이 두 시간대(KRX_CLOSE · NXT_SINGLE)에만 쓴다.
    async function expectedPrice(code, ex) {
        if (ex === 'KRX' && kstParts(now()).minutes === 920 && Math.floor((now() / 1000 + 9 * 3600) % 60) < 5) return { ok: true, exp: 0, early: true };
        const r = await call('mrkcond', 'ka10007', { stk_cd: ex === 'NXT' ? code + '_NX' : code });
        return { ok: r.return_code === 0, exp: abs(r.exp_cntr_pric) };
    }
    async function quote(code, ex) {
        const r = await call('stkinfo', 'ka10001', { stk_cd: ex === 'NXT' ? code + '_NX' : code });
        return { name: String(r.stk_nm || '').trim(), cur: abs(r.cur_prc), exp: abs(r.exp_cntr_pric), volume: abs(r.trde_qty), open: abs(r.open_pric), upper: abs(r.upl_pric), lower: abs(r.lst_pric), base: abs(r.base_pric), blank: String(r.open_pric ?? '').trim() === '', ok: r.return_code === 0 };
    }
    // 전일종가(2026-12-18 사용자 결정): KRX도 애프터마켓이 20:00까지라서 키움 기준가(base_pric = 15:30 정규장 종가) 대신
    // 전 거래일 마지막 가격(통합 _AL 1분봉의 마지막 봉, 19:59)을 쓴다. 매일 20:01 이후 진입 대기 종목의 마지막 가격을 미리 읽어 두고(prevCloseNightly),
    // 그때 못 읽은 종목만 판정 · 등록 때 읽는다. 못 읽으면 키움 기준가로 대신하지 않고 0을 돌려주며 prevNote(code)에 이유를 남긴다(화면 알림).
    // 기준가와 30%를 넘게 다르면(액면분할 · 권리락 같은 수정 기준가 날) 분봉이 수정 전 값일 수 있어 이것도 읽지 못한 것으로 보고 알린다.
    const prevCloseCache = new Map(), compactDay = d => d.replaceAll('-', ''), dayBefore = d => new Date(Date.parse(d + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    const prevNote = code => prevCloseCache.get(code)?.reason || '';
    async function readPrevClose(code, b) { // b: 이 날짜(포함)까지의 마지막 분봉
        const r = await call('chart', 'ka10080', { stk_cd: code + '_AL', tic_scope: '1', upd_stkpc_tp: '0', base_dt: compactDay(b) });
        const row = (Array.isArray(r.stk_min_pole_chart_qry) ? r.stk_min_pole_chart_qry : []).find(x => String(x.cntr_tm || '').slice(0, 8) <= compactDay(b) && abs(x.cur_prc) > 0);
        prevCloseCache.set(code, row ? { b, price: abs(row.cur_prc), at: now() } : { b, price: 0, at: now(), reason: `전일 마지막 분봉을 읽지 못했습니다(${r.return_msg || r.error || r.networkError || '분봉 없음'})` });
    }
    async function prevCloseOf(code, q, retry = false) { // retry: 사용자가 누른 등록 · 시세 읽기는 실패 뒤 1분을 기다리지 않고 바로 다시 읽는다
        // 장중에는 어제까지의 마지막 가격(이미 정해진 값), 장이 끝난 20:01 뒤에는 오늘까지의 마지막 가격(다음 거래일 판정용)을 읽는다. 아직 형성되지 않은 오늘 종가는 쓰지 않는다.
        const { day: today, minutes } = kstParts(now()), want = minutes >= 1201 ? today : dayBefore(today);
        let c = prevCloseCache.get(code);
        if (!(c && c.b === want && (c.price || !retry && now() - c.at < 60000))) { try { await readPrevClose(code, want); } catch (e) { prevCloseCache.set(code, { b: want, price: 0, at: now(), reason: '전일 마지막 분봉을 읽지 못했습니다(' + String(e.message || e) + ')' }); } c = prevCloseCache.get(code); }
        if (!c.price) return 0;
        const base = q?.base || 0;
        if (base && Math.abs(c.price / base - 1) > 0.3) { c.reason = `전일 마지막 가격 ${won(c.price)}원이 키움 기준가 ${won(base)}원과 30% 넘게 달라 쓰지 않습니다(액면분할 · 권리락 가능, 확인 필요)`; return 0; }
        c.reason = '';
        return c.price;
    }
    // 매일 20:01 이후 진입 대기 종목의 오늘 마지막 가격을 읽어 둔다(내일 판정 때 바로 쓴다). 못 읽으면 화면 알림(기록 · 판정 칸)을 남기고 5분 뒤 다시 읽는다.
    async function prevCloseNightly(t, day, minutes) {
        if (minutes < 1201 || !entryEnabled()) return;
        for (const e of state.entries) {
            if (e.status !== '진입 대기' || !e.enabled) continue;
            const c = prevCloseCache.get(e.code);
            if (c && c.b === day && (c.price || t - c.at < 300000)) { if (!c.price) e.lastCheck = { at: t, text: c.reason }; continue; }
            try { await readPrevClose(e.code, day); } catch (err) { prevCloseCache.set(e.code, { b: day, price: 0, at: now(), reason: '전일 마지막 분봉을 읽지 못했습니다(' + String(err.message || err) + ')' }); }
            const r = prevCloseCache.get(e.code);
            if (!r.price) { e.lastCheck = { at: t, text: r.reason }; if (e.prevWarn !== day) { e.prevWarn = day; event(e, '알림', r.reason + ' · 내일 판정 때 다시 읽습니다'); save(); } }
        }
    }
    // 판정에 쓸 전일종가: 전일종가 대비 조건만 필요하다(가격 · 이평 조건은 쓰지 않으므로 -1로 통과시킴).
    const prevFor = async (e, q) => e.cmp === 'prev' ? await prevCloseOf(e.code, q) : -1;
    // 판정 때 전일종가를 못 읽었을 때의 알림: 판정 칸에 이유를 보이고, 기록에는 하루 한 번만 남긴다.
    function prevMissing(e, t, day) { const why = prevNote(e.code) || '전일 마지막 가격을 읽지 못했습니다'; e.lastCheck = { at: t, text: '전일종가 없음 · ' + why }; if (e.prevWarn !== day + 'j') { e.prevWarn = day + 'j'; event(e, '알림', why + ' · 읽을 때까지 판정하지 않습니다'); save(); } }
    // 정정 기준 호가: 대주상환(매수)은 매도1호가, 현물 매도는 매수1호가
    async function bestAsk(code, ex) { const r = await call('mrkcond', 'ka10004', { stk_cd: ex === 'NXT' ? code + '_NX' : code }); return abs(spot ? r.buy_fpr_bid : r.sel_fpr_bid); }
    // 정규장 주문 거래소(2026-11-20 사용자 결정): NXT 거래 종목은 SOR(키움이 KRX · NXT 중 유리한 곳으로 보냄), NXT 비대상은 KRX.
    // SOR 대주상환은 11/20 실계좌로 접수 · 취소 · 체결을 확인했다(outputs/kiwoom-short-cover-20261120). 단일가 · NXT 시간대는 그대로.
    // 16:00~20:00 애프터마켓도 같은 규칙(2026-11-24 SOR 접수 확인, 실제로 간 거래소는 체결 전이라 미확인)
    const orderExFor = (seg, w) => seg.dual && w.nxt ? 'SOR' : seg.ex;
    // 두 조회가 모두 성공해야 미체결 · 체결 수량을 믿는다. 한쪽만 성공해도 믿으면 살아 있는 주문이 미체결 0으로 읽혀
    // '없어졌다'고 끝내거나 마감 뒤 다시 주문할 수 있었다(2026-12-08 실계좌 진입 주문 0043763).
    const answered = (r, key) => Array.isArray(r?.[key]) && !(r.return_code != null && Number(r.return_code) !== 0);
    // 성공 응답이 빈 목록이어도 연속 두 번 확인한 뒤에 없어진 것으로 본다.
    const confirmedGone = (o, s) => { o.zeroSeen = s.open === 0 ? (o.zeroSeen || 0) + 1 : 0; return o.zeroSeen >= 2; };
    async function orderState(code, ex, ordNos, buy = false) {
        // 미체결 조회 거래소: KRX 1 · NXT 2 · 전체 0(SOR 주문은 전체로 봐야 보인다, 11/20 시험)
        const oso = await call('acnt', 'ka10075', { all_stk_tp: '1', trde_tp: buy ? '2' : spot ? '1' : '2', stk_cd: code, stex_tp: ex === 'NXT' ? '2' : ex === 'SOR' ? '0' : '1' });
        const prst = await call('acnt', 'kt00009', { ord_dt: '', stk_bond_tp: '0', mrkt_tp: '0', sell_tp: buy ? '2' : spot ? '1' : '2', qry_tp: '0', stk_cd: code, fr_ord_no: '', dmst_stex_tp: '%' });
        const set = new Set(ordNos), open = (oso.oso || []).filter(r => set.has(r.ord_no));
        const rows = (prst.acnt_ord_cntr_prst_array || []).filter(r => set.has(r.ord_no));
        return { open: open.reduce((s, r) => s + abs(r.oso_qty), 0), filled: rows.reduce((s, r) => s + abs(r.cntr_qty), 0),
            io: [...open.map(r => r.io_tp_nm), ...rows.map(r => (r.io_tp_nm || '') + '/' + (r.crd_deal_tp || ''))], prices: rows.map(r => abs(r.cntr_uv)).filter(Boolean), ok: answered(oso, 'oso') && answered(prst, 'acnt_ord_cntr_prst_array') };
    }
    // 취소 · 정정: 신용 주문(대주상환 · 융자 매도)은 kt10009 · kt10008, 현금 매도는 kt10003 · kt10002
    async function cancelOrder(code, ex, ordNo, credit = !spot) { return call(credit ? 'crdordr' : 'ordr', credit ? 'kt10009' : 'kt10003', { dmst_stex_tp: ex, orig_ord_no: ordNo, stk_cd: code, cncl_qty: '0' }, { order: true }); }
    const creditOf = o => !spot || o?.kind === 'loan';
    // 접수 확인 문구: 대주는 "+상환대주"(신용 77), 현물은 매도(대주 매도가 아닌 것)
    const ioOk = (io, crd) => spot ? /매도/.test(io) && !/대주/.test(io) : /상환대주/.test(io) && crd === '77';
    const stateOk = x => spot ? /매도/.test(x) && !/대주/.test(x) : /상환대주|대주매수상환/.test(x);
    // 대주상환 확인 장치: 접수 후 3초 안에 미체결 "+상환대주" 또는 체결현황 "대주매수상환"이 보여야 한다.
    // 매수(진입) 접수 확인: "매수"이고 대주상환 · 신용 · 융자가 아닌 것(2026-12-05)
    // 현금 매수는 신용 · 융자가 아니어야 하고, 신용 매수(2026-12-05 사용자 요청)는 신용 · 융자여야 한다. 둘 다 대주상환 · 대주는 아니어야 한다
    const buyOk = x => /매수/.test(x) && !/상환|대주|신용|융자/.test(x), creditBuyOk = x => /매수/.test(x) && !/상환|대주/.test(x) && /신용|융자/.test(x);
    async function verify(code, ex, ordNo, w, buy = false) {
        const okState = buy ? (buy === 'credit' ? creditBuyOk : buyOk) : stateOk, okIo = buy ? ((io, crd) => okState(io + '/' + (crd || ''))) : ioOk;
        for (let i = 0; i < 3; i++) {
            const seen = ordEvents.get(ordNo);
            if (seen && seen.io) return okIo(seen.io, seen.crd) ? { ok: true, via: '실시간', state: { io: [seen.io] } } : { ok: false, via: '실시간', state: { io: [seen.io + '/' + seen.crd] } };
            await (w ? waitFor(w, 1000) : wait(1000));
            const again = ordEvents.get(ordNo);
            if (again && again.io) return okIo(again.io, again.crd) ? { ok: true, via: '실시간', state: { io: [again.io] } } : { ok: false, via: '실시간', state: { io: [again.io + '/' + again.crd] } };
            const s = await orderState(code, ex, [ordNo], buy);
            if (s.io.some(okState)) return { ok: true, state: s };
            if (s.io.length) return { ok: false, state: s };
        }
        return { ok: false, state: null };
    }
    async function cancelPendingCovers(w, ex) {
        const oso = await call('acnt', 'ka10075', { all_stk_tp: '1', trde_tp: spot ? '1' : '2', stk_cd: w.code, stex_tp: '0' });
        const mine = new Set((w.orders || []).flatMap(o => o.ordNos || []));
        const failed = c => c.error || (c.return_code != null && Number(c.return_code) !== 0);
        for (const r of oso.oso || []) {
            if (!(spot ? stateOk(r.io_tp_nm || '') : /상환대주/.test(r.io_tp_nm || '')) || mine.has(r.ord_no) || !(abs(r.oso_qty) > 0)) continue;
            const exOf = /SOR/i.test(r.stex_tp_txt || '') ? 'SOR' : r.stex_tp_txt === 'NXT' || r.stex_tp === '2' ? 'NXT' : 'KRX';
            // 현물: 미체결 행으로는 현금 · 신용 매도를 가르기 어려워 문구로 먼저 고르고, 실패하면 다른 쪽 취소로 한 번 더
            const credit = !spot || /신용|융자/.test(r.io_tp_nm || '');
            let c = await cancelOrder(w.code, exOf, r.ord_no, credit).catch(e => ({ error: String(e.message || e) }));
            if (spot && failed(c)) c = await cancelOrder(w.code, exOf, r.ord_no, !credit).catch(e => ({ error: String(e.message || e) }));
            // SOR로 낸 주문은 미체결 조회에 어느 거래소로 나오는지 확인하지 못했다: 실패하면 SOR로 한 번 더 취소한다
            if (failed(c) && exOf !== 'SOR') c = await cancelOrder(w.code, 'SOR', r.ord_no, credit).catch(e => ({ error: String(e.message || e) }));
            event(w, '미체결 취소', `기존 ${ACT} 주문 ${r.ord_no}(${exOf}, ${abs(r.oso_qty)}주) 취소: ${c.return_msg || c.error || ''}`);
        }
        await wait(1500);
    }

    // 주문: 대주상환 kt10006(신용구분 77 · 대출일). 현물(2026-11-29)은 현금 매도 kt10001, 융자 매도 kt10007(신용구분 33 · 대출일)
    async function sendCover(w, o, price) {
        const base = { dmst_stex_tp: o.ex, stk_cd: w.code, ord_qty: String(o.qty), ord_uv: String(price), trde_tp: '0', cond_uv: '' };
        const [endpoint, api, body] = !spot ? ['crdordr', 'kt10006', { ...base, crd_deal_tp: '77', crd_loan_dt: o.loanRaw }]
            : o.kind === 'loan' ? ['crdordr', 'kt10007', { ...base, crd_deal_tp: '33', crd_loan_dt: o.loanRaw }] : ['ordr', 'kt10001', base];
        const r = await call(endpoint, api, body, { order: true });
        event(w, '주문', `${o.ex} ${spot && o.kind === 'loan' ? '융자 매도' : ACT} ${o.qty}주 · ${price.toLocaleString('ko-KR')} 지정가 (${o.loanRaw ? '대출일 ' + ymd(o.loanRaw) : '현금'}) → ${r.ord_no ? '주문번호 ' + r.ord_no : '거부'} ${r.return_msg || r.error || ''}`.trim());
        if (!r.ord_no) return null;
        o.ordNos.push(r.ord_no); o.price = price; save();
        const v = await verify(w.code, o.ex, r.ord_no, w);
        if (!v.ok) {
            const c = await cancelOrder(w.code, o.ex, r.ord_no, creditOf(o));
            event(w, '확인 장치', `${ACT} 접수를 확인하지 못했습니다(${v.state ? v.state.io.join(', ') : '응답 없음'}). 즉시 취소: ${c.return_msg || c.error || ''}`);
            o.state = '실패'; halt(`${w.name} 주문이 ${ACT}${spot ? '로' : '으로'} 확인되지 않았습니다. 영웅문에서 주문을 확인하세요.`);
            return null;
        }
        event(w, '확인 장치', `${spot ? '"매도"' : '"+상환대주"'} 접수 확인${v.via ? ' · ' + v.via : ' · 조회'}`);
        return r.ord_no;
    }

    async function fire(w, firePrice, seg, srcEx = seg.ex, via = '조회', expected = !!seg.auction, reason = '손절', why = '') {
        running.add(w.id);
        try {
            const orderEx = orderExFor(seg, w);
            w.status = '발동'; w.firedAt = now(); w.firePrice = firePrice; w.fireEx = orderEx; w.enabled = false;
            w.fireSrc = srcEx; w.fireVia = via; w.fireReason = reason;
            const seen = `${srcEx} ${expected ? '예상체결가' : '체결가'} ${firePrice.toLocaleString('ko-KR')}`;
            event(w, '발동', reason === '목표가' ? `익절 목표가: ${seen} ${spot ? '≥' : '≤'} 목표가 ${won(w.target)} · ${via} 판정 · 주문 거래소 ${orderEx}`
                : reason === '트레일링' ? `익절 트레일링: ${why} · 주문 거래소 ${orderEx}`
                : `${seen} ${spot ? '≤' : '≥'} 감시가 ${w.trigger.toLocaleString('ko-KR')} · ${via} 판정 · 주문 거래소 ${orderEx}`);
            save();
            await loadLots();
            let targets = lots.filter(l => l.code === w.code && (w.allLots || l.key === w.lotKey)).sort((a, b) => String(a.maturity).localeCompare(String(b.maturity)));
            if (w.cancelPending && targets.some(l => l.able < l.qty)) { await cancelPendingCovers(w, seg.ex); await loadLots(); targets = lots.filter(l => targets.some(t => t.key === l.key)); }
            const q = await quote(w.code, seg.ex);
            // 추격 한도: 대주는 위쪽(상한가까지), 현물은 아래쪽(하한가까지). 정정하지 않으면 가격제한폭만 둔다
            const upper = q.upper || 0, lower = q.lower || 0;
            const cap = spot ? (w.fix ? chaseFloor(firePrice, w.chasePct, lower, w.etf) : lower) : (w.fix ? chaseCap(firePrice, w.chasePct, upper, w.etf) : (upper || Infinity));
            w.orders = [];
            for (const lot of targets) {
                // 이 건의 대출일 묶음은 등록 때 정한 주 수(그때 가능수량까지), 함께 상환하는 다른 묶음은 예전처럼 % · 주로 계산
                const qty = w.shares > 0 && lot.key === w.lotKey ? Math.min(watchShares(w, lot), lot.able) : w.qtyMode === 'pct' ? pctShares(lot.able, w.qtyValue) : Math.min(w.qtyValue, lot.able);
                const lotName = lot.loanDt ? `대출일 ${lot.loanDt}` : '현금';
                if (!(lot.able >= 1) || !(qty >= 1)) { event(w, '잔고 확인', `${lotName} 가능수량 0 · 주문하지 않음`); continue; }
                event(w, '잔고 확인', `${lotName} 가능수량 ${lot.able}주 → ${qty}주 ${spot ? '매도' : '상환'}`);
                const o = { kind: lot.kind, loanRaw: lot.loanRaw, qty, able: lot.able, ex: orderEx, seg: seg.id, ordNos: [], price: 0, filled: 0, attempts: 0, state: '주문', cap, upper, lower };
                w.orders.push(o);
                // 상한가로(현물은 하한가로): 처음부터 그 가격(2026-11-29 수정: 예전에는 화면에서 잠긴 '미체결 추격 한도' 체크가 켜진 채 넘어와
                // 상한가 대신 추격 한도 가격으로 냈다). 그 밖에는 체결가 ± 틱을 가격제한폭 · 추격 한도 안으로
                const price = spot ? (w.upperLimit && lower ? lower : Math.max(subTicks(firePrice, w.ticks, w.etf), lower || 0, w.fix ? cap : 0))
                    : (w.upperLimit && upper ? upper : Math.min(addTicks(firePrice, w.ticks, w.etf), upper || Infinity, w.fix ? cap : Infinity));
                const ordNo = await sendCover(w, o, price);
                if (state.halted) break;
                if (!ordNo) o.state = '실패';
            }
            if (!w.orders.length) { w.status = '잔고없음'; event(w, '결과', spot ? '매도할 현물 잔고가 없습니다' : '상환할 대주 잔고가 없습니다'); save(); return; }
            if (w.orders.every(o => o.state === '실패')) { w.status = '실패'; save(); return; }
            w.status = '주문접수'; save();
            await track(w);
        } catch (error) {
            w.status = '확인 필요'; event(w, '오류', String(error.message || error)); save(); log(NAME + ' 오류: ' + (error.stack || error));
        } finally { running.delete(w.id); }
    }

    // 체결 추적과 미체결 정정(3초 간격 최대 3회), KRX 종가 뒤 남은 수량은 NXT로 다시 낸다.
    async function track(w) {
        const deadline = now() + 6 * 3600000;
        while (now() < deadline) {
            await waitFor(w, 3000);
            let pending = false;
            for (const o of w.orders) {
                if (['체결', '실패', '끝'].includes(o.state) || !o.ordNos.length) continue;
                // 00 이벤트로 다 체결된 것을 알았으면 조회 없이 바로 끝낸다(조회는 이벤트를 놓쳤을 때의 보조).
                const ev = o.ordNos.map(n => ordEvents.get(n)).filter(Boolean), evFilled = ev.reduce((a, e) => a + e.filled, 0);
                if (evFilled > o.filled) { const prices = ev.flatMap(e => e.prices); event(w, '체결', `${o.ex} ${evFilled}/${o.qty}주 체결${prices.length ? ' · ' + prices.map(p => p.toLocaleString('ko-KR')).join(', ') : ''} · 실시간`); o.filled = evFilled; o.fillPrices = prices; }
                if (o.filled >= o.qty) { o.state = '체결'; continue; }
                const s = await orderState(w.code, o.ex, o.ordNos);
                if (!s.ok) { pending = true; continue; }
                if (s.filled > o.filled) { event(w, '체결', `${o.ex} ${s.filled}/${o.qty}주 체결${s.prices.length ? ' · ' + s.prices.map(p => p.toLocaleString('ko-KR')).join(', ') : ''} · 조회`); o.filled = s.filled; o.fillPrices = s.prices; }
                if (o.filled >= o.qty) { o.state = '체결'; continue; }
                const seg = segmentAt(now(), openDate);
                const gone = confirmedGone(o, s);
                if (s.open === 0 && !gone) { pending = true; continue; }
                if (gone) {
                    // 정규장 · 종가 단일가 주문이 15:30 마감으로 없어지면: NXT 종목은 15:30부터 NXT로(15:30~15:40은 미리 접수),
                    // NXT 비대상은 KRX 애프터마켓이 열리는 16:00까지 기다렸다가 KRX로 다시 낸다(2026-11-24)
                    const afterClose = seg && ['NXT_SINGLE', 'NXT_AFTER', 'AFTER'].includes(seg.id);
                    if ((o.ex === 'KRX' || o.ex === 'SOR') && afterClose && !w.etf && !o.rerouted && (!o.seg || o.seg === 'KRX' || o.seg === 'KRX_CLOSE')) {
                        const target = w.nxt ? 'NXT' : seg.id === 'AFTER' ? 'KRX' : '';
                        if (!target) {
                            if (!o.waitAfter) { o.waitAfter = true; event(w, '알림', `KRX 마감 뒤 남은 ${o.qty - o.filled}주 · NXT 비대상이라 16:00 KRX 애프터마켓에 다시 냅니다`); }
                            pending = true; continue;
                        }
                        const was = o.ex; o.rerouted = true; o.ex = target; o.qty -= o.filled; o.filled = 0; o.ordNos = []; o.attempts = 0;
                        const ask = await bestAsk(w.code, target); const price = w.upperLimit && (spot ? o.lower : o.upper) ? (spot ? o.lower : o.upper) : spot ? Math.max(o.cap || 0, subTicks(ask || w.firePrice, w.ticks, w.etf)) : Math.min(o.cap, addTicks(ask || w.firePrice, w.ticks, w.etf));
                        event(w, '재주문', `${was === 'SOR' ? 'SOR 주문이 정규장 마감 뒤 남아' : 'KRX 마감 뒤'} 남은 ${o.qty}주를 ${target}로 다시 냅니다`);
                        if (!await sendCover(w, o, price)) o.state = '실패';
                        pending = true; continue;
                    }
                    o.state = '끝'; event(w, '결과', `${o.ex} 미체결 수량이 없어졌습니다(체결 ${o.filled}/${o.qty}주). 거부 · 직접 취소 여부를 확인하세요.`);
                    continue;
                }
                pending = true;
                // 09:00:30 전(시가 단일가 랜덤엔드)에는 정정 횟수를 쓰지 않고 기다린다(2026-12-02).
                // 단 시가가 정해진 신호(내 주문 체결 또는 KRX 오늘 거래량 > 0)가 오면 연속매매가 시작된 것이라 바로 정정한다(2026-12-02 사용자 결정).
                // 거래량은 장전 시간외 거래분(삼성전자 09:00 전 377주)이 남아 있어 시가(open_pric > 0)로 본다(2026-12-03 측정 · 12-04 사용자 결정).
                if (w.fix && !w.upperLimit && seg && seg.id === 'KRX' && openingRandomEnd(now()) && !o.openedEarly) {
                    let opened = o.filled > 0 ? '내 주문 체결' : '';
                    if (!opened) { const q = await quote(w.code, 'KRX'); if (q.ok && q.open > 0) opened = `KRX 시가 ${q.open.toLocaleString('ko-KR')}`; }
                    if (opened) { o.openedEarly = true; event(w, '알림', `시가 결정 확인(${opened}) · 09:00:30 전이지만 정정합니다`); }
                    else {
                        if (!o.heldOpen) { o.heldOpen = true; event(w, '알림', '09:00:30 전 시가 단일가(랜덤엔드)라 정정을 미룹니다'); }
                        continue;
                    }
                }
                // KRX 종가 단일가(15:20~15:30)도 시가 단일가처럼 정정을 미룬다. 12/03 판정 시험에서 15:20:05~12에 3회를 다 써 한도까지 갔다(2026-12-04 사용자 결정).
                // 15:30에 KRX 주문이 없어지면 NXT · 16:00 KRX로 다시 낼 때 정정 횟수를 새로 센다.
                if (w.fix && !w.upperLimit && seg && seg.id === 'KRX_CLOSE') {
                    if (!o.heldClose) { o.heldClose = true; event(w, '알림', '15:20~15:30 KRX 종가 단일가라 정정을 미룹니다'); }
                    continue;
                }
                // NXT 애프터 단일가(15:30~15:40)에는 체결이 없으므로 정정 횟수를 쓰지 않고 15:40을 기다린다
                if (w.fix && !w.upperLimit && o.attempts < 3 && seg && seg.id !== 'HOLD' && seg.id !== 'NXT_SINGLE') {
                    o.attempts++;
                    const ask = await bestAsk(w.code, o.ex);
                    const price = spot ? repriceDown(o.attempts, ask, w.ticks, o.cap, w.etf) : repriceFor(o.attempts, ask, w.ticks, o.cap, w.etf);
                    if (spot ? price < o.price : price > o.price) {
                        w.status = '정정중';
                        const last = o.ordNos[o.ordNos.length - 1], credit = creditOf(o);
                        const m = await call(credit ? 'crdordr' : 'ordr', credit ? 'kt10008' : 'kt10002', { dmst_stex_tp: o.ex, orig_ord_no: last, stk_cd: w.code, mdfy_qty: '0', mdfy_uv: String(price), mdfy_cond_uv: '' }, { order: true });
                        event(w, '정정', `${o.attempts}회 · ${spot ? '매수1호가' : '매도1호가'} ${ask ? ask.toLocaleString('ko-KR') : '없음'} → ${price.toLocaleString('ko-KR')}${price === o.cap ? '(한도)' : ''} · ${m.ord_no ? '주문번호 ' + m.ord_no : '실패'} ${m.return_msg || m.error || ''}`.trim());
                        if (m.ord_no) { o.ordNos.push(m.ord_no); o.price = price; }
                    } else event(w, '정정', `${o.attempts}회 · 주문가가 이미 ${o.price.toLocaleString('ko-KR')}라 그대로 둡니다`);
                    if (o.attempts === 3) event(w, '알림', `정정 3회 뒤에도 ${o.qty - o.filled}주 미체결 · 추격 한도 ${o.cap.toLocaleString('ko-KR')}에 주문을 둡니다`);
                } else if (w.status !== '미체결' && (!w.fix || o.attempts >= 3)) { w.status = '미체결'; event(w, '알림', `${o.qty - o.filled}주 미체결`); }
            }
            save();
            if (!pending) break;
        }
        const total = w.orders.reduce((s, o) => s + o.qty, 0), filled = w.orders.reduce((s, o) => s + o.filled, 0);
        w.status = filled >= total && total > 0 ? '체결완료' : filled > 0 ? '부분체결' : '실패';
        const prices = w.orders.flatMap(o => o.fillPrices || []);
        w.note = filled ? `${w.fireReason && w.fireReason !== '손절' ? '익절(' + w.fireReason + ') ' : ''}${w.firePrice.toLocaleString('ko-KR')} 발동 → ${filled}/${total}주 체결${prices.length ? ' · ' + [...new Set(prices)].map(p => p.toLocaleString('ko-KR')).join(', ') : ''}` : '체결 없음';
        event(w, '결과', w.note); save();
        void loadLots().catch(() => {});
    }

    async function step() {
        if (ticking) return; ticking = true;
        try {
            const t = now(), { day, minutes } = kstParts(t);
            let dirty = false;
            for (const w of state.watches) {
                if (['감시중', '중지'].includes(w.status) && (day > w.until || day === w.until && minutes >= 1200)) { w.status = '만료'; w.enabled = false; event(w, '만료', `유효기간(${w.until}) 종료`); dirty = true; }
            }
            if (dirty) save();
            expireEntries(t);
            if ((now() - lotsAt > balanceMs) && (now() - viewedAt < 60000 || state.watches.some(w => w.status === '감시중'))) await loadLots().catch(e => { lotsError = String(e.message || e); });
            syncRealtime(); realtimeLog();
            if (!enabled() || state.halted) return;
            const seg = segmentAt(t, openDate);
            await entryStep(t, seg);
            await prevCloseNightly(t, day, minutes);
            const watching = state.watches.filter(w => w.status === '감시중' && w.enabled && !running.has(w.id));
            // 단일가 시간(15:20~15:30 KRX 종가 · 15:30~15:40 NXT 애프터)에는 판정 · 주문하지 않는다(2026-12-17 사용자 결정: 15:21~15:29 예상체결가에서 청산돼 버림,
            // 이 구간은 의미 없는 호가가 많다). 예전에는 예상체결가(ka10007)로 판정했다. 단일가 전에 이미 낸 주문은 그대로 두고, 단일가가 끝난 뒤 체결가로 다시 판정한다.
            if (seg?.auction) { for (const w of watching) if (stopActive(w) || targetActive(w) || trailActive(w)) w.lastCheck = { at: t, text: AUCTION_SKIP_TEXT(seg) }; return; }
            await trailStep(t, seg, watching);
            if (!seg || !seg.ex) { for (const w of watching) if (stopActive(w) || targetActive(w)) w.lastCheck = { at: t, text: seg ? seg.label + ' · 판정 안 함' : '장 시작 전' }; return; }
            // 공용 실시간이 붙어 있으면 0B가 바로 판정하므로 조회는 5초 간격 보조(종가 단일가 15:20~15:30은 0B가 없어 1초 조회).
            if (realtime?.connected() && !seg.auction && now() - lastPollAt < 5000) return;
            lastPollAt = now();
            for (const w of watching) if (etfOff(w, seg) && (stopActive(w) || targetActive(w))) w.lastCheck = { at: t, text: ETF_OFF_TEXT };
            const priced = watching.filter(w => (stopActive(w) || targetActive(w)) && !etfOff(w, seg));
            const codes = [...new Set(priced.filter(w => seg.ex === 'KRX' || w.nxt).map(w => w.code))];
            for (const w of priced) if (seg.ex === 'NXT' && !w.nxt) w.lastCheck = { at: t, text: `NXT 비대상 · ${seg.id === 'NXT_PRE' ? '09:00' : '16:00'} KRX 대기` };
            for (const code of codes) {
                const group = priced.filter(x => x.code === code);
                // KRX 정규장 · 애프터마켓에는 NXT 체결도 본다(실시간이 끊겨 조회로 감시할 때). 오늘 체결이 있는 쪽만 쓴다.
                // 09:00:00~09:00:30(KRX 시가 단일가 · NXT 메인마켓 열기 전)에는 NXT 가격이 08:50 프리마켓 마지막가라 빼고,
                // KRX도 시가가 정해진 뒤(open_pric > 0) 가격만 쓴다(장전 시간외 거래로 거래량이 이미 있는 종목, 2026-12-03 측정 · 12-04 사용자 결정).
                const randomEnd = seg.id === 'KRX' && openingRandomEnd(t);
                const sources = [seg.ex];
                if (seg.dual && !randomEnd && group.some(w => w.nxt)) sources.push('NXT');
                const seen = [];
                let noExp = '';
                for (const ex of sources) {
                    // KRX 종가 단일가는 예상체결가(ka10007)로만. NXT 애프터 단일가(15:30~15:40)는 예상체결가(ka10007), 없으면 오늘 마지막 NXT 체결가
                    if (seg.auction) {
                        const e = await expectedPrice(code, ex);
                        if (e.ok && e.exp) { seen.push({ ex, price: e.exp, expected: true }); continue; }
                        noExp = e.early ? `${ex} 예상체결가 기준 · 15:20:05부터 판정` : e.ok ? `${ex} 예상체결가 기준 · 아직 예상체결가 없음` : `${ex} 예상체결가 기준 · 조회 실패`;
                        if (seg.id === 'KRX_CLOSE') continue;
                    }
                    const q = await quote(code, ex);
                    if (randomEnd && !(q.ok && q.open > 0)) { noExp = 'KRX 시가 단일가 · 시가 결정 뒤 판정'; continue; }
                    if (q.ok && q.cur && q.volume) seen.push({ ex, price: q.cur });
                }
                for (const w of group) {
                    const usable = seen.filter(s => s.ex === seg.ex || w.nxt);
                    if (!usable.length) { w.lastCheck = { at: now(), ex: seg.ex, text: noExp || `${seg.ex} 오늘 체결 없음` }; continue; }
                    // 손절은 가장 높은 체결, 목표가는 가장 낮은 체결로 판정(어느 거래소든 조건에 닿으면 발동)
                    const best = usable.reduce((a, b) => (b.price > a.price ? b : a)), low = usable.reduce((a, b) => (b.price < a.price ? b : a));
                    w.lastCheck = { at: now(), ex: best.ex, price: best.price, text: usable.map(s => `${s.ex} ${s.price.toLocaleString('ko-KR')}`).join(' · ') + ` ${condText(w, best.price, low.price, spot)}` };
                    if (state.halted) continue;
                    // 현물은 손절을 가장 낮은 체결, 목표가를 가장 높은 체결로 판정
                    const sSrc = spot ? low : best, tSrc = spot ? best : low;
                    if (stopActive(w) && stopHit(w, sSrc.price)) void fire(w, sSrc.price, seg, sSrc.ex, '조회', !!sSrc.expected, '손절');
                    else if (targetActive(w) && targetHit(w, tSrc.price)) void fire(w, tSrc.price, seg, tSrc.ex, '조회', !!tSrc.expected, '목표가');
                }
            }
        } catch (error) { log(NAME + ' 감시 오류: ' + (error.stack || error)); }
        finally { ticking = false; }
    }
    // 트레일링(2026-11-28 사용자 결정): KRX+NXT 통합 분봉(ka10080 _AL)이 끝날 때마다 한 번 판정. 등록(또는 다시 켠) 뒤 처음 끝나는 봉부터.
    // 봉이 끝나고 3초 뒤부터 5초 간격으로 그 봉을 찾고, 90초 안에 없으면(거래 없음) 그 봉은 넘어간다.
    // 종가 ≥ 이평이고 종가 < 매입단가일 때만 상환한다(매입단가 이상은 손절 조건에 맡김). 주문은 그때 현재가 기준으로 손절과 같은 방식.
    const trailTry = new Map();
    const hm = t => new Date(t + 9 * 3600000).toISOString().slice(11, 16);
    async function trailStep(t, seg, watching) {
        const fetched = new Map();
        for (const w of watching) {
            if (!trailActive(w) || running.has(w.id)) continue;
            const N = w.trailMin * 60000, end = Math.floor(t / N) * N, bar = end - N;
            if (t - end < 3000 || end <= (w.trailFrom || w.createdAt || 0) || (w.trailLast || 0) >= bar) continue;
            if (now() - (trailTry.get(w.id) || 0) < 5000) continue;
            trailTry.set(w.id, now());
            const giveUp = t - end > 90000, judged = (text, extra = {}) => { w.trailLast = bar; w.trail = { bar, at: now(), text, ...extra }; save(); };
            const key = w.code + ':' + w.trailMin;
            if (!fetched.has(key)) { const r = await call('chart', 'ka10080', { stk_cd: w.code + '_AL', tic_scope: String(w.trailMin), upd_stkpc_tp: '0' }); fetched.set(key, Array.isArray(r.stk_min_pole_chart_qry) ? minuteBars(r.stk_min_pole_chart_qry) : { error: r.return_msg || r.error || r.networkError || '응답 없음' }); }
            const bars = fetched.get(key);
            if (bars.error) { if (giveUp) { judged(`${hm(bar)}봉 분봉 조회 실패: ${bars.error}`); event(w, '트레일링', `${hm(bar)}봉 분봉 조회 실패(${bars.error}) · 이 봉은 판정하지 못했습니다`); } continue; }
            const i = bars.findIndex(b => b.t === bar);
            if (i < 0) { if (giveUp) judged(`${hm(bar)}봉 없음(거래 없음)`); continue; }
            if (i + 1 < w.trailMa) { judged(`이평 ${w.trailMa}개 봉이 모자람`); continue; }
            const close = bars[i].close, ma = Math.round(bars.slice(i + 1 - w.trailMa, i + 1).reduce((a, b) => a + b.close, 0) / w.trailMa * 100) / 100;
            // 현물(2026-11-29): 종가 ≤ 이평이고 종가 > 매입단가일 때 매도(매입단가 이하는 손절 조건에 맡김)
            const info = { close, ma }, maText = `${w.trailMin}분봉 ${hm(bar)} 종가 ${won(close)} ${spot ? (close <= ma ? '≤' : '>') : (close >= ma ? '≥' : '<')} ${w.trailMa}이평 ${won(ma)}`;
            if (spot ? close > ma : close < ma) { judged(maText, info); continue; }
            if (w.avgPrice && (spot ? close <= w.avgPrice : close >= w.avgPrice)) { const why = `매입단가 ${won(w.avgPrice)} ${spot ? '이하' : '이상'}`; judged(maText + ` · ${why}이라 ${spot ? '매도' : '상환'} 안 함`, info); event(w, '트레일링', maText + ` · ${why}이라 ${spot ? '매도' : '상환'}하지 않습니다(손절 조건에 맡김)`); continue; }
            if (!seg || !seg.ex || seg.id === 'HOLD' || seg.ex === 'NXT' && !w.nxt || etfOff(w, seg)) { const why = etfOff(w, seg) ? ETF_OFF_TEXT : seg ? seg.label : '장 마감'; judged(maText + ` · ${why}이라 주문 안 함`, info); event(w, '트레일링', maText + ` · ${why}이라 주문하지 않았습니다`); continue; }
            judged(maText, info);
            const e = seg.auction ? await expectedPrice(w.code, seg.ex) : null, expected = !!(e && e.ok && e.exp);
            const q = expected ? null : await quote(w.code, seg.ex);
            const price = expected ? e.exp : q.ok && q.cur && q.volume ? q.cur : close;
            if (!state.halted && !running.has(w.id) && w.status === '감시중') void fire(w, price, seg, seg.ex, '분봉', expected, '트레일링', `${maText} · 매입단가 ${won(w.avgPrice)} ${spot ? '초과' : '미만'} → ${seg.ex} ${expected ? '예상체결가' : '현재가'} ${won(price)} 기준`);
        }
    }
    // 트레일링 미리보기(2026-11-28 사용자 요청: 설정란 트레일링 줄 아래에 지금 봉 종가 · 부등호 · 이평): 마지막 봉(만들어지는 중이면 그 봉)의 종가와
    // 그 봉까지의 M이평. 창이 열려 있을 때만 불리고, 같은 종목 · 분봉은 20초 동안 다시 묻지 않는다. 판정(trailStep)은 끝난 봉으로만 한다
    const previewCache = new Map();
    async function trailPreview(code, min, ma) {
        if (!/^[0-9A-Z]{6}$/.test(code)) throw Object.assign(Error('종목 코드가 잘못됐습니다'), { status: 400 });
        min = TRAIL_MINUTES.includes(Number(min)) ? Number(min) : 15; ma = Math.min(120, Math.max(2, Math.round(Number(ma)) || 10));
        const key = code + ':' + min; let hit = previewCache.get(key);
        if (!hit || now() - hit.at > 20000) {
            const r = await call('chart', 'ka10080', { stk_cd: code + '_AL', tic_scope: String(min), upd_stkpc_tp: '0' });
            if (!Array.isArray(r.stk_min_pole_chart_qry)) throw Object.assign(Error('분봉 조회 실패: ' + (r.return_msg || r.error || r.networkError || '응답 없음')), { status: 502 });
            hit = { at: now(), bars: minuteBars(r.stk_min_pole_chart_qry) }; previewCache.set(key, hit);
            if (previewCache.size > 50) previewCache.delete(previewCache.keys().next().value);
        }
        const bars = hit.bars, last = bars[bars.length - 1];
        if (bars.length < ma) return { min, ma, bar: 0 };
        return { min, ma, bar: last.t, end: last.t + min * 60000, close: last.close, maPrice: Math.round(bars.slice(-ma).reduce((a, b) => a + b.close, 0) / ma * 100) / 100, at: hit.at };
    }
    // ======================= 조건 진입(2026-12-05, docs/KIWOOM_ENTRY_ORDER_POLICY.md) — 현물 전용 =======================
    // 진입 건은 잔고 행이 없어 state.watches(잔고 행 기준 감시)와 따로 state.entries에 둔다. 진입이 체결되면 그 종목 현금 행으로 청산 감시 건(watch)을 새로 만든다.
    // 매수 주문(kt10000)은 자동 주문 스위치(SPOT_STOPLOSS)와 별개로 ENTRY_ORDER=on인 서버에서만 낸다(entryEnabled, 기본 꺼짐).
    const ENTRY_OPS = { le: ['≦', '이하'], lt: ['<', '미만'], ge: ['≧', '이상'], gt: ['>', '초과'] };
    const entryBad = m => { throw Object.assign(Error(m), { status: 400 }); };
    // 비교에 쓰는 호가 값: ≦ 내림 · ≧ 올림 · < 올림 값 미만 · > 내림 값 초과(호가 위의 가격끼리 비교하면 원 값 비교와 같다)
    function entryThreshold(e, prev, ma = 0) {
        const raw = ENTRY_MA[e.cmp] ? ma : e.cmp === 'price' ? e.refPrice : prev * (1 + e.pct / 100);
        return e.op === 'le' || e.op === 'gt' ? floorTick(raw, e.etf) : ceilTick(raw, e.etf);
    }
    const entryHit = (op, price, thr) => op === 'le' ? price <= thr : op === 'lt' ? price < thr : op === 'ge' ? price >= thr : price > thr;
    const entryText = e => `${e.base === 'open' ? 'KRX 시가' : e.base === 'nxtopen' ? 'NXT 시가' : '현재가'} ${ENTRY_OPS[e.op][0]} ${ENTRY_MA[e.cmp] ? ENTRY_MA[e.cmp].label : e.cmp === 'price' ? won(e.refPrice) + '원' : '전일종가 ' + (e.pct >= 0 ? '+' : '') + e.pct.toFixed(1) + '%'}`;
    // 이평 재료: 통합 15분봉(오늘 시가 · 끝난 봉)은 봉 경계마다 한 번, 오늘 봉이 아직 없으면 5초마다 다시 받는다. 일봉은 종목수급 화면과 같은 저장분(dayMa).
    const maBars = new Map();
    async function entryMaBars(code, needToday) {
        const bucket = Math.floor((now() - 3000) / 900000), today_ = today(); let hit = maBars.get(code);
        const hasToday = h => h.bars.some(b => kstParts(b.t).day === today_ && kstParts(b.t).minutes >= 480);
        if (!hit || hit.bucket !== bucket || needToday && segmentAt(now(), openDate) && !hasToday(hit) && now() - hit.at >= 5000) {
            const r = await call('chart', 'ka10080', { stk_cd: code + '_AL', tic_scope: '15', upd_stkpc_tp: '1' });
            if (!Array.isArray(r.stk_min_pole_chart_qry)) return null;
            hit = { bucket, at: now(), bars: minuteBars(r.stk_min_pole_chart_qry) }; maBars.set(code, hit);
            if (maBars.size > 50) maBars.delete(maBars.keys().next().value);
        }
        return hit;
    }
    // → { value } 또는 { value: 0, reason }
    async function entryMa(code, cmp) {
        const def = ENTRY_MA[cmp], no = reason => ({ value: 0, reason });
        try {
            const hit = await entryMaBars(code, !def.bars); if (!hit) return no('15분봉을 읽지 못했습니다');
            if (def.bars) {
                const done = hit.bars.filter(b => b.t < hit.bucket * 900000);
                if (done.length < def.bars) return no(`15분봉이 ${def.bars}개보다 적습니다`);
                return { value: done.slice(-def.bars).reduce((a, b) => a + b.close, 0) / def.bars };
            }
            if (!dayMa) return no('일봉 조회를 쓸 수 없습니다');
            const d = today(), first = hit.bars.find(b => kstParts(b.t).day === d && kstParts(b.t).minutes >= 480);
            if (!first || !(first.open > 0)) return no('오늘 시가가 아직 없음');
            const ymd = d.replaceAll('-', ''), res = await dayMa({ target: 'stock:' + code, from: ymd, to: ymd });
            const rows = (res?.rows || []).filter(r => r[0] < ymd);
            // 바로 앞 거래일의 일봉이 빠졌으면 종가가 하루 밀리므로 계산하지 않는다(화면과 같은 규칙).
            const before = hit.bars.filter(b => kstParts(b.t).day < d).at(-1);
            if (before && !rows.some(r => r[0] === kstParts(before.t).day.replaceAll('-', ''))) return no('앞 거래일 일봉이 아직 없습니다');
            if (rows.length < def.n - 1) return no(`일봉이 ${def.n - 1}일보다 적습니다`);
            return { value: (rows.slice(-(def.n - 1)).reduce((a, r) => a + r[2], 0) + first.open) / def.n };
        } catch (error) { return no('이평 조회 실패: ' + String(error.message || error).slice(0, 80)); }
    }
    const publicEntry = e => { const { log: _log, seen: _seen, ...rest } = e; return { ...rest, lotKey: '', loanDt: '', kind: e.credit ? 'loan' : 'cash', entry: true }; };
    // 진입 박스 입력 읽기. 청산 입력은 기존 validate()로 한 번 시험해(예상 진입가를 매입단가로) 오류를 등록 때 알린다
    async function readEntry(input, prev = null) {
        const code = String(input.code || '').replace(/^A/, '').trim();
        if (!/^[0-9A-Z]{6}$/.test(code)) entryBad('종목을 고르세요');
        const q = await quote(code, 'KRX');
        if (!q.ok || !q.base) entryBad('종목 시세를 읽지 못했습니다. 종목코드를 확인하세요');
        const prevC = await prevCloseOf(code, q, true);
        const base = ['price', 'nxtopen'].includes(input.entryBase) ? input.entryBase : 'open', op = ENTRY_OPS[input.entryOp] ? input.entryOp : 'le', cmp = input.entryCmp || 'prev';
        // 모르는 비교 기준을 전일종가 대비로 바꿔 주문하지 않는다.
        if (cmp !== 'prev' && cmp !== 'price' && !ENTRY_MA[cmp]) entryBad('진입 비교 기준이 잘못됐습니다. 화면을 새로고침하세요');
        const pct = Math.round((parseFloat(String(input.entryPct ?? '3').normalize('NFKC').replace(/[^0-9.+-]/g, '')) || 0) * 10) / 10, refPrice = Math.round(num(input.entryPrice));
        if (cmp === 'prev' && !(Math.abs(pct) >= 0 && Math.abs(pct) <= 50)) entryBad('진입 %는 -50~+50%입니다');
        if (cmp === 'price' && !(refPrice > 0)) entryBad('진입 기준 가격을 입력하세요');
        if (cmp === 'prev' && !prevC) entryBad('전일종가를 읽지 못해 등록할 수 없습니다. ' + (prevNote(code) || '잠시 뒤 다시 시도하세요'));
        // NXT 시가: 2026-12-13 사용자 요청으로 서버 · 화면에서 열었다(서버가 nxtOpenEnabled를 켠다. 서비스 기본값은 꺼짐).
        if (base === 'nxtopen' && !nxtOpenEnabled()) entryBad('NXT 시가 진입은 이 서버에서 켜지 않았습니다');
        if (base === 'nxtopen' && !await nxtEligible(code)) entryBad('NXT에서 거래하지 않는 종목입니다');
        const etf = await requireEtf(code);
        const e = { base, op, cmp, pct: cmp === 'prev' ? pct : 0, refPrice: cmp === 'price' ? refPrice : 0, etf };
        const ma = ENTRY_MA[cmp] ? await entryMa(code, cmp) : null;
        // 이평 기준은 값이 계속 바뀌고 시가 전에는 아직 없을 수 있어 상하한가 검사를 하지 않는다.
        const thr = ma ? (ma.value ? entryThreshold(e, prevC, ma.value) : 0) : entryThreshold(e, prevC);
        if (ma) { /* 검사 없음 */ }
        else if (q.upper && thr > q.upper) entryBad(`환산가 ${won(thr)}원이 상한가 ${won(q.upper)}원보다 높습니다`);
        else if (q.lower && thr < q.lower) entryBad(`환산가 ${won(thr)}원이 하한가 ${won(q.lower)}원보다 낮습니다`);
        const qtyMode = input.entryQtyMode === 'shares' ? 'shares' : 'amount', qtyValue = Math.round(num(input.entryQtyValue));
        if (!(qtyValue >= 1)) entryBad(qtyMode === 'amount' ? '진입 금액을 입력하세요' : '진입 주 수를 입력하세요');
        const ticks = Math.round(num(input.entryTicks ?? 10)) || 10;
        if (!(ticks >= 1 && ticks <= 10)) entryBad('진입 틱은 1~10입니다');
        const t = today(), { minutes } = kstParts(now());
        const until = adjustUntil(String(input.entryUntil || t), { today: t, openDate, label: '' });
        if (until.value === t) {
            if (minutes >= 1200) entryBad('오늘 장은 이미 끝났습니다. 진입 유효기간을 다음 거래일 이후로 정하세요');
            if (base === 'open' && q.open > 0) entryBad('오늘은 이미 시가가 지났습니다. 진입 유효기간을 다음 거래일로 하면 그날 시가부터 판정합니다');
            // 08:00 전의 NXT 시가는 전날 값일 수 있어 보지 않는다.
            if (base === 'nxtopen' && (minutes >= 530 || minutes >= 480 && (await quote(code, 'NXT')).open > 0)) entryBad('오늘은 이미 NXT 시가가 지났습니다. 진입 유효기간을 다음 거래일로 하세요');
        }
        const est = base !== 'price' ? (thr || q.cur || prevC || q.base) : (q.cur || thr || prevC || q.base);
        let plan = null;
        if (input.stopOn || input.profitOn) {
            const exitInput = { ...input, lotKey: undefined };
            plan = validate(exitInput, { maturity: '', key: 'plan', qty: 1e9, able: 1e9, sellPrice: est, price: q.cur || est, etf }, null, { avgPrice: est, regPrice: q.cur || est });
        }
        return { code, name: q.name || prev?.name || code, etf, nxt: await nxtEligible(code), credit: !!input.entryCredit, base, op, cmp, pct: e.pct, refPrice: e.refPrice, qtyMode, qtyValue, ticks, upperLimit: !!input.entryUpper,
            until: until.value, untilNote: until.note, exitInput: plan ? Object.fromEntries(['stopOn', 'stopMode', 'stopPct', 'stopBasis', 'trigger', 'profitOn', 'targetOn', 'targetMode', 'targetPct', 'targetBasis', 'target', 'trailOn', 'trailMin', 'trailMa', 'ticks', 'upperLimit', 'fix', 'chasePct', 'qtyMode', 'qtyValue', 'allLots', 'cancelPending', 'until'].map(k => [k, input[k]])) : null,
            plan: plan ? { stopOn: plan.stopOn, trigger: plan.trigger, stopMode: plan.stopMode, stopPct: plan.stopPct, profitOn: plan.profitOn, targetOn: plan.targetOn, target: plan.target, targetMode: plan.targetMode, targetPct: plan.targetPct, trailOn: plan.trailOn, trailMin: plan.trailMin, trailMa: plan.trailMa, estEntry: est } : null,
            threshold: thr, prevClose: prevC || q.base };
    }
    async function createEntry(input) {
        if (!spot) entryBad('진입은 현물에서만 쓸 수 있습니다');
        const r = await readEntry(input);
        const e = { id: crypto.randomBytes(6).toString('hex'), ...r, enabled: input.enabled !== false, status: '진입 대기', createdAt: now(), lastCheck: null, note: '', orders: [], log: [], seen: {} };
        if (!e.enabled) e.status = '중지';
        event(e, '등록', `${e.credit ? '신용 ' : '현금 '}진입 ${entryText(e)} · ${e.qtyMode === 'amount' ? won(e.qtyValue) + '원' : e.qtyValue + '주'} · ${e.upperLimit ? '상한가' : '+' + e.ticks + '틱'} 지정가 · ~${e.until}${e.plan ? ' · 청산 ' + [e.plan.stopOn && '손절 ≤ ' + won(e.plan.trigger), e.plan.targetOn && e.plan.profitOn && '목표 ≥ ' + won(e.plan.target), e.plan.trailOn && e.plan.profitOn && '트레일링 ' + e.plan.trailMin + '분 ' + e.plan.trailMa + '이평'].filter(Boolean).join(' · ') + '(예상)' : ' · 청산 조건 없음'}`);
        state.entries.push(e); save();
        return publicEntry(e);
    }
    async function updateEntry(id, input) {
        const e = findEntry(id);
        if (['진입 중', '체결완료'].includes(e.status) || running.has(e.id)) throw Object.assign(Error('주문 처리 중이거나 끝난 진입 건은 고칠 수 없습니다'), { status: 409 });
        const r = await readEntry({ ...input, code: e.code }, e);
        Object.assign(e, r, { seen: {}, lastCheck: null }); if (e.status === '만료' || e.status === '실패') e.status = e.enabled ? '진입 대기' : '중지';
        event(e, '수정', `진입 ${entryText(e)} · ~${e.until}`); save(); return publicEntry(e);
    }
    function findEntry(id) { const e = state.entries.find(x => x.id === id); if (!e) throw Object.assign(Error('감시 건을 찾지 못했습니다'), { status: 404 }); return e; }
    // 다시 감시 체크(2026-12-05 사용자 결정): 만료된 진입 건은 그 날 하루 동안 새로 유효하다(20:00 뒤면 다음 거래일)
    function setEntryEnabled(id, on) {
        const e = findEntry(id);
        if (['진입 중', '체결완료', '실패', '확인 필요'].includes(e.status) || running.has(e.id)) throw Object.assign(Error('이 건은 감시를 켜고 끌 수 없습니다'), { status: 409 });
        if (on && e.status === '만료') {
            let d = today(); const { minutes } = kstParts(now());
            if (minutes >= 1200) { const x = new Date(d + 'T00:00:00Z'); do { x.setUTCDate(x.getUTCDate() + 1); } while ([0, 6].includes(x.getUTCDay()) || (openDate && openDate(x.toISOString().slice(0, 10)) === false)); d = x.toISOString().slice(0, 10); }
            e.until = d; e.seen = {}; event(e, '다시 켬', `진입 유효기간을 ${d} 하루로 다시 정했습니다`);
        }
        e.enabled = !!on; e.status = on ? '진입 대기' : '중지'; event(e, on ? '감시' : '중지', on ? '감시를 켰습니다' : '감시를 껐습니다'); save();
        return publicEntry(e);
    }
    // 종목 시세 미리보기(진입 박스): 이름 · 전일종가 · 현재가 · 상하한가 · 오늘 시가 · NXT 여부
    async function entryQuote(code, cmp = '') {
        code = String(code || '').replace(/^A/, '').trim();
        if (!/^[0-9A-Z]{6}$/.test(code)) entryBad('종목코드가 잘못됐습니다');
        const q = await quote(code, 'KRX');
        if (!q.ok) throw Object.assign(new Error('종목 시세를 읽지 못했습니다'), { status: 404 });
        const prev = await prevCloseOf(code, q, true);
        if (!prev && !ENTRY_MA[cmp]) entryBad('전일종가를 읽지 못했습니다. ' + (prevNote(code) || '잠시 뒤 다시 시도하세요'));
        return { code, name: q.name, prev, price: q.cur, upper: q.upper, lower: q.lower, open: q.open, nxt: await nxtEligible(code), etf: await requireEtf(code), now: now(), ...(ENTRY_MA[cmp] ? { maCmp: cmp, ...await (async () => { const m = await entryMa(code, cmp); return { ma: m.value, maNote: m.reason || '' }; })() } : {}) };
    }
    async function sendBuy(e, o, price) {
        // 현금 매수 kt10000, 신용 매수 kt10006(공식 명세에 신용구분 · 대출일 칸이 없다. 실계좌 시험 전에는 켜지 않는다)
        const [endpoint, api] = e.credit ? ['crdordr', 'kt10006'] : ['ordr', 'kt10000'];
        const r = await call(endpoint, api, { dmst_stex_tp: o.ex, stk_cd: e.code, ord_qty: String(o.qty), ord_uv: String(price), trde_tp: '0', cond_uv: '' }, { order: true });
        event(e, '주문', `${o.ex} ${e.credit ? '신용 매수' : '매수'} ${o.qty}주 · ${price.toLocaleString('ko-KR')} 지정가 → ${r.ord_no ? '주문번호 ' + r.ord_no : '거부'} ${r.return_msg || r.error || ''}`.trim());
        if (!r.ord_no) { e.note = r.return_msg || r.error || '주문 거부'; return null; }
        o.ordNos.push(r.ord_no); o.price = price; save();
        const v = await verify(e.code, o.ex, r.ord_no, e, e.credit ? 'credit' : 'cash');
        if (!v.ok) {
            const c = await cancelOrder(e.code, o.ex, r.ord_no, !!e.credit);
            event(e, '확인 장치', `매수 접수를 확인하지 못했습니다(${v.state ? v.state.io.join(', ') : '응답 없음'}). 즉시 취소: ${c.return_msg || c.error || ''}`);
            o.state = '실패'; halt(`${e.name} 주문이 매수로 확인되지 않았습니다. 영웅문에서 주문을 확인하세요.`);
            return null;
        }
        event(e, '확인 장치', `"${e.credit ? '신용 매수' : '매수'}" 접수 확인${v.via ? ' · ' + v.via : ' · 조회'}`);
        return r.ord_no;
    }
    async function fireEntry(e, ref, seg, srcEx, via, expected, why) {
        running.add(e.id);
        try {
            const orderEx = orderExFor(seg, e);
            e.status = '진입 중'; e.enabled = false; e.firedAt = now(); e.firePrice = ref; e.fireEx = orderEx;
            event(e, '발동', `${why || `${srcEx} ${expected ? '예상체결가' : '체결가'} ${won(ref)}`} · ${via} 판정 · 주문 거래소 ${orderEx}`);
            save();
            const q = await quote(e.code, seg.ex), upper = q.upper || 0;
            const price = e.upperLimit && upper ? upper : Math.min(addTicks(ref, e.ticks, e.etf), upper || Infinity);
            const qty = e.qtyMode === 'amount' ? Math.floor(e.qtyValue / price) : e.qtyValue;
            if (!(qty >= 1)) { e.status = '실패'; e.note = `금액 ${won(e.qtyValue)}원으로는 1주(${won(price)}원)도 살 수 없습니다`; event(e, '결과', e.note); save(); return; }
            await loadLots(); e.qtyBefore = entryHolding(e);
            const o = { ex: orderEx, qty, ordNos: [], price: 0, filled: 0, state: '주문', seg: seg.id }; e.orders = [o];
            event(e, '잔고 확인', `보유 ${e.qtyBefore}주 · 매수 ${qty}주(${e.qtyMode === 'amount' ? won(e.qtyValue) + '원 ÷ ' + won(price) : '주 수'})`);
            if (!await sendBuy(e, o, price)) { e.status = state.halted ? '확인 필요' : '실패'; if (!e.note) e.note = '주문 실패'; save(); return; }
            save(); await trackEntry(e);
        } catch (error) {
            e.status = '확인 필요'; event(e, '오류', String(error.message || error)); save(); log(NAME + ' 진입 오류: ' + (error.stack || error));
        } finally { running.delete(e.id); }
    }
    // 진입 주문 추적: 정정 · 추격은 하지 않는다. 진입 유효기간이 끝나면 남은 수량을 취소하고, 체결된 수량으로 청산 감시를 만든다.
    async function trackEntry(e) {
        const deadline = now() + 6 * 3600000;
        while (now() < deadline) {
            await waitFor(e, 3000);
            let pending = false;
            for (const o of e.orders) {
                if (['체결', '실패', '끝'].includes(o.state) || !o.ordNos.length) continue;
                const ev = o.ordNos.map(n => ordEvents.get(n)).filter(Boolean), evFilled = ev.reduce((a, x) => a + x.filled, 0);
                if (evFilled > o.filled) { const prices = ev.flatMap(x => x.prices); event(e, '체결', `${o.ex} ${evFilled}/${o.qty}주 체결${prices.length ? ' · ' + prices.map(p => p.toLocaleString('ko-KR')).join(', ') : ''} · 실시간`); o.filled = evFilled; o.fillPrices = prices; }
                if (o.filled >= o.qty) { o.state = '체결'; continue; }
                const s = await orderState(e.code, o.ex, o.ordNos, true);
                if (!s.ok) { pending = true; continue; }
                if (s.filled > o.filled) { event(e, '체결', `${o.ex} ${s.filled}/${o.qty}주 체결${s.prices.length ? ' · ' + s.prices.map(p => p.toLocaleString('ko-KR')).join(', ') : ''} · 조회`); o.filled = s.filled; o.fillPrices = s.prices; }
                if (o.filled >= o.qty) { o.state = '체결'; continue; }
                const gone = confirmedGone(o, s);
                if (s.open === 0 && !gone) { pending = true; continue; }
                if (gone) { o.state = '끝'; event(e, '결과', `${o.ex} 미체결 수량이 없어졌습니다(체결 ${o.filled}/${o.qty}주). 거래소 마감 · 거부 · 직접 취소 여부를 확인하세요.`); continue; }
                const { day, minutes } = kstParts(now());
                if (day > e.until || day === e.until && minutes >= 1200) {
                    const c = await cancelOrder(e.code, o.ex, o.ordNos[o.ordNos.length - 1], !!e.credit).catch(x => ({ error: String(x.message || x) }));
                    event(e, '취소', `진입 유효기간(${e.until}) 종료 · 남은 ${o.qty - o.filled}주 취소: ${c.return_msg || c.error || ''}`); o.state = '끝'; continue;
                }
                pending = true;
            }
            save();
            if (!pending) break;
        }
        const total = e.orders.reduce((s, o) => s + o.qty, 0), filled = e.orders.reduce((s, o) => s + o.filled, 0);
        e.filled = filled; const prices = e.orders.flatMap(o => o.fillPrices || []);
        e.avgFill = prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : e.firePrice;
        if (!filled) { e.status = '실패'; e.note = '체결 없음'; event(e, '결과', e.note); save(); return; }
        e.note = `${filled}/${total}주 체결${prices.length ? ' · ' + [...new Set(prices)].map(p => p.toLocaleString('ko-KR')).join(', ') : ''}`;
        event(e, '결과', e.note); save();
        await handoff(e);
    }
    // 진입이 체결되면 그 종목 현금 행에 청산 감시 건을 만든다. 같은 현금 행의 기존 % 감시 건은 늘어난 보유(진입 체결분)를 따로 더하지 않게 기준 수량을 올린다
    // (청산 % 수량은 같은 계좌의 그 종목 보유를 합쳐 계산 — 사용자 결정 2026-12-05).
    // 진입으로 늘어난 잔고 행: 현금은 그 종목 현금 행, 신용은 그 종목 융자 행 중 대출일이 가장 늦은 것(새로 생긴 것)
    const entryLot = e => e.credit ? lots.filter(l => l.code === e.code && l.kind === 'loan').sort((a, b) => String(b.loanDt).localeCompare(String(a.loanDt)))[0] : lots.find(l => l.key === e.code + ':cash');
    const entryHolding = e => lots.filter(l => l.code === e.code && (e.credit ? l.kind === 'loan' : l.kind === 'cash')).reduce((a, l) => a + l.qty, 0);
    async function handoff(e) {
        e.status = '체결완료'; save();
        if (!e.exitInput) { event(e, '청산', '청산 조건이 없어 진입만 하고 끝났습니다'); save(); return; }
        let lot = null;
        for (let i = 0; i < 6; i++) {
            await loadLots().catch(() => {}); lot = entryLot(e);
            if (lot && entryHolding(e) >= (e.qtyBefore || 0) + e.filled) break;
            await wait(2000);
        }
        if (!lot) { e.note += ' · 청산 감시를 만들지 못했습니다(잔고에 아직 없음). 직접 등록하세요'; event(e, '청산', '체결된 잔고를 찾지 못해 청산 감시를 만들지 못했습니다'); save(); return; }
        const key = lot.key;
        for (const w of state.watches) if (w.lotKey === key && w.qtyMode === 'pct' && w.baseQty > 0 && ALLOC.has(w.status)) w.baseQty += e.filled;
        try {
            const planLot = { ...lot, etf: !!(lot.etf ?? e.etf), sellPrice: e.avgFill || lot.sellPrice };
            const w = { id: crypto.randomBytes(6).toString('hex'), lotKey: lot.key, code: lot.code, name: lot.name, kind: lot.kind, loanDt: lot.loanDt, loanRaw: lot.loanRaw, maturity: lot.maturity, nxt: lot.nxt, etf: !!(lot.etf ?? e.etf),
                ...validate({ ...e.exitInput, until: e.exitInput.until || addMonth(today()) }, planLot, remainingFor(lot)), enabled: true, status: '감시중', createdAt: now(), trailFrom: now(), trailLast: 0, lastCheck: null, note: '', orders: [], log: [], fromEntry: e.id };
            event(w, '등록', `진입 체결(${e.filled}주 · 평균 ${won(e.avgFill)})로 자동 등록 · ${exitLabel(w)} · ${w.qtyMode === 'pct' ? pctLabel(w.qtyValue) : w.qtyValue + '주'} · ~${w.until}`);
            state.watches.push(w); e.handoffId = w.id; event(e, '청산', `청산 감시 건을 만들었습니다(${exitLabel(w)})`); save();
        } catch (error) { e.note += ' · 청산 감시를 만들지 못했습니다: ' + error.message; event(e, '청산', '청산 감시를 만들지 못했습니다: ' + error.message); save(); }
    }
    // 판정(step에서 매 틱): 시가 기준은 시가가 정해지는 순간 그날 한 번, 현재가 기준은 조건이 처음 맞는 순간 한 번
    async function entryStep(t, seg) {
        const { day, minutes } = kstParts(t);
        for (const e of state.entries) {
            if (e.status !== '진입 대기' || !e.enabled || running.has(e.id)) continue;
            if (!entryEnabled()) { e.lastCheck = { at: t, text: '진입 주문 off · 판정 안 함' }; continue; }
            if (e.base === 'nxtopen') { await nxtOpenStep(e, t, seg, day, minutes); continue; }
            if (!seg || (e.base !== 'open' && (!seg.ex || seg.id === 'HOLD'))) { e.lastCheck = { at: t, text: seg ? seg.label + ' · 판정 안 함' : '장 시작 전' }; continue; }
            if (e.base === 'open') {
                if (e.seen?.day !== day) e.seen = { day, pre: false, judged: false };
                if (e.seen.judged || minutes < 535) { if (!e.seen.judged) e.lastCheck = { at: t, text: `시가 대기 · ${day} 09:00 판정` }; continue; }
                const q = await quote(e.code, 'KRX'); if (!q.ok) continue;
                if (!(q.open > 0)) {
                    if (minutes >= 630) { e.seen.judged = true; event(e, '시가 없음', '10:30까지 시가가 정해지지 않아 오늘은 판정하지 않습니다'); e.lastCheck = { at: t, text: '시가 없음(거래정지 · VI 등)' }; await entryDayEnd(e, day); continue; }
                    e.seen.pre = true; e.lastCheck = { at: t, text: `시가 대기 · ${day} 09:00 판정` }; continue;
                }
                // 보류 시간대(08:50~09:00)에 시작한 판정은 주문 거래소가 없다. 09:00 경계에 시가가 먼저 읽혀도 다음 판정에서 낸다(2026-12-08).
                if (!seg.ex) { e.seen.pre = true; continue; }
                let ma = 0;
                if (ENTRY_MA[e.cmp] && e.seen.pre) {
                    const m = await entryMa(e.code, e.cmp);
                    if (!m.value) {
                        if (minutes >= 630) { e.seen.judged = true; event(e, '판정', `10:30까지 ${ENTRY_MA[e.cmp].label}을 계산하지 못해 오늘은 판정하지 않습니다(${m.reason})`); e.lastCheck = { at: t, text: '이평 없음 · 오늘은 판정 안 함' }; await entryDayEnd(e, day); continue; }
                        e.lastCheck = { at: t, text: `${ENTRY_MA[e.cmp].label} 대기 · ${m.reason}` }; continue;
                    }
                    ma = m.value;
                }
                const prevO = await prevFor(e, q);
                if (!prevO) { prevMissing(e, t, day); if (minutes >= 630) { e.seen.judged = true; event(e, '판정', '10:30까지 전일종가를 읽지 못해 오늘은 판정하지 않습니다'); await entryDayEnd(e, day); } continue; }
                e.seen.judged = true;
                const thr = entryThreshold(e, prevO, ma);
                if (!e.seen.pre) { event(e, '시가 놓침', `시가 ${won(q.open)}이 정해진 뒤에 감시를 시작해 오늘은 판정하지 않습니다(놓치면 그날 종료)`); e.lastCheck = { at: t, text: '시가 놓침 · 오늘은 판정 안 함' }; await entryDayEnd(e, day); continue; }
                const atLimit = !!(q.upper && q.open >= q.upper || q.lower && q.open <= q.lower);
                e.lastCheck = { at: t, ex: 'KRX', price: q.open, text: `KRX 시가 ${won(q.open)} ${ENTRY_OPS[e.op][0]} ${won(thr)} ${entryHit(e.op, q.open, thr) ? '→ 조건 맞음' : '→ 조건 밖'}` };
                event(e, '판정', e.lastCheck.text);
                if (atLimit) { event(e, '판정', `시가가 상한가 · 하한가라 진입하지 않습니다`); await entryDayEnd(e, day); continue; }
                if (entryHit(e.op, q.open, thr)) void fireEntry(e, q.open, seg, 'KRX', '조회', false, `KRX 시가 ${won(q.open)} ${ENTRY_OPS[e.op][0]} ${won(thr)}`);
                else await entryDayEnd(e, day);
                continue;
            }
            if (seg.auction) { e.lastCheck = { at: t, text: AUCTION_SKIP_TEXT(seg) }; continue; } // 단일가 시간에는 진입 판정 · 주문하지 않는다(2026-12-17)
            // 현재가 기준: 3초 간격(실시간 구독은 하지 않음 — 청산 감시의 호출 간격을 밀어내지 않게)
            if (t - (e.polledAt || 0) < 3000) continue; e.polledAt = t;
            if (etfOff(e, seg)) { e.lastCheck = { at: t, text: ETF_OFF_TEXT }; continue; }
            if (seg.ex === 'NXT' && !e.nxt) { e.lastCheck = { at: t, text: `NXT 비대상 · ${seg.id === 'NXT_PRE' ? '09:00' : '16:00'} KRX 대기` }; continue; }
            const randomEnd = seg.id === 'KRX' && openingRandomEnd(t), sources = [seg.ex]; if (seg.dual && !randomEnd && e.nxt) sources.push('NXT');
            const seen = []; let prevClose = 0, noExp = '';
            for (const ex of sources) {
                if (seg.auction) { const x = await expectedPrice(e.code, ex); if (x.ok && x.exp) { seen.push({ ex, price: x.exp, expected: true }); if (!prevClose) prevClose = await prevFor(e, await quote(e.code, 'KRX')); continue; } noExp = `${ex} 예상체결가 기준 · 아직 예상체결가 없음`; if (seg.id === 'KRX_CLOSE') continue; }
                const q = await quote(e.code, ex);
                if (randomEnd && !(q.ok && q.open > 0)) { noExp = 'KRX 시가 단일가 · 시가 결정 뒤 판정'; continue; }
                if (q.ok && q.cur && q.volume) seen.push({ ex, price: q.cur }); if (q.base && ex === 'KRX') prevClose = await prevFor(e, q);
            }
            if (!prevClose) prevClose = await prevFor(e, await quote(e.code, 'KRX'));
            if (seen.length && !prevClose) { prevMissing(e, t, day); continue; }
            if (!seen.length) { e.lastCheck = { at: t, text: noExp || `${seg.ex} 오늘 체결 없음` }; continue; }
            let ma = 0;
            if (ENTRY_MA[e.cmp]) { const m = await entryMa(e.code, e.cmp); if (!m.value) { e.lastCheck = { at: t, text: `${ENTRY_MA[e.cmp].label} 대기 · ${m.reason}` }; continue; } ma = m.value; }
            const thr = entryThreshold(e, prevClose, ma), pick = (e.op === 'le' || e.op === 'lt') ? seen.reduce((a, b) => b.price < a.price ? b : a) : seen.reduce((a, b) => b.price > a.price ? b : a);
            e.lastCheck = { at: t, ex: pick.ex, price: pick.price, text: seen.map(s => `${s.ex} ${won(s.price)}`).join(' · ') + ` ${ENTRY_OPS[e.op][0]} ${won(thr)} ${entryHit(e.op, pick.price, thr) ? '→ 조건 맞음' : ''}`.trim() };
            if (!state.halted && entryHit(e.op, pick.price, thr)) void fireEntry(e, pick.price, seg, pick.ex, '조회', !!pick.expected, `${pick.ex} ${pick.expected ? '예상체결가' : '체결가'} ${won(pick.price)} ${ENTRY_OPS[e.op][0]} ${won(thr)}`);
        }
    }
    // NXT 시가 판정(2026-12-08, 측정 중): KRX 시가처럼 시가(open_pric)만 신호로 쓴다. 거래량은 시가 전에도 있을 수 있어 보지 않는다.
    // 07:50~08:00의 시가를 적어 두고(전날 값이 남아 있을 수 있다), 시가가 한 번 0이 된 뒤 생기거나 적어 둔 값과 달라지면 08:00~08:50에 한 번 판정한다.
    // 놓침 · 시가 없음 · 조건 밖 처리는 KRX 시가와 같다.
    // rc 0인데 값이 모두 빈 응답(2026-12-08 07:53:14)은 0이 아니라 '못 읽음'이다. 비워짐으로 치면 전날 값 보호가 풀린다.
    async function nxtOpenStep(e, t, seg, day, minutes) {
        const waiting = () => { e.lastCheck = { at: t, text: `NXT 시가 대기 · ${day} 08:00 판정` }; };
        if (!nxtOpenEnabled()) { e.lastCheck = { at: t, text: 'NXT 시가 진입 off · 판정 안 함' }; return; }
        if (e.seen?.day !== day) e.seen = { day, pre: false, judged: false };
        if (e.seen.judged) return;
        if (minutes < 470) return waiting();
        if (minutes < 480) {
            const q = await quote(e.code, 'NXT'); if (q.ok && !q.blank) { e.seen.pre = true; e.seen.before = q.open; if (!(q.open > 0)) e.seen.cleared = true; }
            return waiting();
        }
        if (minutes >= 530) {
            e.seen.judged = true; event(e, '시가 없음', 'NXT 프리마켓(08:00~08:50)에 시가가 없어 오늘은 판정하지 않습니다');
            e.lastCheck = { at: t, text: 'NXT 시가 없음 · 오늘은 판정 안 함' }; return entryDayEnd(e, day);
        }
        if (seg?.id !== 'NXT_PRE') return;
        const q = await quote(e.code, 'NXT'); if (!q.ok || q.blank) return;
        if (!(q.open > 0)) { e.seen.cleared = true; return waiting(); }
        // 감시 전부터 본 값이 있는데 지워진 적도 달라진 적도 없으면 전날 값이다.
        if (e.seen.pre && !e.seen.cleared && q.open === e.seen.before) return waiting();
        e.seen.judged = true;
        if (!e.seen.pre) { event(e, '시가 놓침', `NXT 시가 ${won(q.open)}이 정해진 뒤에 감시를 시작해 오늘은 판정하지 않습니다(놓치면 그날 종료)`); e.lastCheck = { at: t, text: '시가 놓침 · 오늘은 판정 안 함' }; return entryDayEnd(e, day); }
        const prev = await prevFor(e, await quote(e.code, 'KRX')); if (!prev) { e.seen.judged = false; prevMissing(e, t, day); return; }
        let ma = 0;
        if (ENTRY_MA[e.cmp]) { const m = await entryMa(e.code, e.cmp); if (!m.value) { e.seen.judged = false; e.lastCheck = { at: t, text: `${ENTRY_MA[e.cmp].label} 대기 · ${m.reason}` }; return; } ma = m.value; }
        const thr = entryThreshold(e, prev, ma), hit = entryHit(e.op, q.open, thr);
        e.lastCheck = { at: t, ex: 'NXT', price: q.open, text: `NXT 시가 ${won(q.open)} ${ENTRY_OPS[e.op][0]} ${won(thr)} ${hit ? '→ 조건 맞음' : '→ 조건 밖'}` };
        event(e, '판정', e.lastCheck.text);
        if (q.upper && q.open >= q.upper || q.lower && q.open <= q.lower) { event(e, '판정', '시가가 상한가 · 하한가라 진입하지 않습니다'); return entryDayEnd(e, day); }
        if (hit) void fireEntry(e, q.open, seg, 'NXT', '조회', false, `NXT 시가 ${won(q.open)} ${ENTRY_OPS[e.op][0]} ${won(thr)}`);
        else await entryDayEnd(e, day);
    }
    // 시가 건이 그날 조건 밖이면: 유효기간이 남았으면 다음 거래일에 다시, 마지막 날이면 만료
    async function entryDayEnd(e, day) { if (day >= e.until) { e.status = '만료'; e.enabled = false; e.note = e.lastCheck?.text || ''; event(e, '만료', `진입 유효기간(${e.until}) 종료 · ${e.note}`); } save(); }
    function expireEntries(t) {
        const { day, minutes } = kstParts(t); let dirty = false;
        for (const e of state.entries) if (['진입 대기', '중지'].includes(e.status) && (day > e.until || day === e.until && minutes >= 1200)) { e.status = '만료'; e.enabled = false; event(e, '만료', `진입 유효기간(${e.until}) 종료`); dirty = true; }
        if (dirty) save();
    }
    // 서버 재시작: 주문 전 "진입 중"에서 멈춘 건은 다시 발동하지 않고 확인 필요로, 주문이 나간 건은 추적을 이어 간다
    for (const e of state.entries) if (e.status === '진입 중' && !(e.orders || []).some(o => o.ordNos?.length)) { e.status = '확인 필요'; e.enabled = false; event(e, '재시작', '주문 전에 서버가 멈췄습니다. 영웅문에서 주문 여부를 확인하세요.'); }
    function resumeEntries() { for (const e of state.entries) if (e.status === '진입 중' && !running.has(e.id)) { running.add(e.id); event(e, '재시작', '서버 재시작 뒤 체결 추적을 이어 갑니다'); trackEntry(e).catch(x => log(NAME + ' 진입 추적 오류: ' + x)).finally(() => running.delete(e.id)); } }

    function resumeTracking() { for (const w of state.watches) if (ACTIVE.has(w.status) && w.status !== '발동' && !running.has(w.id)) { running.add(w.id); event(w, '재시작', '서버 재시작 뒤 체결 추적을 이어 갑니다'); track(w).catch(e => log(NAME + ' 추적 오류: ' + e)).finally(() => running.delete(w.id)); } }
    function start() { if (timer) return; resumeTracking(); resumeEntries(); loadAccount().catch(() => {}); timer = setInterval(() => void step(), tickMs); timer.unref?.(); }
    function stop() { clearInterval(timer); timer = null; }

    function mount(app, { allowed }) {
        const guard = (req, res, next) => allowed(req) ? next() : res.status(403).json({ error: `${NAME}는 관리자 계정만 쓸 수 있습니다` });
        const send = (res, fn) => Promise.resolve().then(fn).then(v => res.set('Cache-Control', 'no-store').json(v ?? { ok: true }))
            .catch(error => res.status(error.status || 502).set('Cache-Control', 'no-store').json({ error: error.status ? error.message : '키움 조회에 실패했습니다: ' + (error.message || error) }));
        // 현물은 대주창(주문창) 토큰이 그대로 통하도록 대주 경로 아래(/api/short-stoploss/spot)
        const base = spot ? '/api/short-stoploss/spot' : '/api/short-stoploss';
        app.get(base + '/state', guard, (req, res) => send(res, async () => { await loadAccount().catch(() => {}); if (!lotsAt) await loadLots(); return snapshot(); }));
        app.post(base + '/refresh', guard, (req, res) => send(res, async () => { await loadLots(); return snapshot(); }));
        app.post(base + '/watches', guard, (req, res) => send(res, () => create(req.body || {})));
        app.put(base + '/watches/:id', guard, (req, res) => send(res, () => update(req.params.id, req.body || {})));
        app.post(base + '/watches/:id/enabled', guard, (req, res) => send(res, () => setEnabled(req.params.id, !!req.body?.enabled)));
        app.delete(base + '/watches/:id', guard, (req, res) => send(res, () => { remove(req.params.id); return { ok: true }; }));
        app.get(base + '/watches/:id/log', guard, (req, res) => send(res, () => history(req.params.id)));
        app.post(base + '/watch-all', guard, (req, res) => send(res, () => setAll(!!req.body?.enabled)));
        app.post(base + '/resume', guard, (req, res) => send(res, () => resume()));
        if (spot) app.get(base + '/entry-quote', guard, (req, res) => send(res, () => entryQuote(req.query.code, req.query.cmp)));
        app.get(base + '/trail-preview', guard, (req, res) => send(res, () => trailPreview(String(req.query.code || ''), req.query.min, req.query.ma)));
        app.post(base + '/adjust-until', guard, (req, res) => send(res, () => adjustUntil(String(req.body?.until || ''), { today: today(), maturity: String(req.body?.maturity || ''), openDate, label: spot ? '융자 만기일' : '대주 만기일' })));
    }
    async function ensure() { await loadAccount().catch(() => {}); if (!lotsAt) await loadLots(); }
    return { start, stop, step, mount, ensure, snapshot, create, update, setEnabled, setAll, remove, history, resume, loadLots, trailPreview, entryQuote, _state: () => state };
}

module.exports = { createShortStopLoss, tick, addTicks, subTicks, floorTick, ceilTick, minuteBars, chaseCap, chaseFloor, repriceFor, repriceDown, segmentAt, openingRandomEnd, adjustUntil, addMonth };
