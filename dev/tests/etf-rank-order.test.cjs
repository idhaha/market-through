'use strict';
// ETF(2026-12-08 사용자 요청): 순위 목록의 'ETF 포함'과 StopLoss 주문의 호가 단위 · 판정 시간.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const rankEtf = require('../../rank-etf');
const S = require('../../short-stoploss-service');
const { buildJobs } = require('../../background-refresh');

// server.js의 거래대금 상위 처리기를 그대로 가져와 돌린다(증권사 응답만 모의).
function transactionRank() {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8');
    const from = source.indexOf('async function transactionRankHandler');
    const code = source.slice(from, source.indexOf("app.get('/api/transaction_rank'", from));
    const items = [{ stk_cd: '005930', stk_nm: '삼성전자' }, { stk_cd: '069500', stk_nm: 'KODEX 200' }, { stk_cd: '161510', stk_nm: 'PLUS 고배당주' }, { stk_cd: '580000', stk_nm: '삼성 레버리지 ETN' }];
    const market = { '005930': '0', '069500': '8', '161510': '8', '580000': '60' };
    const axios = { post: async (url, body, { headers }) => ({ data: headers['api-id'] === 'ka10032'
        ? { return_code: 0, trde_prica_upper: items } : { return_code: 0, marketCode: market[body.stk_cd] } }) };
    const marketCache = {};
    let remembered = null;
    const handler = new Function('process', 'getAccessToken', 'axios', 'fileLog', 'marketCache', 'resolveKiwoomMarketType', 'addConcentrationRates', 'viMonitorService', 'rejectMainKiwoomToken', 'rankEtf', 'console', 'multiTracking', 'programNetBuy', 'stockThemes',
        code + '\nreturn transactionRankHandler;')({ env: { KIWOOM_APPKEY: 'k', KIWOOM_SECRETKEY: 's' } }, async () => 'token', axios, () => {}, marketCache,
        (info, fallback) => info.marketCode === '10' ? 'Q' : info.marketCode === '0' ? 'K' : fallback, async list => ({ items: list }), { checkSamsungAmount: async () => {} }, () => {}, rankEtf, { log() {}, warn() {}, error() {} },
        { setRank: (kind, list) => { remembered = [kind, list.map(x => x.stk_cd)]; } },
        { read: async codes => new Map(codes.map(code => [code, null])) }, { attach: items => items });
    return async (query, authUser = { isAdmin: true }) => { let out; remembered = null; await handler({ query, authUser }, { status() { return this; }, json: value => { out = value; } }); assert.deepEqual(remembered, authUser.isAdmin ? ['turnover', out.items.map(x => x.stk_cd)] : null, '멀티 트래킹 창이 읽는 순위는 관리자에게 준 목록만'); return out.items.map(x => [x.stk_cd, x.mkt_type, x.etf]); };
}

test('거래대금 상위: 기본은 ETF · ETN을 빼고, etf=1이면 ETF만 넣는다(캐시에 남은 뒤에도 같음)', async () => {
    const run = transactionRank();
    const plain = [['005930', 'K', false]], withEtf = [['005930', 'K', false], ['069500', 'K', true], ['161510', 'K', true]];
    assert.deepEqual(await run({}), plain);
    assert.deepEqual(await run({ etf: '1' }), withEtf);
    assert.deepEqual(await run({}), plain);
    assert.deepEqual(await run({ etf: '0' }), plain);
    assert.deepEqual(await run({ etf: '1' }, { isAdmin: false }), withEtf);
});

test("백그라운드 갱신은 'ETF 포함'을 켠 때만 순위 조회에 etf=1을 붙인다", () => {
    const params = settings => [...buildJobs(settings)].filter(j => j.url === '/api/transaction_rank' || j.params.qry_tp).map(j => j.params.etf);
    assert.deepEqual(params({}), [undefined, undefined]);
    assert.deepEqual(params({ rankSources: { etf: true } }), ['1', '1']);
});

test('ETF 호가 단위: 2,000원 미만 1원 · 이상 5원', () => {
    assert.equal(S.tick(83250, true), 5); assert.equal(S.tick(103, true), 1); assert.equal(S.tick(83250), 100);
    assert.equal(S.addTicks(83250, 10, true), 83300); assert.equal(S.subTicks(83250, 10, true), 83200); assert.equal(S.subTicks(2000, 1, true), 1999);
    assert.equal(S.floorTick(83254, true), 83250); assert.equal(S.ceilTick(83251, true), 83255);
    assert.equal(S.chaseFloor(83250, 3, 0, true), 80755); assert.equal(S.chaseCap(83250, 3, 0, true), 85745);
    assert.equal(S.repriceDown(1, 83250, 10, 80755, true), 83200); assert.equal(S.repriceFor(2, 83250, 10, 85745, true), 83350);
});

function fakeKiwoom() {
    const k = { price: 83250, orders: [] };
    k.http = { post: async (url, body, { headers }) => {
        const api = headers['api-id'], r = data => ({ status: 200, data: { return_code: 0, ...data } });
        if (api === 'kt00018') return r({ acnt_evlt_remn_indv_tot: [{ stk_cd: 'A069500', stk_nm: 'KODEX 200', crd_tp: '00', crd_tp_nm: '', crd_loan_dt: '', rmnd_qty: '10', trde_able_qty: '10', pur_pric: '83000', pur_amt: '830000', cur_prc: String(k.price) }] });
        if (api === 'ka10085') return r({ acnt_prft_rt: [] });
        if (api === 'ka10001') return r(body.stk_cd.endsWith('_NX') ? { cur_prc: '', base_pric: '' } : { cur_prc: '+' + k.price, trde_qty: '1000', upl_pric: '+106285', lst_pric: '+57235', base_pric: '81760', stk_nm: 'KODEX 200' });
        if (api === 'ka10004') return r({ sel_fpr_bid: '+' + (k.price + 5), buy_fpr_bid: '+' + k.price });
        if (api === 'kt10001') { k.orders.push(body); return r({ ord_no: '0000001' }); }
        if (api === 'ka10075') return r({ oso: [] });
        if (api === 'kt00009') return r({ acnt_ord_cntr_prst_array: k.orders.map(o => ({ ord_no: '0000001', cntr_qty: o.ord_qty, cntr_uv: o.ord_uv, io_tp_nm: '현금매도', stk_cd: 'A069500' })) });
        return r({});
    } };
    return k;
}
function engine(k, t, isEtf = async () => true) {
    const clock = { t: Date.parse(t + '+09:00') };
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'etf-order-'));
    const e = S.createShortStopLoss({ side: 'spot', directory, http: k.http, getToken: async () => 'tok', enabled: () => true, openDate: () => true,
        now: () => clock.t, wait: async ms => { clock.t += ms; }, isEtf });
    return { e, clock };
}
const input = extra => ({ lotKey: '069500:cash', stopOn: true, stopMode: 'pct', stopPct: 3, stopBasis: 'avg', ticks: 10, upperLimit: false, fix: true, chasePct: 3, qtyMode: 'pct', qtyValue: 100, until: '2026-12-30', ...extra });
const settle = () => new Promise(r => setImmediate(r));

test('ETF 손절: 감시가 · 주문가를 5원 단위로 내고 KRX로 보낸다', async () => {
    const k = fakeKiwoom(), { e, clock } = engine(k, '2026-12-09T10:00:00'); await e.loadLots();
    assert.equal(e.snapshot().lots[0].etf, true);
    const w = await e.create(input());
    assert.equal(w.etf, true); assert.equal(w.trigger, 80510, '83,000 × 0.97 = 80,510(100원 단위면 80,500)');
    k.price = 80510; clock.t += 6000; await e.step();
    for (let i = 0; i < 200 && !k.orders.length; i++) await settle();
    assert.deepEqual(k.orders.map(o => [o.dmst_stex_tp, o.ord_uv]), [['KRX', '80460']], '체결가 − 10틱(50원)');
    e.stop();
});

test('ETF는 16:00 KRX 애프터마켓에는 판정 · 주문하지 않고, 일반 종목 판정은 그대로다', async () => {
    for (const [etf, orders] of [[true, 0], [false, 1]]) {
        const k = fakeKiwoom(), { e } = engine(k, '2026-12-09T16:30:00', async () => etf); await e.loadLots();
        await e.create(input({ stopMode: 'price', trigger: 83300 }));
        await e.step();
        for (let i = 0; i < 200 && k.orders.length < orders; i++) await settle();
        assert.equal(k.orders.length, orders, etf ? 'ETF' : '일반 종목');
        if (etf) assert.match(e._state().watches[0].lastCheck.text, /KRX 정규장에만/);
        e.stop();
    }
});

test('ETF 여부를 확인하지 못하면 조건을 등록하지 않는다', async () => {
    const k = fakeKiwoom(), { e } = engine(k, '2026-12-09T10:00:00', async () => { throw new Error('끊김'); }); await e.loadLots();
    await assert.rejects(e.create(input()), /ETF 여부/);
    assert.equal(e._state().watches.length, 0);
    e.stop();
});
