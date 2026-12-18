'use strict';
// 진입의 이평 기준(2026-12-13): 실시간 5 · 10 · 20이평(종목수급 분봉과 같은 식)과 15분봉 2이평(끝난 88봉). 가짜 키움 응답만 쓴다.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { createShortStopLoss } = require('../../short-stoploss-service');
const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/day-ma/005930-daily.json'), 'utf8')).rows;
const TODAY = '2026-11-23';
const T = (hm, day = TODAY) => Date.parse(`${day}T${hm}+09:00`);
const stamp = t => new Date(t + 9 * 3600000).toISOString().slice(0, 19).replace(/\D/g, '');

// 분봉: 11/20 15분봉 100개(종가 1~100번째 = 170,000 + i*10) + 오늘 봉
function build({ start = '10:00:00', today = true, dayRows = FIXTURE, barsFail = false } = {}) {
    const clock = { t: T(start) };
    const k = { open: 174000, price: 210000, orders: [], barCalls: 0, today, barsFail, seq: 1, hold: null };
    const bars = () => {
        const list = [];
        for (let i = 0; i < 100; i++) list.push({ t: T('19:45:00', '2026-11-20') - (99 - i) * 900000, open: 170000, close: 170000 + i * 10 });
        if (k.today) for (let t = T('08:00:00'); t <= clock.t; t += 900000) list.push({ t, open: t === T('08:00:00') ? 174000 : 100000, close: t + 900000 > clock.t ? 999000 : 171000 });
        return list.reverse().map(b => ({ cntr_tm: stamp(b.t), open_pric: '+' + b.open, cur_prc: '-' + b.close }));
    };
    const r = d => ({ status: 200, data: { return_code: 0, ...d } });
    const http = { post: async (url, body, { headers }) => {
        const a = headers['api-id'];
        if (a === 'ka00001') return r({ acctNo: '3699577211' });
        if (a === 'kt00018') return r({ acnt_evlt_remn_indv_tot: k.hold ? [{ stk_cd: 'A005930', stk_nm: '삼성전자', crd_tp: '00', crd_tp_nm: '', crd_loan_dt: '', rmnd_qty: String(k.hold.qty), trde_able_qty: String(k.hold.qty), pur_pric: String(k.hold.avg), pur_amt: String(k.hold.avg), cur_prc: String(k.price), evltv_prft: '0', prft_rt: '0' }] : [] });
        if (a === 'ka10085') return r({ acnt_prft_rt: [] });
        if (a === 'kt00005') return r({ ch_uncla: '0' });
        if (a === 'ka10001') return r({ stk_nm: '삼성전자', cur_prc: '+' + k.price, trde_qty: '100', base_pric: '200000', open_pric: k.open ? '+' + k.open : '0', upl_pric: '+260000', lst_pric: '-140000' });
        if (a === 'ka10080' && body.tic_scope === '1') { k.prevCalls = (k.prevCalls || 0) + 1; assert.equal(body.stk_cd, '005930_AL'); return k.prevFail ? { status: 200, data: { return_code: 7, return_msg: '오류' } } : r({ stk_min_pole_chart_qry: [{ cntr_tm: '20000101195900', cur_prc: '+201000' }, { cntr_tm: '20000101195800', cur_prc: '+200500' }] }); } // 전일종가 = 전 거래일 마지막 분봉(2026-12-18), 기준가(base_pric)는 200000
        if (a === 'ka10080') { k.barCalls++; if (k.barsFail) return { status: 200, data: { return_code: 7, return_msg: '오류' } }; assert.deepEqual([body.stk_cd, body.tic_scope], ['005930_AL', '15']); return r({ stk_min_pole_chart_qry: bars() }); }
        if (a === 'kt10000') { k.orders.push(body); k.book = { o: String(++k.seq).padStart(7, '0'), q: +body.ord_qty, p: +body.ord_uv }; k.hold = { qty: k.book.q, avg: k.book.p }; return r({ ord_no: k.book.o }); }
        if (a === 'ka10075') return r({ oso: [] });
        if (a === 'kt00009') return r({ acnt_ord_cntr_prst_array: k.book ? [{ ord_no: k.book.o, cntr_qty: String(k.book.q), cntr_uv: String(k.book.p), io_tp_nm: '현금매수', crd_deal_tp: '' }] : [] });
        return r({});
    } };
    const svc = createShortStopLoss({ side: 'spot', directory: fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ma-')), http, getToken: async () => 't', enabled: () => true, entryEnabled: () => true, openDate: () => true,
        now: () => clock.t, log: () => {}, wait: async ms => { clock.t += ms; }, dayMa: async q => { assert.equal(q.target, 'stock:005930'); return { rows: dayRows }; } });
    return { clock, k, svc };
}
const input = (o = {}) => ({ entry: true, code: '005930', entryBase: 'price', entryOp: 'le', entryCmp: 'ma10', entryQtyMode: 'shares', entryQtyValue: '1', entryTicks: 2, stopOn: false, profitOn: false, ...o });
const settle = async (svc, id) => { for (let i = 0; i < 400; i++) { const e = svc._state().entries.find(x => x.id === id); if (e && ['체결완료', '실패', '확인 필요'].includes(e.status)) return e; await new Promise(r => setTimeout(r, 5)); } throw Error('체결되지 않음: ' + JSON.stringify(svc._state().entries[0])); };

(async () => {
    // 1) 모르는 비교 기준은 전일종가 대비로 바꾸지 않고 거절한다
    { const { svc } = build(); await assert.rejects(() => svc.create(input({ entryCmp: 'ma7' })), /비교 기준/); assert.equal(svc._state().entries.length, 0); }
    // 2) 5 · 10 · 20이평은 종목수급 화면(day-ma.js)과 같은 값이다
    {
        const window = {}, context = vm.createContext({ window, console, Date: class extends Date { static now() { return T('10:00:00'); } }, Map, Set, WeakMap, Number, String, Math, Array, Object, encodeURIComponent, fetch: async () => ({ ok: true, json: async () => ({ rows: FIXTURE, through: '20261122' }) }) });
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/day-ma.js'), 'utf8'), context);
        window.RankDayMa.ensure('stock:005930', '20261123', '20261123'); await new Promise(r => setTimeout(r, 20));
        const screen = window.RankDayMa.valuesOf('stock:005930', '20261123', 174000);
        assert.deepEqual([screen[10], screen[20]], [195370, 206435], '키움 HTS 대조값');
        for (const n of [5, 10, 20]) { const { svc } = build(); const q = await svc.entryQuote('005930', 'ma' + n); assert.equal(q.ma, screen[n], n + '이평'); assert.equal(q.maCmp, 'ma' + n); }
    }
    // 3) 비교 기준을 고르지 않은 시세 읽기는 분봉을 부르지 않는다
    { const { svc, k } = build(); const q = await svc.entryQuote('005930'); assert.equal(k.barCalls, 0); assert.equal(q.ma, undefined); }
    // 3-2) 전일종가: 키움 기준가(15:30 종가 200,000)가 아니라 전 거래일 마지막 분봉(201,000). 하루 한 번만 읽고, 못 읽으면 기준가, 30% 넘게 다르면 기준가
    { const { svc, k } = build(); const q1 = await svc.entryQuote('005930'), q2 = await svc.entryQuote('005930'); assert.deepEqual([q1.prev, q2.prev, k.prevCalls], [201000, 201000, 1], '마지막 분봉 · 하루 한 번'); }
    { const { svc, k } = build(); k.prevFail = true; await assert.rejects(svc.entryQuote('005930'), /전일종가를 읽지 못했습니다/, '분봉을 못 읽으면 기준가로 대신하지 않고 알린다'); }
    // 4) 현재가 ≦ 실시간 10이평: 위에 있으면 주문 없음, 내려오면 주문. 값 칸의 %는 쓰지 않는다
    {
        const { clock, k, svc } = build(); const e = await svc.create(input({ entryPct: '3' }));
        assert.deepEqual([e.cmp, e.pct, e.refPrice, e.threshold], ['ma10', 0, 0, 195300], '195,370 → 호가 내림 195,300');
        assert.match(svc._state().entries[0].log[0].text, /현재가 ≦ 실시간 10이평/);
        await svc.step(); assert.equal(k.orders.length, 0); assert.match(svc._state().entries[0].lastCheck.text, /195,300/);
        k.price = 195300; clock.t += 3000; await svc.step(); assert.equal((await settle(svc, e.id)).status, '체결완료'); assert.equal(k.orders.length, 1);
    }
    // 5) 오늘 시가가 아직 없으면 판정하지 않고 기다린다(등록은 된다)
    {
        const { clock, k, svc } = build({ start: '07:59:00', today: false }); k.price = 100000;
        const e = await svc.create(input()); assert.equal(e.threshold, 0);
        clock.t = T('08:00:10'); await svc.step(); assert.equal(k.orders.length, 0); assert.match(svc._state().entries[0].lastCheck.text, /오늘 시가가 아직 없음/);
        k.today = true; clock.t = T('08:00:20'); await svc.step(); await settle(svc, e.id); assert.equal(k.orders.length, 1, '시가가 생기면 판정');
    }
    // 6) 앞 거래일 일봉이 아직 없으면 계산하지 않는다
    {
        const { k, svc } = build({ dayRows: FIXTURE.slice(0, -1) }); k.price = 100000; await svc.create(input()); await svc.step();
        assert.equal(k.orders.length, 0); assert.match(svc._state().entries[0].lastCheck.text, /앞 거래일 일봉/);
    }
    // 7) 15분봉 2이평: 끝난 88봉 평균(진행 중 봉 999,000은 빼고), 분봉은 봉 경계마다 한 번만 부른다
    {
        const { clock, k, svc } = build({ start: '10:00:10' }); // 10:00: 오늘 끝난 봉 08:00~09:45 8개(171,000) + 어제 끝 80개
        const prev = Array.from({ length: 80 }, (_, i) => 170000 + (20 + i) * 10), want = (prev.reduce((a, b) => a + b, 0) + 8 * 171000) / 88;
        assert.equal((await svc.entryQuote('005930', 'm15x88')).ma, want);
        k.price = 250000; await svc.create(input({ entryCmp: 'm15x88' })); const calls = k.barCalls;
        for (let i = 0; i < 5; i++) { clock.t += 3000; await svc.step(); } assert.equal(k.barCalls, calls, '같은 봉 안에서는 다시 부르지 않음'); assert.equal(k.orders.length, 0);
        clock.t = T('10:15:05'); await svc.step(); assert.equal(k.barCalls, calls + 1, '새 봉에서 한 번');
    }
    // 8) KRX 시가 ≦ 실시간 5이평: 분봉 조회가 실패하면 판정을 끝내지 않고 다시 읽은 뒤 판정한다
    {
        const { clock, k, svc } = build({ start: '08:57:00', barsFail: true }); k.open = 0;
        const e = await svc.create(input({ entryBase: 'open', entryCmp: 'ma5' })); await svc.step();
        k.open = 174000; clock.t = T('09:00:10'); await svc.step(); assert.equal(svc._state().entries[0].seen.judged, false); assert.equal(k.orders.length, 0);
        k.barsFail = false; clock.t = T('09:00:20'); await svc.step(); const done = await settle(svc, e.id); assert.equal(done.status, '체결완료');
    }
    // 9) 주말 · 장 마감 뒤: 오늘 봉이 없어도 시세를 되풀이해 읽을 때 분봉을 다시 부르지 않고, 15분봉 이평은 그대로, 실시간 이평은 시가 전 안내
    for (const at of [T('10:01:00', '2026-11-28'), T('20:31:00')]) {
        const { clock, k, svc } = build({ today: false }); clock.t = at;
        await svc.entryQuote('005930', 'ma5'); const calls = k.barCalls;
        for (let i = 0; i < 5; i++) { clock.t += 10000; await svc.entryQuote('005930', 'ma5'); }
        assert.equal(k.barCalls, calls, '장 밖에서는 봉 경계 전까지 다시 부르지 않음');
        const q = await svc.entryQuote('005930', 'ma5'); assert.deepEqual([q.ma, q.maNote], [0, '오늘 시가가 아직 없음']);
        assert.ok((await svc.entryQuote('005930', 'm15x88')).ma > 0);
    }
    console.log('entry-ma: 모든 확인 통과');
})().catch(error => { console.error(error); process.exit(1); });
