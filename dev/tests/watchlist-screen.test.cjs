'use strict';
// 관심종목 카드(2026-12-23): 5 · 10 · 20일선 정배열 + 최근 N일 신고가 종목만 보여 준다. 판정 · 일봉 호출 수 · 장중/휴장 시계를 확인한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const rankEtf = require('../../rank-etf');
const { createWatchlistScreen, evaluate, parseDays } = require('../../watchlist-screen');
const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8').replace(/\r\n/g, '\n');
const quiet = { log() {}, warn() {}, error() {} };

const bar = (close, high = close + 1, vol = 1000) => ({ close, high, vol });
const trend = (from, step, count) => Array.from({ length: count }, (_, i) => bar(from + step * i));

test('판정: 정배열은 5 > 10 > 20일선이 모두 엄격히 클 때만', () => {
    const live = { close: 126, high: 130, vol: 5000 };
    assert.equal(evaluate({ bars: trend(100, 1, 25), live, days: 10, liveSession: true }).pass, true);
    assert.equal(evaluate({ bars: trend(125, -1, 25), live: { close: 99, high: 130, vol: 5000 }, days: 10, liveSession: true }).aligned, false, '내리는 추세는 정배열이 아니다');
    const flat = Array.from({ length: 25 }, () => bar(100, 100));
    assert.equal(evaluate({ bars: flat, live: { close: 100, high: 101, vol: 1 }, days: 10, liveSession: true }).aligned, false, '선이 모두 같으면 정배열이 아니다');
});

test('판정: 신고가는 오늘 고가가 직전 N거래일 최고 고가를 넘어야 하고 같으면 제외한다', () => {
    const bars = trend(100, 1, 25); // 마지막 봉 종가 124 · 고가 125
    assert.equal(evaluate({ bars, live: { close: 125, high: 125, vol: 1 }, days: 10, liveSession: true }).newHigh, false, '같은 값은 갱신이 아니다');
    assert.equal(evaluate({ bars, live: { close: 125, high: 126, vol: 1 }, days: 10, liveSession: true }).newHigh, true);
    // 직전 N일 밖의 높은 고가는 N을 키워야 보인다
    const spike = trend(100, 1, 25); spike[2] = bar(102, 140);
    const live = { close: 126, high: 130, vol: 1 };
    assert.equal(evaluate({ bars: spike, live, days: 10, liveSession: true }).newHigh, true, '10일 안에서는 신고가');
    assert.equal(evaluate({ bars: spike, live, days: 20, liveSession: true }).newHigh, true, '20일 앞(인덱스 2)은 직전 20일 밖');
    assert.equal(evaluate({ bars: spike, live, days: 24, liveSession: true }).newHigh, false, '직전 24일에는 140이 들어온다');
    assert.equal(evaluate({ bars: spike, live, days: 240, liveSession: true }).newHigh, false, '상장 후 25봉뿐이면 있는 기간만 비교한다');
});

test('판정: 일봉이 20개 미만이면 뺀다', () => {
    const result = evaluate({ bars: trend(100, 1, 18), live: { close: 126, high: 130, vol: 1 }, days: 10, liveSession: true });
    assert.equal(result.pass, false); assert.equal(result.reason, 'short');
});

test('시계: 장중에는 오늘 봉을 붙이고, 휴장 · 장 시작 전에는 붙이지 않는다(저장된 마지막 날이 가장 최근 봉)', () => {
    const bars = trend(100, 1, 25); // 마지막 봉 종가 124 · 고가 125 · 거래량 1000
    const today = { close: 126, high: 130, vol: 5000 };
    assert.equal(evaluate({ bars, live: today, days: 10, liveSession: true }).high, 130, '장중: 오늘 고가를 쓴다');
    const closed = evaluate({ bars, live: today, days: 10, liveSession: false });
    assert.equal(closed.high, 125, '휴장: 오늘 시세를 무시하고 마지막 저장 봉이 현재 봉');
    assert.equal(closed.bars, 25);
    assert.equal(closed.newHigh, true, '마지막 저장 봉 고가(125)가 직전 10일 최고 고가(124)보다 높다');
});

test('시계: 휴장일에는 마지막 저장 봉 자체의 신고가를 본다', () => {
    const bars = trend(100, 1, 25);
    const result = evaluate({ bars, live: { close: 124, high: 125, vol: 1000 }, days: 10, liveSession: false });
    assert.equal(result.newHigh, true, '마지막 봉 고가 125 > 직전 10일 최고 고가 124');
    assert.equal(result.bars, 25, '같은 날이 두 번 들어가지 않는다');
});

test('시계: 달력을 모르면(null) 저장된 마지막 날과 종가 · 거래량이 같을 때만 같은 날로 본다', () => {
    const bars = trend(100, 1, 25);
    assert.equal(evaluate({ bars, live: { close: 124, high: 125, vol: 1000 }, days: 10, liveSession: null }).bars, 25);
    assert.equal(evaluate({ bars, live: { close: 126, high: 130, vol: 5000 }, days: 10, liveSession: null }).bars, 26);
});

test('시계: 장중인데 오늘 시세를 못 받았으면 판정하지 않는다(어제 값으로 잘못 통과시키지 않는다)', () => {
    assert.equal(evaluate({ bars: trend(100, 1, 25), live: null, days: 10, liveSession: true }).reason, 'no-live');
    // 장 시작 직후 거래량 0인 종목은 어제 봉으로 판정하면 어제 전고 돌파 종목이 그대로 통과한다(2026-12-28 실제 증상).
    const yesterdayBreakout = trend(100, 1, 25);
    assert.equal(evaluate({ bars: yesterdayBreakout, live: null, days: 10, liveSession: false }).pass, true, '전제: 이 일봉은 어제 기준으로 전고 돌파다');
    const untraded = evaluate({ bars: yesterdayBreakout, live: { close: 124, high: 125, vol: 0 }, days: 10, liveSession: true });
    assert.equal(untraded.pass, false, '거래 전(거래량 0)이면 어제 값으로 통과시키지 않는다');
    assert.equal(untraded.reason, 'no-live');
});

test('기간 선택은 5 · 10 · 20 · 60 · 120 · 240만 받고 나머지는 기본 10', () => {
    for (const days of [5, 10, 20, 60, 120, 240]) assert.equal(parseDays(String(days)), days);
    for (const bad of [undefined, '', '7', '1000', 'abc', '-10']) assert.equal(parseDays(bad), 10);
});

function dailyRows(closes, endDt = '20261221') {
    // 거래일 달력은 중요하지 않다: 끝 날짜부터 하루씩 거슬러 올라가는 최신순 행
    const rows = [], end = Date.parse(`${endDt.slice(0, 4)}-${endDt.slice(4, 6)}-${endDt.slice(6)}T00:00:00Z`);
    closes.slice().reverse().forEach((close, i) => {
        const dt = new Date(end - i * 86400000).toISOString().slice(0, 10).replaceAll('-', '');
        rows.push({ dt, cur_prc: String(close), high_pric: String(close + 1), open_pric: String(close - 1), trde_qty: '1000' }); // 시가는 종가보다 1 낮은 양봉(일봉 양봉 조건 2026-12-30)
    });
    return rows;
}

test('일봉 읽기: 종목당 하루 한 번만 부르고, 같은 날 다시 읽거나 기간을 바꿔도 키움을 부르지 않는다', async () => {
    let clock = Date.parse('2026-12-22T10:00:00+09:00');
    const calls = [];
    const http = { post: async (url, body, { headers }) => { calls.push({ api: headers['api-id'], body }); return { data: { return_code: 0, stk_dt_pole_chart_qry: dailyRows(Array.from({ length: 300 }, (_, i) => 100 + i)) }, headers: {} }; } };
    const screen = createWatchlistScreen({ http, now: () => clock, gapMs: 0 });
    const first = await screen.read(['000001', '000002', '000001'], 'token');
    assert.equal(calls.length, 2); assert.equal(first.network, 2); assert.equal(first.pending, 0);
    assert.ok(calls.every(call => call.api === 'ka10081' && call.body.stk_cd.endsWith('_AL') && call.body.upd_stkpc_tp === '1' && call.body.base_dt === '20261221'), '다른 화면과 같은 키 · 어제까지');
    const second = await screen.read(['000001', '000002'], 'token');
    assert.equal(calls.length, 2, '같은 날 두 번째는 호출 0'); assert.equal(second.network, 0);
    assert.equal(first.bars.get('000001').length, 300, '240일 신고가와 20일선에 필요한 봉이 한 번에 온다');
    clock = Date.parse('2026-12-23T10:00:00+09:00');
    await screen.read(['000001'], 'token');
    assert.equal(calls.length, 3, '다음 날에는 다시 한 번');
    assert.equal(calls.at(-1).body.base_dt, '20261222');
});

test('일봉 읽기: 실패한 종목은 1분 동안 다시 부르지 않고, 성공한 종목은 그대로 돌려준다', async () => {
    let clock = Date.parse('2026-12-22T10:00:00+09:00'), calls = 0;
    const http = { post: async (url, body) => { calls++; if (body.stk_cd.startsWith('000002')) throw new Error('timeout'); return { data: { return_code: 0, stk_dt_pole_chart_qry: dailyRows([100, 101]) }, headers: {} }; } };
    const screen = createWatchlistScreen({ http, now: () => clock, gapMs: 0, log: () => {} });
    const first = await screen.read(['000001', '000002'], 't');
    assert.equal(first.bars.size, 1); assert.equal(first.pending, 1); assert.equal(first.failed, 1);
    await screen.read(['000001', '000002'], 't'); assert.equal(calls, 2, '1분 안에는 재시도 없음');
    clock += 61000; await screen.read(['000002'], 't'); assert.equal(calls, 3, '1분 뒤 재시도');
});


test('일봉 양봉(2026-12-30): 오늘 봉이 양봉(종가 ≥ 시가, 보합 포함)이어야 신고가 · 정배열 종목이 잡힌다 — 음봉만 안 잡고, 시가를 모르면 막지 않는다', () => {
    const bars = trend(100, 1, 25), cond = { days: 10, liveSession: true };
    const up = evaluate({ bars, live: { close: 126, high: 130, vol: 1, open: 120 }, ...cond });
    assert.equal(up.pass, true, '양봉(종가 126 > 시가 120)은 통과'); assert.equal(up.bullish, true);
    const down = evaluate({ bars, live: { close: 126, high: 130, vol: 1, open: 128 }, ...cond });
    assert.equal(down.newHigh, true, '고가는 여전히 신고가'); assert.equal(down.aligned, true); assert.equal(down.bullish, false); assert.equal(down.pass, false, '음봉(종가 126 < 시가 128)은 양봉 조건에 걸려 안 잡힌다'); 
    assert.equal(evaluate({ bars, live: { close: 126, high: 130, vol: 1, open: 126 }, ...cond }).pass, true, '시가와 같은 종가(보합봉)는 통과');
    assert.equal(evaluate({ bars, live: { close: 126, high: 130, vol: 1 }, ...cond }).pass, true, '시가를 모르면(0 · 없음) 양봉 조건으로 막지 않는다');
});

test('일봉 양봉(2026-12-30): 일봉 읽기가 시가(open_pric)를 봉에 실어 준다', async () => {
    const http = { post: async () => ({ data: { return_code: 0, stk_dt_pole_chart_qry: dailyRows([100, 101, 102]).map(row => ({ ...row, open_pric: '+99' })) }, headers: {} }) };
    const screen = createWatchlistScreen({ http, now: () => Date.parse('2026-12-22T10:00:00+09:00'), gapMs: 0 });
    const out = await screen.read(['000001'], 't');
    assert.deepEqual(out.bars.get('000001').map(bar => bar.open), [99, 99, 99]);
});

// ---- 서버 핸들러(소스를 잘라 시험, rank-speed.test.cjs와 같은 방식) ----
// 서버의 저장 키 함수를 그대로 쓴다(거래대금 돌파 모드는 키가 따로다)
const snapshotKey = new Function(source.slice(source.indexOf('const watchlistSnapshotKey ='), source.indexOf('\n', source.indexOf('const watchlistSnapshotKey =')) + 1) + 'return watchlistSnapshotKey;')();
function buildHandler({ nowText, openDate, closes, minutes = null, candle = '3', extraGroup = [], caughtDir = null }) {
    const from = source.indexOf('async function watchlistRankHandler');
    const code = source.slice(from, source.indexOf("app.get('/api/watchlist_rank'", from));
    const fixed = Date.parse(nowText);
    class FixedDate extends Date { static now() { return fixed; } }
    const calls = { ka10081: [], ka10095: [], ka10100: [], ka10007: [], ka01301: 0 };
    const group = ['000001', '000002', '000003', '000004', '000005', ...extraGroup];
    const names = { '000001': '정배열신고', '000002': '정배열눌림', '000003': '하락추세', '000004': 'KODEX 반도체', '000005': '신규상장', BLANK: 'BLANK' };
    const lives = { // 현재가 · 고가
        '000001': { cur: 126, high: 130 }, '000002': { cur: 125, high: 125 }, '000003': { cur: 99, high: 130 }, '000004': { cur: 126, high: 130 }, '000005': { cur: 126, high: 130 }, BLANK: { cur: 0, high: 0 } };
    const axios = { post: async (url, body, { headers }) => {
        const api = headers['api-id'];
        if (api === 'ka01301') { calls.ka01301++; return { data: { return_code: 0, nofj: group.map(code => ({ stk_cd: code + '_AL' })) } }; }
        if (api === 'ka10095') { calls.ka10095.push(body.stk_cd.split('|')); return { data: { atn_stk_infr: body.stk_cd.split('|').map(code => ({ stk_cd: code, stk_nm: names[code.slice(0, 6)], cur_prc: '+' + lives[code.slice(0, 6)].cur, high_pric: '+' + lives[code.slice(0, 6)].high, ...(lives[code.slice(0, 6)].open ? { open_pric: '-' + lives[code.slice(0, 6)].open } : {}), trde_qty: '5000', trde_prica: String(1000 + Number(code.slice(5, 6))), flu_rt: '+1.5', cntr_str: '120.5', mac: '3456' })) } }; }
        if (api === 'ka10007') { calls.ka10007.push(body.stk_cd); return { data: { return_code: 0 } }; }
        if (api === 'ka10100') { calls.ka10100.push(body.stk_cd); return { data: { return_code: 0, marketCode: '0', name: names[body.stk_cd] } }; }
        throw new Error('예상하지 못한 호출 ' + api);
    } };
    const dailyHttp = { post: async (url, body) => { const code = body.stk_cd.slice(0, 6); calls.ka10081.push(code); return { data: { return_code: 0, stk_dt_pole_chart_qry: dailyRows(closes[code]) }, headers: {} }; } };
    const watchlistScreen = createWatchlistScreen({ http: dailyHttp, now: () => fixed, gapMs: 0 });
    const programCalls = [], ticks = [], touched = [], hidden = [], marketCache = {}, snapshots = [], pastCalls = [], breakoutState = { date: '', rev: 0, candle, params: {}, live: new Map(), members: new Map(), manual: [], manualDay: '', alerts: require('../../new-alert').createBoard(() => { breakoutState.rev++; }) };
    const handler = new Function('process', 'getAccessToken', 'axios', 'fileLog', 'marketCache', 'resolveKiwoomMarketType', 'addConcentrationRates', 'rejectMainKiwoomToken', 'rankEtf', 'console', 'programNetBuy', 'stockThemes', 'tradingSession', 'watchlistScreen', 'watchlistBreakoutSeen', 'Date', 'breakoutState', 'watchlistPastDay', 'watchlistPastResult', 'watchlistSnapshots', 'watchlistSnapshotKey', 'watchlistMinutes', 'readSettingsFile', 'tradeState', 'breakoutParamsChanged', 'isStockCode', 'watchlistCaught',
        code + '\nreturn watchlistRankHandler;')({ env: { KIWOOM_APPKEY: 'k', KIWOOM_SECRETKEY: 's' } }, async () => 't', axios, () => {}, marketCache, () => 'K',
        async items => ({ items: items.map(item => ({ ...item, concentration_rate: 7 })) }), () => {}, rankEtf, quiet,
        { read: async (codes, token, suffix) => { programCalls.push({ codes, suffix }); return new Map(codes.map(code => [code, 4321])); } },
        { attach: items => items.map(item => ({ ...item, theme: '반도체' })) }, { openDate }, watchlistScreen, new Map(), FixedDate,
        breakoutState, value => (/^\d{8}$/.test(String(value || '').replaceAll('-', '')) && String(value).replaceAll('-', '') < '20261201' ? String(value).replaceAll('-', '') : ''), async args => { pastCalls.push(args); return { success: true, items: [] }; },
        { save: (day, key, payload) => { snapshots.push({ day, key, payload }); return true; } }, snapshotKey,
        minutes || { recordTicks: (day, minute, items) => { ticks.push({ day, minute, items }); return items.length; }, touchMembers: (day, codes) => { touched.push({ day, codes }); } }, () => ({ watchlistCustom: { hidden } }), require('../../quote-trade').tradeState,
        new Function('breakoutState', source.slice(source.indexOf('function breakoutParamsChanged'), source.indexOf('const breakoutChart = (() => {')) + 'return breakoutParamsChanged;')(breakoutState), require('../../market-cache-store').isStockCode,
        require('../../watchlist-caught').createWatchlistCaught({ directory: caughtDir || require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'caught-')), now: () => fixed }));
    const run = async (query = {}) => { let out, status = 200; await handler({ query: { grp_id: '074', etf: '0', ...query } }, { on() { return this; }, status(code) { status = code; return this; }, json: value => { out = value; } }); assert.equal(status, 200, JSON.stringify(out)); return out; };
    return { run, calls, programCalls, lives, snapshots, pastCalls, breakoutState, ticks, hidden, touched };
}
const closesFor = () => ({ '000001': Array.from({ length: 30 }, (_, i) => 90 + i), '000002': Array.from({ length: 30 }, (_, i) => 90 + i), '000003': Array.from({ length: 30 }, (_, i) => 130 - i),
    '000004': Array.from({ length: 30 }, (_, i) => 90 + i), '000005': Array.from({ length: 10 }, (_, i) => 100 + i) });

test('핸들러(장중): 오늘 잡혔다가 정배열이 깨진 종목은 맨 아래에 dropped로 남고, 서버를 다시 켜도 그대로이며 먼저 돌파한 순서도 지킨다', async () => {
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caught-restart-'));
    const closes = closesFor();
    const first = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes, caughtDir: dir });
    const before = await first.run({ high_days: '10' });
    assert.deepEqual(before.items.map(item => item.stk_cd).sort(), ['000001', '000002']);
    assert.ok(before.items.every(item => !item.dropped));
    const order = before.items.map(item => item.stk_cd);
    // 000002가 크게 밀려 5일선이 10일선 아래로 내려간다(오늘 고가는 그대로라 신고가 조건은 그대로)
    Object.assign(first.lives['000002'], { cur: 80, high: 125 });
    const after = await first.run({ high_days: '10' });
    assert.deepEqual(after.items.map(item => item.stk_cd), ['000001', '000002'], '빠진 종목은 맨 아래');
    assert.deepEqual(after.items.map(item => !!item.dropped), [false, true]);
    assert.equal(after.meta.matched, 1); assert.equal(after.meta.dropped, 1);
    assert.deepEqual(after.items.map(item => item.rank), [1, 2]);
    assert.equal(after.alerts.includes('000002'), false, '빠진 종목은 새로 잡힌 종목 깜박임에 넣지 않는다');
    assert.ok(fs.existsSync(path.join(dir, '20261222.json')), '오늘 파일이 남는다');
    // 서버 재시작(메모리 비움) 뒤에도 같은 표 · 같은 순서
    const second = buildHandler({ nowText: '2026-12-22T10:05:00+09:00', openDate: () => true, closes, caughtDir: dir });
    Object.assign(second.lives['000002'], { cur: 80, high: 125 });
    const restarted = await second.run({ high_days: '10' });
    assert.deepEqual(restarted.items.map(item => [item.stk_cd, !!item.dropped]), [['000001', false], ['000002', true]]);
    assert.equal(restarted.items[1].breakout_at, after.items[1].breakout_at, '먼저 돌파한 시각을 파일에서 되살린다');
    assert.equal(order.length, 2);
    // 다시 통과하면 dropped가 풀린다
    Object.assign(second.lives['000002'], { cur: 126, high: 130 });
    const back = await second.run({ high_days: '10' });
    assert.ok(back.items.every(item => !item.dropped)); assert.equal(back.meta.dropped, 0);
    // 다음 거래일에는 어제 잡힌 종목이 붙지 않는다
    const nextDay = buildHandler({ nowText: '2026-12-23T10:00:00+09:00', openDate: () => true, closes, caughtDir: dir });
    Object.assign(nextDay.lives['000002'], { cur: 80, high: 125 });
    const next = await nextDay.run({ high_days: '10' });
    assert.ok(next.items.every(item => !item.dropped), '다음 날은 비어 시작');
    assert.ok(fs.existsSync(path.join(dir, '20261223.json')) && !fs.existsSync(path.join(dir, '20261222.json')), '새 날 첫 기록 때 어제 파일을 지운다');
});

test('핸들러(장중): 조건을 통과한 종목만, 거래대금 상위 표와 같은 칸으로 · 일봉은 종목당 한 번', async () => {
    // 일봉은 90 … 119로 오르고(마지막 고가 120). 오늘 고가: 신고가종목 130 · 눌림종목 125(둘 다 120보다 높음) · 하락추세 종목은 이평이 역배열
    const closes = closesFor();
    const { run, calls, programCalls } = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes });
    const result = await run({ high_days: '10' });
    assert.equal(result.success, true);
    assert.deepEqual(result.items.map(item => item.stk_cd).sort(), ['000001', '000002'], '하락추세 · ETF · 신규상장(일봉 20개 미만)은 빠진다');
    assert.deepEqual(calls.ka10081.slice().sort(), ['000001', '000002', '000003', '000005'], 'ETF는 일봉을 부르기 전에 걸러진다');
    const first = result.items[0];
    for (const field of ['rank', 'mkt_type', 'stk_nm', 'fluc_rt', 'cntr_str', 'prm_netprps_amt', 'trde_amt', 'mkt_cap', 'theme']) assert.ok(first[field] !== undefined && first[field] !== null, `${field} 칸`);
    assert.deepEqual(result.items.map(item => item.rank), [1, 2]);
    assert.ok(result.items[0].trde_amt >= result.items[1].trde_amt, '같은 조회에서 처음 본 종목은 거래대금 큰 순서');
    assert.deepEqual(programCalls.map(call => call.codes.slice().sort()), [['000001', '000002']], '프로그램(ka90008)은 통과 종목에만');
    assert.equal(programCalls[0].suffix, '_AL');
    assert.equal(result.meta.group_count, 4); assert.equal(result.meta.matched, 2); assert.equal(result.meta.live_session, true);
    assert.equal(calls.ka10095.length, 1, '시세는 그룹 전체를 ka10095 한 번으로');

    const before = calls.ka10081.length;
    for (const high_days of ['5', '20', '60', '120', '240', '10']) await run({ high_days });
    assert.equal(calls.ka10081.length, before, '기간(N)을 바꾸거나 다시 조회해도 일봉 호출은 늘지 않는다');
    assert.equal(calls.ka10095.length, 7, '그룹 시세 조회만 조회 횟수만큼');
    assert.equal(calls.ka10100.length, 5, '시장구분은 처음 한 번만');
});

test('핸들러(장중): 오늘 일봉이 양봉(현재가 ≥ 시가, 보합 포함)이어야 표에 나온다 — 음봉은 신고가 · 정배열이어도 안 나온다(2026-12-30)', async () => {
    const closes = closesFor();
    const base = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes });
    assert.ok((await base.run({ high_days: '10' })).items.some(item => item.stk_cd === '000001'), '시가를 모르면(응답에 open_pric 없음) 예전처럼 잡힌다');
    const up = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes });
    up.lives['000001'].open = 120; // 양봉
    assert.ok((await up.run({ high_days: '10' })).items.some(item => item.stk_cd === '000001'), '양봉은 잡힌다');
    const down = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes });
    down.lives['000001'].open = 128; // 현재가 126 < 시가 128 = 음봉
    const out = await down.run({ high_days: '10' });
    assert.ok(!out.items.some(item => item.stk_cd === '000001'), '음봉은 안 나온다');
    const flat = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes });
    flat.lives['000001'].open = 126; // 현재가 126 = 시가 126 = 보합(양봉 아님)
    assert.ok((await flat.run({ high_days: '10' })).items.some(item => item.stk_cd === '000001'), '보합봉은 나온다');
    assert.equal(out.items.length, (await base.run({ high_days: '10' })).items.length - 1, '그 종목 하나만 빠지고 다른 종목은 그대로');
});

test('핸들러(장중): N을 키우면 더 긴 고점을 넘어야 해서 종목이 줄 수 있다', async () => {
    const closes = closesFor();
    closes['000001'][5] = 140; // 25봉 전쯤 높은 종가 → 10일에서는 통과, 240일에서는 탈락
    const { run } = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes });
    assert.ok((await run({ high_days: '10' })).items.some(item => item.stk_cd === '000001'));
    assert.ok(!(await run({ high_days: '240' })).items.some(item => item.stk_cd === '000001'));
});

test('핸들러(휴장일 시계): 오늘 시세를 붙이지 않아 같은 날이 두 번 들어가지 않는다', async () => {
    // 토요일. 저장된 일봉 마지막 날이 가장 최근 봉이다. 일봉 마지막 봉 고가 120 > 직전 10일 고가(119)이므로 신고가, 이평도 정배열.
    const closes = closesFor();
    const { run, calls } = buildHandler({ nowText: '2026-12-26T11:00:00+09:00', openDate: () => false, closes });
    const result = await run({ high_days: '10' });
    assert.equal(result.meta.live_session, false);
    assert.deepEqual(result.items.map(item => item.stk_cd).sort(), ['000001', '000002'], '시세의 고가(130)가 아니라 마지막 일봉으로 판정');
    assert.equal(calls.ka10081.length, 4);
});

test('핸들러(장 시작 전 시계): 거래일 07:30에는 어제 봉이 현재 봉이고 ka10095를 오늘 봉으로 쓰지 않는다', async () => {
    const { run } = buildHandler({ nowText: '2026-12-22T07:30:00+09:00', openDate: () => true, closes: closesFor() });
    assert.equal((await run()).meta.live_session, false);
});

test('핸들러: 일봉을 다 받지 못한 종목은 대기로 알린다', async () => {
    const closes = closesFor(); delete closes['000002'];
    const { run } = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes });
    const result = await run();
    assert.equal(result.meta.history_pending, 1);
    assert.deepEqual(result.items.map(item => item.stk_cd), ['000001']);
});

test('핸들러: 순위는 전고돌파를 처음 본 순서이고, 뒤에 돌파한 종목이 다시 조회돼도 앞으로 가지 않는다', async () => {
    let t = Date.parse('2026-12-22T10:00:00+09:00');
    const { run, lives } = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes: closesFor() });
    lives['000001'].high = 120; lives['000001'].cur = 119; // 아직 돌파 전(직전 10일 최고 고가 120과 같음)
    assert.deepEqual((await run()).items.map(item => item.stk_cd), ['000002']);
    lives['000001'].high = 130; lives['000001'].cur = 126; // 나중에 돌파
    const second = await run();
    assert.deepEqual(second.items.map(item => item.stk_cd), ['000002', '000001'], '먼저 돌파한 종목이 위(거래대금은 000001이 더 작아도 무관)');
    assert.ok(second.items.every(item => item.breakout_at));
});

test('핸들러(장중 · 장 종료 뒤): 조회한 표는 그날 저장본으로 남고 멀티 차트용 상태에도 들어간다. 휴장일 · 장 시작 전에는 저장하지 않는다', async () => {
    const closes = closesFor();
    for (const [nowText, day] of [['2026-12-22T10:00:00+09:00', '20261222'], ['2026-12-22T20:30:00+09:00', '20261222']]) {
        const { run, snapshots, breakoutState } = buildHandler({ nowText, openDate: () => true, closes });
        const result = await run({ high_days: '10' });
        assert.equal(snapshots.length, 1, nowText);
        assert.deepEqual([snapshots[0].day, snapshots[0].key], [day, '074|10|0']);
        assert.deepEqual(snapshots[0].payload.items.map(item => item.stk_cd), result.items.map(item => item.stk_cd));
        assert.deepEqual(breakoutState.live.get('074|10|0').items.map(item => item.stk_cd), result.items.map(item => item.stk_cd), '멀티 차트가 읽는 마지막 표');
        assert.deepEqual(breakoutState.params, { grp: '074', days: 10, etf: false, amount: false }, '거래대금 돌파 체크 상태도 멀티 차트가 읽는 표 상태에 들어간다');
        assert.ok(breakoutState.members.get('074').length > 0, '과거 날짜용 그룹 구성');
    }
    for (const [nowText, open] of [['2026-12-26T10:00:00+09:00', false], ['2026-12-22T07:30:00+09:00', true]]) {
        const { run, snapshots } = buildHandler({ nowText, openDate: () => open, closes });
        await run({ high_days: '10' });
        assert.equal(snapshots.length, 0, `${nowText}: 장이 열리지 않은 때의 표는 그날 저장본으로 남기지 않는다`);
    }
});

test('핸들러(과거 날짜): 시세 조회 없이 그날 표를 돌려주고, 그룹 구성을 이미 받았으면 키움 관심종목 조회도 다시 하지 않는다', async () => {
    const closes = closesFor();
    const { run, calls, pastCalls, breakoutState } = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes });
    const first = await run({ high_days: '20', date: '2026-11-20' });
    assert.equal(first.success, true);
    assert.equal(calls.ka01301, 1, '그룹 구성을 처음 받을 때 한 번');
    assert.equal(calls.ka10095.length, 0, '과거 날짜는 오늘 시세를 부르지 않는다');
    assert.deepEqual([pastCalls[0].day, pastCalls[0].highDays, pastCalls[0].grpId], ['20261120', 20, '074']);
    await run({ high_days: '20', date: '2026-11-20' });
    assert.equal(calls.ka01301, 1, '이미 받은 그룹 구성이 있으면 다시 부르지 않는다');
    assert.equal(pastCalls.length, 2);
    assert.equal(breakoutState.params.days, 20);
    await run({ high_days: '20', date: '2026-12-30' }); // 오늘보다 뒤 날짜는 오늘 표로
    assert.equal(calls.ka10095.length, 1);
});

test('멀티 차트 분 기록: 장 중 표를 조회하면 같은 ka10095 응답을 남기고, 숨긴 종목 · 장 시작 전 · 휴장일에는 남기지 않는다', async () => {
    const closes = closesFor();
    // 장 중: 표의 종목 5개 중 숨긴 1개를 뺀 4개를 남기고, 직접 넣은 종목도 같은 ka10095 호출에 실어 받는다(100개 이하)
    const live = buildHandler({ nowText: '2026-12-22T10:03:30+09:00', openDate: () => true, closes });
    live.hidden.push('000005'); live.breakoutState.manual.push({ code: '000009', name: '직접' }); live.lives['000009'] = { cur: 50, high: 55 };
    await live.run();
    assert.equal(live.calls.ka10095.length, 1, '호출은 한 번');
    assert.ok(live.calls.ka10095[0].includes('000009_AL'), '직접 넣은 종목도 같은 호출에 실린다');
    assert.equal(live.ticks.length, 1);
    assert.equal(live.ticks[0].day, '20261222'); assert.equal(live.ticks[0].minute, 10 * 60 + 3);
    const codes = live.ticks[0].items.map(item => item.code).sort();
    assert.deepEqual(codes, ['000001', '000002', '000003', '000004', '000009'], '숨긴 000005는 남기지 않는다');
    const first = live.ticks[0].items.find(item => item.code === '000001');
    assert.equal(first.price, 126); assert.equal(first.high, 130); assert.equal(first.qty, 5000); assert.equal(first.strength, 120.5);
    assert.equal(first.amount, 1001, '거래대금은 ka10095 trde_prica 그대로(백만원)');
    // 장 시작 전(07:30), 휴장일: 직전 거래일 값이 올 수 있어 남기지 않는다
    const before = buildHandler({ nowText: '2026-12-22T07:30:00+09:00', openDate: () => true, closes });
    await before.run(); assert.equal(before.ticks.length, 0, '장 시작 전');
    const closed = buildHandler({ nowText: '2026-12-26T11:00:00+09:00', openDate: () => false, closes });
    await closed.run(); assert.equal(closed.ticks.length, 0, '휴장일');
    // 100개를 넘으면 직접 넣은 종목은 싣지 않는다
    const many = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes });
    for (let k = 0; k < 100; k++) many.breakoutState.manual.push({ code: String(300000 + k), name: 'x' });
    await many.run(); assert.ok(many.calls.ka10095.every(list => list.length <= 5), '표의 종목만 호출');
});

// ---- 거래대금 돌파(2026-12-29) ----
const os = require('node:os');
const { createWatchlistMinutes } = require('../../watchlist-minutes');
const seedTicks = (store, day, code, rows) => { for (const [minute, price, total] of rows) store.recordTicks(day, minute, [{ code, price, high: price + 5, low: price - 5, qty: total * 10, amount: total, strength: 100 }]); };
// 앞선 날(12/28)의 분봉 크기별 최고 거래대금(밤 수집이 키움 1분봉에서 뽑아 둔 값, 백만원): 000001 500 · 000002 400 · 000003 900(000005는 값 없음).
// 오늘(12/29) 09:57~09:58에 거래대금 600이 터진 양봉을 표 조회 기록으로 심어 둔다.
function amountFixture(openDay = () => true) {
    const store = createWatchlistMinutes({ directory: fs.mkdtempSync(path.join(os.tmpdir(), 'wl-amount-')), openDate: openDay });
    for (const [code, big] of [['000001', 500], ['000002', 400], ['000003', 900]]) store.setMaxima('20261228', code, [big, big, big, big, big]);
    for (const code of ['000001', '000002', '000003']) seedTicks(store, '20261229', code, [[597, 120, 100], [598, 124, 700]]);
    return store;
}

test('핸들러(거래대금 돌파): 일봉 · 정배열 없이 오늘 분봉의 거래대금이 앞선 날의 분봉 최고보다 크고 양봉인 종목만, 같은 분 거래대금이 같으면 거래대금 큰 종목이 위', async () => {
    const minutes = amountFixture();
    const { run, calls, snapshots, breakoutState, programCalls } = buildHandler({ nowText: '2026-12-29T10:00:00+09:00', openDate: () => true, closes: closesFor(), minutes });
    const result = await run({ high_days: '10', amount: '1' });
    assert.deepEqual(result.items.map(item => item.stk_cd), ['000002', '000001'], '000003(앞선 날 900 > 오늘 600)과 000005(비교 자료 없음)는 빠진다. 같은 09:57 분봉이라 거래대금 큰 000002가 위');
    assert.deepEqual(result.items[1].amount_bar, { minute: 597, size: 3, amount: 600, prior: 500, covered: 1 });
    assert.equal(result.items[1].breakout_at, '2026-12-29T00:57:00.000Z', '돌파한 분봉의 시각(09:57 KST)');
    assert.deepEqual(result.items.map(item => item.rank), [1, 2]);
    assert.equal(calls.ka10081.length, 0, '일봉은 부르지 않는다(정배열 · 신고가를 보지 않는다)');
    assert.deepEqual(programCalls.map(call => call.codes.slice().sort()), [['000001', '000002']], '프로그램 칸은 통과 종목에만(평소와 같다)');
    assert.deepEqual(result.meta.amount, { candle: 3, days: 10, day: '20261229', no_today: 0, no_prior: 1, covered_days: 1 });
    assert.equal(result.meta.checked, 3); assert.equal(result.meta.matched, 2);
    // 저장본 · 멀티 차트가 읽는 표는 거래대금 돌파용 키(분봉 크기 포함)로 따로 둔다. 평소 키는 건드리지 않는다.
    assert.deepEqual(snapshots.map(item => item.key), ['074|10|0|a3']);
    assert.deepEqual(minutes.members().sort(), ['000001', '000002', '000003', '000005'], '밤 수집이 채울 종목: 표에 보인 종목(ETF 제외)');
    assert.ok(breakoutState.live.has('074|10|0|a3')); assert.ok(!breakoutState.live.has('074|10|0'));
    assert.deepEqual(breakoutState.params, { grp: '074', days: 10, etf: false, amount: true });
    // 체크를 끄면 평소 신고가 표로 돌아간다(일봉 호출 · 평소 키)
    const plain = await run({ high_days: '10' });
    assert.deepEqual(plain.items.map(item => item.stk_cd).sort(), ['000001', '000002']);
    assert.ok(calls.ka10081.length > 0); assert.ok(breakoutState.live.has('074|10|0'));
    assert.equal(plain.meta.amount, undefined);
});

test('핸들러(거래대금 돌파): 분봉 크기는 서버 값을 따르고, 크기가 다르면 키도 달라 서로의 표를 덮어쓰지 않는다', async () => {
    const minutes = amountFixture();
    const three = buildHandler({ nowText: '2026-12-29T10:00:00+09:00', openDate: () => true, closes: closesFor(), minutes, candle: '3' });
    await three.run({ amount: '1' });
    three.breakoutState.candle = '1';
    const one = await three.run({ amount: '1' });
    // 1분봉: 앞선 날 1분 최고는 500 · 400 · 900, 오늘 1분 최고는 600(09:58, 시가 = 앞 기록의 종가 120 → 종가 124 양봉)
    assert.deepEqual(one.items.map(item => item.stk_cd), ['000002', '000001']);
    assert.equal(one.items[0].amount_bar.minute, 598); assert.equal(one.items[0].amount_bar.size, 1);
    assert.ok(three.breakoutState.live.has('074|10|0|a3') && three.breakoutState.live.has('074|10|0|a1'));
    assert.equal(one.meta.amount.candle, 1);
});

test('핸들러(거래대금 돌파): 장 종료 뒤에는 오늘 분봉으로, 휴장일 · 장 시작 전에는 직전 거래일 분봉으로 판정하고 저장본은 장이 열린 날만 남긴다', async () => {
    const closed = buildHandler({ nowText: '2026-12-29T20:30:00+09:00', openDate: () => true, closes: closesFor(), minutes: amountFixture() });
    const after = await closed.run({ amount: '1' });
    assert.deepEqual(after.items.map(item => item.stk_cd), ['000002', '000001'], '20:30에도 오늘 분봉(장 마감 뒤 새 분 기록은 없다)');
    assert.equal(closed.snapshots.length, 1);
    // 12/26(토): 직전 거래일은 12/24(12/25는 휴장). 12/24 분봉이 12/23 최고를 넘고 양봉이면 통과. 휴장일은 저장본을 남기지 않는다.
    const store = createWatchlistMinutes({ directory: fs.mkdtempSync(path.join(os.tmpdir(), 'wl-amount-')), openDate: date => date !== '2026-12-25' });
    store.setMaxima('20261223', '000001', [100, 100, 100, 100, 100]);
    seedTicks(store, '20261224', '000001', [[600, 100, 100], [601, 110, 900]]);
    const weekend = buildHandler({ nowText: '2026-12-26T11:00:00+09:00', openDate: date => date !== '2026-12-25' && !['2026-12-26', '2026-12-27'].includes(date), closes: closesFor(), minutes: store });
    const sat = await weekend.run({ amount: '1' });
    assert.deepEqual(sat.items.map(item => item.stk_cd), ['000001']);
    assert.equal(sat.meta.amount.day, '20261224'); assert.equal(sat.meta.live_session, false);
    assert.equal(weekend.snapshots.length, 0);
    const early = buildHandler({ nowText: '2026-12-29T07:30:00+09:00', openDate: () => true, closes: closesFor(), minutes: amountFixture() });
    assert.equal((await early.run({ amount: '1' })).meta.amount.day, '20261228', '장 시작 전에는 어제 분봉');
});

test('핸들러(거래대금 돌파): 오늘 거래가 아직 없는 종목(거래량 0 · 어제 날짜)은 판정하지 않는다', async () => {
    const minutes = amountFixture();
    const { run, lives } = buildHandler({ nowText: '2026-12-29T10:00:00+09:00', openDate: () => true, closes: closesFor(), minutes });
    const source1 = await run({ amount: '1' });
    assert.ok(source1.items.some(item => item.stk_cd === '000001'));
    assert.equal(source1.meta.no_live, 0);
    lives['000001'].cur = 0; // 시세를 받지 못한 종목
    const next = await run({ amount: '1' });
    assert.deepEqual(next.items.filter(item => !item.dropped).map(item => item.stk_cd), ['000002'], '지금 판정에 통과한 종목');
    assert.deepEqual(next.items.filter(item => item.dropped).map(item => item.stk_cd), ['000001'], '아까 잡힌 종목은 오늘 잡힌 종목으로 아래에 남는다(2026-12-30)');
    assert.equal(next.meta.no_live, 1);
});

test('과거 날짜(거래대금 돌파): 그날 분 기록과 그 앞 날의 최고값으로 다시 계산하고, 분 기록이 없는 날은 기록 없음으로 알린다', async () => {
    const from = source.indexOf('async function watchlistPastAmount');
    const code = source.slice(from, source.indexOf("app.get('/api/watchlist_snapshot_days'", from));
    const minutes = amountFixture();
    const reads = [];
    const past = new Function('watchlistMinutes', 'marketCache', 'rankEtf', 'watchlistScreen', 'stockThemes', 'resolveKiwoomMarketType', 'Date', code + '\nreturn watchlistPastAmount;')(
        minutes, {}, rankEtf, { read: async codes => { reads.push(codes); return { bars: new Map(), pending: 0, failed: 0 }; }, atDay: () => null },
        { attach: items => items }, () => 'K', Date);
    const names = new Map([['000001', '가'], ['000002', '나'], ['000003', '다'], ['000005', '라']]);
    const hit = await past({ codes: ['000001', '000002', '000003', '000005'], names, highDays: 10, includeEtf: false, day: '20261229', candle: '3', accessToken: 't' });
    assert.deepEqual(hit.items.map(item => item.stk_cd), ['000001', '000002'], '같은 09:57 분봉 · 일봉이 없어 거래대금도 같으면 그룹 순서');
    assert.deepEqual(hit.items.map(item => item.rank), [1, 2]);
    assert.deepEqual(reads, [['000001', '000002']], '일봉은 통과한 종목의 등락률 · 거래대금 칸을 채울 때만 읽는다');
    assert.equal(hit.meta.amount.no_today, 1, '그날 분 기록이 없는 종목(000005)'); assert.equal(hit.meta.amount.no_prior, 0); assert.equal(hit.meta.amount.no_record, false);
    const none = await past({ codes: ['000001', '000002'], names, highDays: 10, includeEtf: false, day: '20261215', candle: '3', accessToken: 't' });
    assert.deepEqual(none.items, []); assert.equal(none.meta.amount.no_record, true, '분 기록(6개월치)이 없는 날');
    // 감지됐지만 그날 일봉이 음봉으로 끝난 종목은 빼지 않고 맨 아래에 dropped로 남긴다(2027-01-01)
    const bearish = new Function('watchlistMinutes', 'marketCache', 'rankEtf', 'watchlistScreen', 'stockThemes', 'resolveKiwoomMarketType', 'Date', code + '\nreturn watchlistPastAmount;')(
        minutes, {}, rankEtf, { read: async () => ({ bars: new Map([['000001', 1], ['000002', 2]]), pending: 0, failed: 0 }), atDay: bars => ({ bar: { open: 100, close: bars === 1 ? 90 : 110, amt: 1 } }), isBullish: (open, close) => close >= open },
        { attach: items => items }, () => 'K', Date);
    const mixed = await bearish({ codes: ['000001', '000002'], names, highDays: 10, includeEtf: false, day: '20261229', candle: '3', accessToken: 't' });
    assert.deepEqual(mixed.items.map(item => [item.stk_cd, !!item.dropped, item.rank]), [['000002', false, 1], ['000001', true, 2]]);
    assert.equal(mixed.meta.matched, 1); assert.equal(mixed.meta.dropped, 1);
});

test('기간 목록: 2 · 3 · 4일이 더해졌고 그 밖의 값은 기본 10일', () => {
    for (const days of [2, 3, 4, 5, 10, 20, 60, 120, 240]) assert.equal(parseDays(String(days)), days);
    assert.equal(parseDays('1'), 10); assert.equal(parseDays('7'), 10);
    const bars = trend(100, 1, 25); // 마지막 봉 종가 124 · 고가 125, 그 앞 고가: 124, 123, 122 …
    assert.equal(evaluate({ bars, live: { close: 126, high: 126, vol: 1 }, days: 2, liveSession: true }).newHigh, true);
    assert.equal(evaluate({ bars: [...trend(100, 1, 24), bar(110, 200)], live: { close: 126, high: 130, vol: 1 }, days: 2, liveSession: true }).newHigh, false, '2일 안의 높은 고가(200)를 넘지 못하면 탈락');
    assert.equal(evaluate({ bars: [...trend(100, 1, 22), bar(110, 200), bar(124), bar(125)], live: { close: 126, high: 130, vol: 1 }, days: 2, liveSession: true }).newHigh, true, '3일 전의 고가는 2일 기준에서는 보지 않는다');
});

test('핸들러: 표의 기간(일수)을 바꾸면 새 목록이 준비된 뒤 멀티 차트가 알아채도록 rev가 오르고, 같은 설정을 다시 조회하면 오르지 않는다(2026-12-29)', async () => {
    const closes = closesFor();
    const { run, breakoutState } = buildHandler({ nowText: '2026-12-29T10:00:00+09:00', openDate: () => true, closes });
    await run({ high_days: '5' });
    const afterFirst = breakoutState.rev;
    await run({ high_days: '5' });
    assert.equal(breakoutState.rev, afterFirst, '같은 설정을 다시 조회해도 멀티 차트를 다시 읽게 하지 않는다');
    await run({ high_days: '3' });
    assert.equal(breakoutState.rev, afterFirst + 1, '기간을 바꾸면 멀티 차트가 다시 읽는다');
    assert.ok(breakoutState.live.has('074|3|0'), '올라간 rev에 맞는 새 목록이 이미 준비돼 있다');
    assert.equal(breakoutState.paramsPending, false);
    await run({ high_days: '3', date: '2026-11-20' }); // 과거 날짜는 목록을 바로 계산하니 바로 올린다
    await run({ high_days: '2', date: '2026-11-20' });
    assert.equal(breakoutState.rev, afterFirst + 2, '과거 날짜에서 기간을 바꾸면 바로 오른다');
});

test('핸들러: 새로 잡힌 종목은 서버가 판정해 alerts로 보내고, 처음 받은 목록 · 다시 조회 · 확인한 종목은 켜지 않는다(전고 돌파 표와 멀티 차트가 같이 쓴다)', async () => {
    const { run, lives, breakoutState } = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes: closesFor() });
    Object.assign(lives['000002'], { cur: 119, high: 119 }); // 처음에는 신고가가 아니라 통과하지 못한다
    const first = await run({ high_days: '10' });
    assert.deepEqual(first.items.map(item => item.stk_cd), ['000001']);
    assert.deepEqual(first.alerts, [], '처음 받은 목록은 기준이라 깜박이지 않는다');
    assert.deepEqual((await run({ high_days: '10' })).alerts, [], '같은 목록을 다시 조회해도 그대로');
    Object.assign(lives['000002'], { cur: 125, high: 125 }); // 이제 통과: 새로 잡힌 종목
    const rev = breakoutState.rev, second = await run({ high_days: '10' });
    assert.deepEqual(second.items.map(item => item.stk_cd).sort(), ['000001', '000002']);
    assert.deepEqual(second.alerts, ['000002'], '새로 들어온 종목만 켜진다');
    assert.ok(breakoutState.rev > rev, '멀티 차트가 다시 읽게 rev가 오른다');
    assert.deepEqual((await run({ high_days: '10' })).alerts, ['000002'], '확인하기 전에는 다시 조회해도 계속 켜져 있다');
    assert.deepEqual(breakoutState.alerts.codes('x', '20261222'), [], '모르는 표 조건은 비어 있다');
    const rev2 = breakoutState.rev;
    assert.equal(breakoutState.alerts.ack('000002'), true, '멀티 차트에서 눌러 확인하면');
    assert.ok(breakoutState.rev > rev2, '다른 화면이 알아채도록 rev가 오른다');
    assert.deepEqual((await run({ high_days: '10' })).alerts, [], '전고 돌파 표에서도 꺼진다');
    assert.equal(breakoutState.alerts.ack('000002'), false, '이미 확인한 종목은 아무것도 바꾸지 않는다');
    const other = await run({ high_days: '5' });
    assert.deepEqual(other.alerts, [], '기간을 바꾼 표는 새 기준에서 시작한다');
});

test('핸들러: BLANK 같은 자리 표시는 ka10007 보충 조회를 하지 않는다(갱신마다 한도만 채우던 것), 정상 종목은 그대로 조회한다', async () => {
    const { run, calls } = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes: closesFor(), extraGroup: ['BLANK'] });
    await run({ high_days: '10' });
    assert.ok(!calls.ka10007.some(code => String(code).startsWith('BLANK')), 'BLANK는 묻지 않는다: ' + calls.ka10007.join(','));
});

test('핸들러: BLANK 같은 자리 표시는 호출한 것으로 치지 않아 종목마다 50ms씩 쉬지 않는다(2026-12-30 오라클: 종목 보정 0.5초가 BLANK 10개 × 50ms)', async () => {
    const { run, calls } = buildHandler({ nowText: '2026-12-22T10:00:00+09:00', openDate: () => true, closes: closesFor(), extraGroup: Array(24).fill('BLANK') });
    const started = Date.now();
    await run({ high_days: '10' });
    const elapsed = Date.now() - started;
    assert.ok(!(calls.ka10100 || []).some(code => String(code).startsWith('BLANK')), 'BLANK는 시장구분도 묻지 않는다');
    assert.ok(elapsed < 600, `BLANK 24개가 있어도 50ms씩 쉬지 않아야 한다: ${elapsed}ms`);
});

test('과거 날짜(거래대금 돌파): 저장본이 있어도 분 기록으로 다시 계산하고, 분 기록이 없을 때만 저장본을 쓴다. 신고가 방식은 저장본이 먼저다(2027-01-01)', async () => {
    const from = source.indexOf('async function watchlistPastResult');
    const code = source.slice(from, source.indexOf('// 거래대금 돌파 표의 과거 날짜', from));
    let record = true;
    const saved = { savedAt: 's', payload: { items: [{ stk_cd: '000001', cntr_str: 120, prm_netprps_amt: 5, mkt_cap: 9 }], meta: {} } };
    const past = new Function('watchlistSnapshotKey', 'watchlistPastCache', 'watchlistSnapshots', 'stockThemes', 'tradingSession', 'watchlistCodeOf', 'watchlistPastAmount', 'watchlistScreen', code + '\nreturn watchlistPastResult;')(
        () => 'k', new Map(), { read: () => saved }, { attach: items => items }, { openDate: () => true }, item => item.code,
        async () => ({ items: record ? [{ stk_cd: '000001', cntr_str: null, prm_netprps_amt: null, mkt_cap: null }, { stk_cd: '000002', cntr_str: null, prm_netprps_amt: null, mkt_cap: null }] : [], meta: { amount: { no_record: !record } } }), {});
    const input = { rawItems: [{ code: '000001' }, { code: '000002' }], grpId: '074', highDays: 3, includeEtf: false, day: '20261229', accessToken: 't', amount: true, candle: '3' };
    const computed = await past(input);
    assert.equal(computed.source, 'recalculated');
    assert.deepEqual(computed.items.map(item => [item.stk_cd, item.cntr_str, item.prm_netprps_amt]), [['000001', 120, 5], ['000002', null, null]]);
    record = false;
    assert.equal((await past(input)).source, 'snapshot', '분 기록이 없으면 저장본');
    record = true;
    assert.equal((await past({ ...input, amount: false, day: '20261228' })).source, 'snapshot', '신고가 방식은 저장본이 먼저');
});
