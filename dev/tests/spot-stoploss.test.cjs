'use strict';
// 현물 StopLoss(2026-11-29, 주문창 현물 탭): short-stoploss-service의 side 'spot'.
// 대주와 방향만 반대: 손절 ≤ · 목표가 ≥ · 트레일링 종가 ≤ 이평이고 > 매입단가, 주문은 체결가 −틱 · 하한 쪽 추격, 현금 kt10001 · 융자 kt10007(33)
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const S = require('../../short-stoploss-service');
const at = s => Date.parse(s + '+09:00');
const settle = () => new Promise(r => setImmediate(r));

function fakeKiwoom({ price = 7000, bid = 6990, io = '-매도', fill = true } = {}) {
    const k = { price, bid, io, fill, orders: [], modifies: [], cancels: [], book: new Map(), seq: 100, calls: [], uncl: 0 };
    k.http = { post: async (url, body, { headers }) => {
        const api = headers['api-id']; k.calls.push([api, url.split('/').pop()]);
        const r = data => ({ status: 200, data: { return_code: 0, ...data } });
        if (api === 'ka00001') return r({ acctNo: '5641032811' });
        if (api === 'kt00018') return r({ acnt_evlt_remn_indv_tot: [
            { stk_cd: 'A005930', stk_nm: '삼성전자', crd_tp: '00', crd_tp_nm: '', crd_loan_dt: '', rmnd_qty: String(k.cashQty ?? 10), trde_able_qty: String(k.cashQty ?? 10), pur_pric: '7100', pur_amt: '71000', cur_prc: String(k.price), evltv_prft: '-1000', prft_rt: '-1.4' },
            { stk_cd: 'A004980', stk_nm: '성신양회', crd_tp: '03', crd_tp_nm: '유통융자', crd_loan_dt: '20261125', rmnd_qty: '20', trde_able_qty: '20', pur_pric: '6900', pur_amt: '138000', cur_prc: '7000', evltv_prft: '2000', prft_rt: '1.4' },
            { stk_cd: 'A004980', stk_nm: '/성신양회', crd_tp: '07', crd_tp_nm: '대주', crd_loan_dt: '20261123', rmnd_qty: '2', trde_able_qty: '2', pur_pric: '7060', cur_prc: '7000' }].filter(x => !(k.gone && x.stk_cd === 'A005930')) });
        if (api === 'ka10085') return r({ acnt_prft_rt: [{ stk_cd: '004980', crd_tp: '03', loan_dt: '20261125', expr_dt: '20270325', crd_int: '100' }] });
        if (api === 'kt00005') return r({ ch_uncla: String(k.uncl) });
        if (api === 'ka10001') {
            if (body.stk_cd.endsWith('_NX')) return r({ cur_prc: k.nxtPrice ? '+' + k.nxtPrice : '', base_pric: k.nxtPrice ? '7000' : '', trde_qty: k.nxtPrice ? '10' : '0' });
            return r({ cur_prc: '+' + k.price, trde_qty: '1000', upl_pric: '+9100', lst_pric: '+4900', base_pric: '7000', exp_cntr_pric: '' }); // 실제처럼 ka10001 예상체결가는 비어 있다(2026-12-02 측정)
        }
        // ka10007: 단일가 예상체결가(k.exp, KRX · NXT 공통). 없으면 실제처럼 NXT "-0" · KRX 빈 값
        if (api === 'ka10007') { (k.exp7 = k.exp7 || []).push(body.stk_cd); return r({ exp_cntr_pric: k.exp ? '+' + k.exp : body.stk_cd.endsWith('_NX') ? '-0' : '' }); }
        if (api === 'ka10004') return r({ sel_fpr_bid: '+' + (k.price + 10), buy_fpr_bid: '+' + (k.bidSeq ? k.bidSeq[Math.min(k.modifies.length, k.bidSeq.length - 1)] : k.bid) });
        if (api === 'kt10001' || api === 'kt10007' || api === 'kt10006') {
            const ord = String(++k.seq).padStart(7, '0'); k.orders.push({ api, ...body });
            k.book.set(ord, { qty: +body.ord_qty, open: k.fill ? 0 : +body.ord_qty, filled: k.fill ? +body.ord_qty : 0, price: +body.ord_uv });
            return r({ ord_no: ord });
        }
        if (api === 'kt10002' || api === 'kt10008') {
            const old = k.book.get(body.orig_ord_no), ord = String(++k.seq).padStart(7, '0'); k.modifies.push({ api, ...body });
            k.book.set(ord, { qty: old.open, open: old.open, filled: 0, price: +body.mdfy_uv }); old.open = 0;
            return r({ ord_no: ord });
        }
        if (api === 'kt10003' || api === 'kt10009') { k.cancels.push({ api, ...body }); const o = k.book.get(body.orig_ord_no); if (o) o.open = 0; return r({ ord_no: String(++k.seq).padStart(7, '0') }); }
        if (api === 'ka10075') { k.osoTp = body.trde_tp; return r({ oso: [...(k.pending || []), ...[...k.book].filter(([, o]) => o.open > 0).map(([ord, o]) => ({ ord_no: ord, oso_qty: String(o.open), io_tp_nm: k.io, stk_cd: '005930', stex_tp: '1' }))] }); }
        if (api === 'kt00009') { k.sellTp = body.sell_tp; return r({ acnt_ord_cntr_prst_array: [...k.book].map(([ord, o]) => ({ ord_no: ord, cntr_qty: String(o.filled), cntr_uv: String(o.filled ? o.price : 0), io_tp_nm: k.io === '-매도' ? '현금매도' : k.io, crd_deal_tp: '' })) }); }
        if (api === 'ka10080') return r({ stk_min_pole_chart_qry: k.bars || [] });
        return r({});
    } };
    return k;
}
function engine(k, { t = '2026-11-30T10:00:00', on = true } = {}) {
    const clock = { t: at(t) }, logs = [];
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'spot-stoploss-'));
    const e = S.createShortStopLoss({ side: 'spot', directory, http: k.http, getToken: async () => 'tok', enabled: () => on, openDate: () => true,
        now: () => clock.t, wait: async ms => { clock.t += ms; }, log: m => logs.push(m) });
    return { e, clock, directory, logs };
}
const input = (lotKey, extra = {}) => ({ lotKey, stopOn: true, stopMode: 'price', trigger: 6900, ticks: 10, upperLimit: false, fix: true, chasePct: 3, qtyMode: 'pct', qtyValue: 100, allLots: false, cancelPending: true, until: '2026-12-20', ...extra });
async function runUntilDone(e, id, rounds = 60) { for (let i = 0; i < rounds; i++) { await settle(); const s = e._state().watches.find(x => x.id === id); if (!['발동', '주문접수', '정정중', '미체결'].includes(s.status)) return s; await new Promise(r => setTimeout(r, 2)); } return e._state().watches.find(x => x.id === id); }

(async () => {
    // 호가 도우미: 한 호가 아래 · 추격 하한 · 정정가
    assert.equal(S.subTicks(7000, 10), 6900); assert.equal(S.subTicks(2000, 1), 1999, '가격대 경계에서는 아래 가격대 단위');
    assert.equal(S.chaseFloor(7000, 3, 4900), 6790); assert.equal(S.chaseFloor(5000, 10, 4900), 4900, '하한가 아래로 안 감');
    assert.equal(S.repriceDown(1, 6990, 10, 6790), 6890); assert.equal(S.repriceDown(2, 6990, 10, 6790), 6790, '한도 아래로 안 감'); assert.equal(S.repriceDown(3, 6990, 10, 6790), 6790);

    {   // 잔고: 현금은 종목별 한 줄(key 코드:cash), 융자는 대출일별, 대주 행은 뺀다. 계좌 현금미수금
        const k = fakeKiwoom(); k.uncl = 12345; const { e } = engine(k); await e.loadLots();
        const s = e.snapshot();
        assert.deepEqual(s.lots.map(l => [l.key, l.kind, l.loanDt, l.maturity]), [['005930:cash', 'cash', '', ''], ['004980:20261125', 'loan', '2026-11-25', '2027-03-25']]);
        assert.equal(s.lots[1].pl, 1900, '융자 이자는 평가손익에서 뺀다');
        assert.equal(s.side, 'spot'); assert.equal(s.uncl, 12345, '현금미수금');
        e.stop();
    }
    {   // % 변환: 손절 = 기준 × (1 − %) 내림, 목표가 = 기준 × (1 + %) 올림
        const k = fakeKiwoom(); const { e } = engine(k); await e.loadLots();
        const w = await e.create(input('005930:cash', { stopMode: 'pct', stopPct: 3, stopBasis: 'avg', profitOn: true, targetOn: true, targetMode: 'pct', targetPct: 3, targetBasis: 'avg' }));
        assert.deepEqual([w.trigger, w.target], [6880, 7320], '7,100 × 0.97 = 6,887 → 6,880 · 7,100 × 1.03 = 7,313 → 7,320');
        assert.equal(w.kind, 'cash');
        e.stop();
    }
    {   // 손절: 현재가 ≤ 손절가 → 현금 매도 kt10001, 체결가 −10틱 지정가, SOR(정규장 NXT 종목), 매도 조회(trde_tp 1 · sell_tp 1)
        const k = fakeKiwoom({ price: 7000 }); k.nxtPrice = 7010; const { e, clock } = engine(k); await e.loadLots();
        const w = await e.create(input('005930:cash'));
        await e.step(); await settle(); assert.equal(e._state().watches[0].status, '감시중', '7,000 > 6,900이면 감시');
        k.price = 6900; clock.t += 6000; await e.step();
        const done = await runUntilDone(e, w.id);
        assert.equal(done.status, '체결완료');
        assert.deepEqual(k.orders.map(o => [o.api, o.dmst_stex_tp, o.ord_qty, o.ord_uv, o.crd_deal_tp]), [['kt10001', 'SOR', '10', '6800', undefined]]);
        assert.ok(k.calls.some(([api, ep]) => api === 'kt10001' && ep === 'ordr'), '현금 매도는 ordr');
        assert.equal(k.osoTp, '1'); assert.equal(k.sellTp, '1');
        assert.match(done.log.find(x => x.kind === '발동').text, /≤ 감시가 6,900/);
        e.stop();
    }
    {   // 손절은 KRX · NXT 중 낮은 체결로 판정(NXT만 손절가에 닿아도 발동)
        const k = fakeKiwoom({ price: 7000 }); k.nxtPrice = 6900; const { e } = engine(k); await e.loadLots();
        const w = await e.create(input('005930:cash'));
        await e.step(); const done = await runUntilDone(e, w.id);
        assert.equal(done.fireSrc, 'NXT'); assert.equal(done.firePrice, 6900);
        e.stop();
    }
    {   // 목표가: 현재가 ≥ 목표가(가장 높은 체결) → 매도
        const k = fakeKiwoom({ price: 7300 }); const { e } = engine(k); await e.loadLots();
        const w = await e.create(input('005930:cash', { stopOn: false, profitOn: true, targetOn: true, targetMode: 'price', target: 7300 }));
        await e.step(); const done = await runUntilDone(e, w.id);
        assert.equal(done.fireReason, '목표가'); assert.equal(k.orders[0].ord_uv, '7200');
        assert.match(done.log.find(x => x.kind === '발동').text, /익절 목표가: .* ≥ 목표가 7,300/);
        e.stop();
    }
    {   // 융자: kt10007 신용구분 33 · 대출일, 정정은 kt10008(신용)
        const k = fakeKiwoom({ price: 6800, fill: false }); const { e } = engine(k); await e.loadLots();
        const w = await e.create(input('004980:20261125', { trigger: 6800 }));
        await e.step(); await runUntilDone(e, w.id, 5);
        assert.deepEqual(k.orders.map(o => [o.api, o.crd_deal_tp, o.crd_loan_dt, o.ord_uv]), [['kt10007', '33', '20261125', '6700']]);
        for (let i = 0; i < 20 && k.modifies.length < 1; i++) { await settle(); await new Promise(r => setTimeout(r, 2)); }
        assert.equal(k.modifies[0]?.api, 'kt10008', '융자 매도 정정은 신용 정정');
        e.stop();
    }
    {   // 정정은 아래로: 1회 매수1호가 − 10틱, 2회 − 20틱(한도까지), 3회 한도. 현금은 kt10002
        const k = fakeKiwoom({ price: 6900, bid: 6890, fill: false }); const { e } = engine(k); await e.loadLots();
        const w = await e.create(input('005930:cash'));
        await e.step(); await runUntilDone(e, w.id, 200);
        assert.equal(k.orders[0].ord_uv, '6800');
        // 한도 = 6,900 × 0.97 = 6,693 → 6,700(올림). 1회 6,890 − 10틱 = 6,790, 2회 6,690 → 한도 6,700, 3회 한도(이미 같아 그대로)
        assert.deepEqual(k.modifies.map(m => [m.api, m.mdfy_uv]), [['kt10002', '6790'], ['kt10002', '6700']]);
        e.stop();
    }
    {   // 하한가로: 처음부터 하한가 지정가
        const k = fakeKiwoom({ price: 6900 }); const { e } = engine(k); await e.loadLots();
        const w = await e.create(input('005930:cash', { upperLimit: true }));
        await e.step(); await runUntilDone(e, w.id);
        assert.equal(k.orders[0].ord_uv, '4900');
        e.stop();
    }
    {   // 접수 확인: 매도가 아닌 것으로 보이면 즉시 취소(현금은 kt10003)하고 전체 중지
        const k = fakeKiwoom({ price: 6900, io: '+매수', fill: false }); const { e } = engine(k); await e.loadLots();
        const w = await e.create(input('005930:cash'));
        await e.step(); const done = await runUntilDone(e, w.id);
        assert.equal(k.cancels[0]?.api, 'kt10003'); assert.equal(e.snapshot().halted, true);
        assert.match(e.snapshot().haltedReason, /매도로 확인되지 않았습니다/);
        assert.equal(done.status, '실패');
        e.stop();
    }
    {   // 대주매도로 보이는 접수도 매도로 치지 않는다
        const k = fakeKiwoom({ price: 6900, io: '-대주매도', fill: false }); const { e } = engine(k); await e.loadLots();
        const w = await e.create(input('005930:cash')); await e.step(); await runUntilDone(e, w.id);
        assert.equal(e.snapshot().halted, true);
        e.stop();
    }
    {   // 동일종목 미체결 매도 취소: 가능수량이 보유보다 적으면 기존 매도 주문을 kt10003으로 취소
        const k = fakeKiwoom({ price: 6900 }); k.pending = [{ ord_no: '0000009', oso_qty: '3', io_tp_nm: '-매도', stk_cd: '005930', stex_tp: '1' }];
        const post = k.http.post; k.http.post = async (u, b, o) => { const r = await post(u, b, o); if (o.headers['api-id'] === 'kt00018' && k.pending.length) r.data.acnt_evlt_remn_indv_tot[0].trde_able_qty = '7'; if (o.headers['api-id'] === 'kt10003' && b.orig_ord_no === '0000009') k.pending = []; return r; };
        const { e } = engine(k); await e.loadLots();
        const w = await e.create(input('005930:cash', { qtyMode: 'shares', qtyValue: 5 }));
        await e.step(); const done = await runUntilDone(e, w.id);
        assert.deepEqual(k.cancels.map(c => [c.api, c.orig_ord_no]), [['kt10003', '0000009']]);
        assert.match(done.log.find(x => x.kind === '미체결 취소').text, /기존 매도 주문 0000009/);
        e.stop();
    }
    {   // 트레일링: 종가 ≤ 이평이고 종가 > 매입단가면 매도, 매입단가 이하면 매도 안 함
        const bars = (closes, endAt) => closes.map((c, i) => ({ cntr_tm: new Date(at(endAt) - (i + 1) * 900000 + 9 * 3600000).toISOString().replace(/\D/g, '').slice(0, 14), cur_prc: '-' + c }));
        const run = async (closes) => {
            const k = fakeKiwoom({ price: 7150 }); k.bars = bars(closes, '2026-11-30T10:15:00');
            const { e, clock } = engine(k, { t: '2026-11-30T10:01:00' }); await e.loadLots();
            const w = await e.create(input('005930:cash', { stopOn: false, profitOn: true, targetOn: false, trailOn: true, trailMin: 15, trailMa: 3 }));
            clock.t = at('2026-11-30T10:15:04'); await e.step(); await settle(); await runUntilDone(e, w.id);
            const s = e._state().watches[0]; e.stop(); return { k, s };
        };
        let r = await run([7150, 7200, 7200]); // 7,150 ≤ 이평 7,183 · 7,150 > 매입단가 7,100 → 매도
        assert.equal(r.k.orders.length, 1); assert.equal(r.s.fireReason, '트레일링'); assert.match(r.s.log.find(x => x.kind === '발동').text, /7,150 ≤ 3이평 .* 매입단가 7,100 초과/);
        r = await run([7100, 7200, 7200]); // 종가 = 매입단가 → 매도 안 함
        assert.equal(r.k.orders.length, 0); assert.match(r.s.trail.text, /매입단가 7,100 이하이라 매도 안 함/);
        r = await run([7250, 7200, 7200]); // 종가 > 이평 → 판정만
        assert.equal(r.k.orders.length, 0); assert.match(r.s.trail.text, /7,250 > 3이평/);
    }
    {   // 잔고에서 사라진 현금 보유분 감시 건 정리(대주와 같은 규칙)
        const k = fakeKiwoom(); const { e, clock, logs } = engine(k); await e.loadLots();
        await e.create(input('005930:cash', { enabled: false }));
        k.gone = true; await e.loadLots(); clock.t += 61000; await e.loadLots();
        assert.equal(e._state().watches.length, 0); assert.match(logs.join('\n'), /현물 StopLoss 감시 건 정리: 삼성전자\(005930, 현금\) 현물 잔고에서 사라져/);
        e.stop();
    }
    {   // 자동 주문 꺼짐(SPOT_STOPLOSS off): 판정 · 주문 안 함
        const k = fakeKiwoom({ price: 6800 }); const { e } = engine(k, { on: false }); await e.loadLots();
        await e.create(input('005930:cash')); await e.step(); await settle();
        assert.equal(k.orders.length, 0); assert.equal(e._state().watches[0].status, '감시중');
        e.stop();
    }
    {   // 경로: /api/short-stoploss/spot 아래
        const routes = []; const app = { get: p => routes.push('GET ' + p), post: p => routes.push('POST ' + p), put: p => routes.push('PUT ' + p), delete: p => routes.push('DELETE ' + p) };
        const { e } = engine(fakeKiwoom()); e.mount(app, { allowed: () => true });
        assert.ok(routes.includes('GET /api/short-stoploss/spot/state') && routes.every(r => r.includes('/api/short-stoploss/spot/')));
        const { createShortStopLossAccounts } = require('../../short-stoploss-accounts'); const r2 = [];
        createShortStopLossAccounts([{ id: 'main', svc: e }], { base: '/api/short-stoploss/spot' }).mount({ get: p => r2.push(p), post: p => r2.push(p), put: p => r2.push(p), delete: p => r2.push(p) }, { allowed: () => true });
        assert.ok(r2.every(p => p.startsWith('/api/short-stoploss/spot/')));
        e.stop();
    }
    console.log('spot-stoploss: 모든 확인 통과');
})().catch(error => { console.error(error); process.exit(1); });
