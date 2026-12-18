'use strict';
// 조건 진입(2026-12-05): 시가 · 현재가 판정, 매수 주문(kt10000) 접수 확인, 체결 뒤 청산 감시 자동 등록, 진입 주문 스위치(기본 꺼짐), 놓침 · 만료 · 다시 켜기.
// 가짜 키움 응답만 쓴다(실제 주문 없음).
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createShortStopLoss } = require('../../short-stoploss-service');

const T = (hm, day = '2026-12-07') => Date.parse(`${day}T${hm}+09:00`);
function build({ start = '08:50:00', gate = true, hold = null, io = '현금매수', crd = '', nxtGate = false } = {}) {
    const clock = { t: T(start) };
    const k = { open: 0, price: 73000, orders: [], seq: 700, hold: hold ? { ...hold } : null, gate, io, crd, base: 72000, upper: 93600, lower: 50400, sells: [] };
    const r = d => ({ status: 200, data: { return_code: 0, ...d } });
    const http = { post: async (url, body, { headers }) => {
        const a = headers['api-id'];
        if (a === 'ka00001') return r({ acctNo: '3699577211' });
        if (a === 'kt00018') return r({ acnt_evlt_remn_indv_tot: k.hold ? [{ stk_cd: 'A005930', stk_nm: '삼성전자', crd_tp: k.hold.credit ? '03' : '00', crd_tp_nm: k.hold.credit ? '유통융자' : '', crd_loan_dt: k.hold.credit ? '20261209' : '', rmnd_qty: String(k.hold.qty), trde_able_qty: String(k.hold.qty), pur_pric: String(k.hold.avg), pur_amt: String(k.hold.qty * k.hold.avg), cur_prc: String(k.price), evltv_prft: '0', prft_rt: '0' }] : [] });
        if (a === 'ka10085') return r({ acnt_prft_rt: [] });
        if (a === 'kt00005') return r({ ch_uncla: '0' });
        if (a === 'ka10080') { k.prevCalls = (k.prevCalls || 0) + 1; (k.baseDts ||= []).push(body.base_dt); } if (a === 'ka10080') return k.prevFail ? r({ return_code: 7, return_msg: '오류', stk_min_pole_chart_qry: [] }) : r({ stk_min_pole_chart_qry: [{ cntr_tm: '20000101195900', cur_prc: '+' + (k.prevLast ?? k.base) }] }); // 전일종가 = 전 거래일 마지막 분봉(2026-12-18), 못 읽으면 판정 안 함
        if (a === 'ka10001' && k.nx?.blank && String(body.stk_cd).endsWith('_NX')) return r({ stk_nm: '', cur_prc: '', trde_qty: '', base_pric: '', open_pric: '', upl_pric: '', lst_pric: '' });
        if (a === 'ka10001' && k.nx && String(body.stk_cd).endsWith('_NX')) return r({ stk_nm: '삼성전자', cur_prc: '+' + (k.nx.open || k.base), trde_qty: String(k.nx.volume), base_pric: String(k.base), open_pric: k.nx.open ? '+' + k.nx.open : '0', upl_pric: '+' + k.upper, lst_pric: '-' + k.lower });
        if (a === 'ka10001') return r({ stk_nm: '삼성전자', cur_prc: '+' + k.price, trde_qty: '100', base_pric: String(k.base), open_pric: k.open ? '+' + k.open : '0', upl_pric: '+' + k.upper, lst_pric: '-' + k.lower });
        if (a === 'kt10000' || a === 'kt10006') { (a === 'kt10006' ? (k.credOrders = k.credOrders || []) : k.orders).push(body); const o = String(++k.seq).padStart(7, '0'); const q = +body.ord_qty, p = +body.ord_uv; k.book = { o, q, p }; const h = k.hold || { qty: 0, avg: 0 }; k.hold = { qty: h.qty + q, avg: Math.round((h.qty * h.avg + q * p) / (h.qty + q)), credit: a === 'kt10006' || h.credit }; return r({ ord_no: o }); }
        // k.script: 미체결 조회 응답을 차례로 흉내(open 살아 있음 · fail 조회 실패 · empty 빈 목록). 다 쓰면 체결.
        if (a === 'ka10075' && k.script?.length) { const step = k.script.shift(); if (step === 'fail') return { status: 200, data: { return_code: 7, return_msg: '서비스를 처리하는 중에 오류가 발생했습니다[1631]' } }; return r({ oso: step === 'open' ? [{ ord_no: k.book.o, oso_qty: String(k.book.q), io_tp_nm: '+매수' }] : [] }); }
        if (a === 'ka10075') return r({ oso: [] });
        if (a === 'kt00009' && k.script?.length) return r({ acnt_ord_cntr_prst_array: [{ ord_no: k.book.o, cntr_qty: '0', cntr_uv: '0', io_tp_nm: k.io, crd_deal_tp: k.crd }] });
        if (a === 'kt00009') return r({ acnt_ord_cntr_prst_array: k.book ? [{ ord_no: k.book.o, cntr_qty: String(k.book.q), cntr_uv: String(k.book.p), io_tp_nm: k.io, crd_deal_tp: k.crd }] : [] });
        if (a === 'kt10003' || a === 'kt10009') { k.cancelled = (k.cancelled || 0) + 1; return r({ ord_no: '0000999' }); }
        return r({});
    } };
    const halts = [];
    const svc = createShortStopLoss({ side: 'spot', directory: fs.mkdtempSync(path.join(os.tmpdir(), 'entry-')), http, getToken: async () => 't', enabled: () => true, entryEnabled: () => k.gate, nxtOpenEnabled: () => nxtGate, openDate: () => true,
        now: () => clock.t, log: m => halts.push(m), wait: async ms => { clock.t += ms; } });
    return { clock, k, svc, halts };
}
const entryInput = (o = {}) => ({ entry: true, code: '005930', entryBase: 'open', entryOp: 'le', entryCmp: 'prev', entryPct: '3', entryQtyMode: 'amount', entryQtyValue: '3000000', entryTicks: 10, stopOn: true, stopMode: 'pct', stopPct: 3, stopBasis: 'avg', profitOn: false,
    ticks: 10, fix: true, chasePct: 10, qtyMode: 'pct', qtyValue: 100, cancelPending: true, ...o });
const settle = async (svc, id, want) => { for (let i = 0; i < 400; i++) { const e = svc._state().entries.find(x => x.id === id); if (e && want.includes(e.status)) return e; await new Promise(r => setTimeout(r, 5)); } throw Error('상태가 ' + want + '가 되지 않음: ' + svc._state().entries.find(x => x.id === id)?.status); };

(async () => {
    // 1) 시가 진입: 시가 전 감시 → 시가 정해짐(73,000 ≤ 환산가 74,100) → 매수 주문(+10틱) → 체결 → 청산 감시 자동 등록
    {
        const { clock, k, svc } = build();
        const e = await svc.create(entryInput());
        assert.equal(e.status, '진입 대기'); assert.equal(e.threshold, 74100, '72,000 × 1.03 = 74,160 → 호가 내림 74,100');
        assert.deepEqual([e.plan.trigger, e.plan.estEntry], [71800, 74100], '예상 진입가 74,100 기준 손절 -3% = 71,877 → 호가 내림 71,800');
        await svc.step(); assert.equal(k.orders.length, 0, '08:50 시가 전: 주문 없음');
        clock.t = T('08:57:00'); await svc.step(); clock.t = T('08:59:50'); await svc.step();
        assert.equal(svc._state().entries[0].seen.pre, true, '시가 전을 본 기록');
        k.open = 73000; clock.t = T('09:00:10'); await svc.step();
        const done = await settle(svc, e.id, ['체결완료', '실패', '확인 필요']);
        assert.equal(done.status, '체결완료'); assert.equal(k.orders.length, 1);
        assert.deepEqual([k.orders[0].stk_cd, k.orders[0].ord_uv, k.orders[0].ord_qty, k.orders[0].trde_tp, k.orders[0].dmst_stex_tp], ['005930', '74000', '40', '0', 'SOR'], '시가 73,000 + 10틱(100원) = 74,000, 3,000,000원 ÷ 74,000 = 40주, SOR');
        const w = svc._state().watches[0];
        assert.ok(w && w.fromEntry === e.id && w.lotKey === '005930:cash' && w.status === '감시중', '청산 감시 건 자동 등록');
        assert.deepEqual([w.avgPrice, w.trigger, w.qtyMode, w.shares], [74000, 71700, 'pct', 40], '손절 %는 진입 평균체결가 74,000 기준(-3% = 71,780 → 호가 내림 71,700), 수량은 보유 40주의 100%');
        const pub = svc.snapshot().watches.map(x => [x.id === e.id, !!x.entry, x.status]); assert.deepEqual(pub, [[false, false, '감시중'], [true, true, '체결완료']], '목록에 청산 건과 진입 건이 함께');
    }
    // 1-2) 전일종가(2026-12-18 사용자 결정): 키움 기준가(72,000)가 아니라 전 거래일 마지막 분봉(74,000). 74,000 × 1.03 = 76,220 → 호가 내림 76,200
    {
        const { k, svc } = build(); k.prevLast = 74000;
        const e = await svc.create(entryInput()); assert.equal(e.threshold, 76200); assert.equal(e.prevClose, 74000);
        assert.equal((await svc.entryQuote('005930')).prev, 74000, '시세 미리보기도 같은 값');
    }
    // 1-3) 못 읽으면 기준가로 대신하지 않는다: 등록은 거절(화면 메시지), 판정 중 못 읽으면 판정 칸 · 기록에 알리고 주문하지 않으며, 읽히면 판정을 이어 간다
    {
        const { clock, k, svc } = build({ start: '08:50:00' }); k.prevFail = true;
        await assert.rejects(svc.create(entryInput()), /전일종가를 읽지 못해 등록할 수 없습니다/);
        k.prevFail = false; const e = await svc.create(entryInput({ entryUntil: '2026-12-08' })); k.prevFail = true;
        clock.t = T('08:57:00', '2026-12-08'); await svc.step(); clock.t = T('08:59:50', '2026-12-08'); await svc.step();
        k.open = 73000; clock.t = T('09:00:10', '2026-12-08'); await svc.step();
        const cur = svc._state().entries[0];
        assert.equal(k.orders.length, 0); assert.match(cur.lastCheck.text, /전일종가 없음 · 전일 마지막 분봉을 읽지 못했습니다/); assert.equal(cur.log.filter(x => x.kind === '알림').length, 1, '기록에는 하루 한 번');
        k.prevFail = false; clock.t = T('09:01:30', '2026-12-08'); await svc.step();
        const done = await settle(svc, e.id, ['체결완료', '실패', '확인 필요']); assert.equal(done.status, '체결완료'); assert.equal(k.orders.length, 1, '읽히자 판정 · 주문');
    }
    // 1-4) 장 끝나고(20:01) 진입 대기 종목의 마지막 가격을 미리 읽어 두면 다음 날 판정 때는 다시 읽지 않는다. 읽지 못하면 그날 밤에 알린다
    {
        const { clock, k, svc } = build({ start: '15:00:00' }); k.prevLast = 74000;
        const e = await svc.create(entryInput({ entryUntil: '2026-12-08' })); const before = k.prevCalls;
        clock.t = T('20:00:30'); await svc.step(); assert.equal(k.prevCalls, before, '20:00 정각 직후에는 아직 읽지 않음');
        k.prevLast = 75000; clock.t = T('20:01:10'); await svc.step(); assert.equal(k.prevCalls, before + 1, '20:01 이후 한 번 읽음'); await svc.step(); assert.equal(k.prevCalls, before + 1, '같은 날 밤 다시 읽지 않음');
        clock.t = T('08:57:00', '2026-12-08'); await svc.step(); clock.t = T('08:59:50', '2026-12-08'); await svc.step(); k.open = 73000; clock.t = T('09:00:10', '2026-12-08'); await svc.step();
        assert.equal(k.prevCalls, before + 1, '다음 날 판정에는 미리 읽은 값을 씀'); const done = await settle(svc, e.id, ['체결완료', '실패', '확인 필요']); assert.equal(done.status, '체결완료');
        assert.equal(k.orders[0].ord_uv, '74000', '시가 73,000 + 10틱, 환산가 75,000 × 1.03 = 77,250 → 77,200 이하 조건 충족');
    }
    {
        const { clock, k, svc } = build({ start: '15:00:00' }); await svc.create(entryInput({ entryUntil: '2026-12-08' })); k.prevFail = true;
        clock.t = T('20:01:10'); await svc.step();
        const cur = svc._state().entries[0]; assert.match(cur.lastCheck.text, /전일 마지막 분봉을 읽지 못했습니다/); assert.equal(cur.log.filter(x => x.kind === '알림').length, 1);
    }
    // 1-4b) 장중 등록은 어제까지(20261206), 장 끝난 20:01 뒤 등록은 오늘까지(20261207)의 마지막 분봉을 읽는다(오늘 종가는 장이 끝나야 정해짐)
    {
        const a = build({ start: '11:00:00' }); await a.svc.create(entryInput()); assert.deepEqual(a.k.baseDts, ['20261206']);
        const b = build({ start: '20:30:00' }); await b.svc.create(entryInput({ entryUntil: '2026-12-08' })); assert.deepEqual(b.k.baseDts, ['20261207']);
    }
    // 1-5) 기준가와 30%를 넘게 다르면(액면분할 · 권리락 가능) 쓰지 않고 알린다
    {
        const { k, svc } = build(); k.prevLast = 144000;
        await assert.rejects(svc.create(entryInput()), /30% 넘게 달라 쓰지 않습니다/);
    }
    // 2) 진입 주문 스위치가 꺼져 있으면(기본) 조건이 맞아도 주문하지 않는다
    {
        const { clock, k, svc } = build({ gate: false });
        const e = await svc.create(entryInput());
        clock.t = T('08:57:00'); await svc.step(); k.open = 73000; clock.t = T('09:00:10'); await svc.step(); await new Promise(r => setTimeout(r, 50));
        assert.equal(k.orders.length, 0, '진입 주문 off: 주문 없음'); assert.equal(svc._state().entries[0].status, '진입 대기');
        assert.match(svc._state().entries[0].lastCheck.text, /진입 주문 off/); assert.equal(svc.snapshot().entryEnabled, false);
        void e;
    }
    // 3) 놓치면 그날 종료: 시가가 이미 정해진 뒤 처음 보면(서버가 꺼져 있었음) 주문하지 않고 만료
    {
        const { clock, k, svc } = build(); await svc.create(entryInput()); k.open = 73000;
        clock.t = T('09:05:00'); await svc.step(); await new Promise(r => setTimeout(r, 30));
        const e = svc._state().entries[0]; assert.equal(k.orders.length, 0); assert.equal(e.status, '만료'); assert.ok(e.log.some(l => l.kind === '시가 놓침'));
    }
    // 4) 조건 밖이면 주문하지 않고 유효기간 마지막 날이라 만료, 이틀짜리면 다음 거래일에 다시 본다
    {
        const { clock, k, svc } = build(); await svc.create(entryInput({ entryUntil: '2026-12-08' }));
        clock.t = T('08:57:00'); await svc.step(); k.open = 75000; clock.t = T('09:00:10'); await svc.step(); await new Promise(r => setTimeout(r, 30));
        const e = svc._state().entries[0]; assert.equal(k.orders.length, 0); assert.equal(e.status, '진입 대기', '유효기간이 남아 있어 다음 거래일에 다시 판정'); assert.equal(e.seen.judged, true);
        k.open = 0; clock.t = T('08:57:00', '2026-12-08'); await svc.step(); k.open = 74000; clock.t = T('09:00:10', '2026-12-08'); await svc.step();
        const done = await settle(svc, e.id, ['체결완료', '실패', '확인 필요']); assert.equal(done.status, '체결완료'); assert.equal(k.orders.length, 1, '다음 날 시가 74,000 ≤ 74,100 → 진입');
    }
    // 5) 시가 기준을 오늘 시가가 지난 뒤 오늘로 등록하면 서버도 막는다(화면 경고와 별개)
    {
        const { clock, k, svc } = build(); k.open = 73000; clock.t = T('10:30:00');
        await assert.rejects(() => svc.create(entryInput()), /이미 시가가 지났습니다/);
        const f = await svc.create(entryInput({ entryUntil: '2026-12-08' })); assert.equal(f.until, '2026-12-08', '내일 이후로 두면 등록');
        await assert.rejects(() => svc.create(entryInput({ entryBase: 'price' , entryUntil: '2026-12-07' })).then(() => { clock.t = T('20:10:00'); return svc.create(entryInput({ entryBase: 'price' })); }), /장은 이미 끝났/);
    }
    // 6) 현재가 기준: 장중 조건이 처음 맞는 순간 진입(상한가로 매수), ≧ · < · > 비교도 읽는다
    {
        const { clock, k, svc } = build({ start: '10:00:00' }); k.price = 76000;
        const e = await svc.create(entryInput({ entryBase: 'price', entryOp: 'le', entryUpper: true, entryQtyMode: 'shares', entryQtyValue: 5, stopOn: false, profitOn: false }));
        await svc.step(); assert.equal(k.orders.length, 0, '현재가 76,000 > 환산가 74,100: 아직'); clock.t += 4000; k.price = 74000; await svc.step();
        const done = await settle(svc, e.id, ['체결완료', '실패', '확인 필요']); assert.equal(done.status, '체결완료');
        assert.deepEqual([k.orders[0].ord_uv, k.orders[0].ord_qty], ['93600', '5'], '상한가로 매수: 상한가 지정가 5주');
        assert.equal(svc._state().watches.length, 0, '청산 조건을 끄고 등록한 진입 건은 청산 감시를 만들지 않음');
    }
    // 7) 매수 접수 확인: 체결현황에 대주매수상환이 보이면 매수로 보지 않고 즉시 취소 + 현물 감시 전체 중지
    {
        const { clock, k, svc, halts } = build({ io: '대주매수상환', crd: '유통대주매수상환' }); const e = await svc.create(entryInput());
        clock.t = T('08:57:00'); await svc.step(); k.open = 73000; clock.t = T('09:00:10'); await svc.step();
        const done = await settle(svc, e.id, ['실패', '확인 필요', '체결완료']); assert.notEqual(done.status, '체결완료');
        assert.ok(k.cancelled >= 1, '확인되지 않아 즉시 취소'); assert.equal(svc._state().halted, true); assert.equal(svc._state().watches.length, 0);
        void halts;
    }
    // 8) 보유 중 추가 진입: 기존 % 감시가 진입 체결분을 이중으로 가져가지 않고, 새 청산 건의 % 는 보유 합산(가능수량 − 다른 건 할당)으로 계산
    {
        const { clock, k, svc } = build({ hold: { qty: 10, avg: 70000 } });
        await svc.step(); const old = await svc.create({ lotKey: '005930:cash', stopOn: true, stopMode: 'price', trigger: 60000, profitOn: false, ticks: 10, fix: true, chasePct: 10, qtyMode: 'pct', qtyValue: 50, cancelPending: true });
        assert.deepEqual([svc._state().watches[0].shares, svc._state().watches[0].baseQty], [5, 10]);
        const e = await svc.create(entryInput({ entryQtyMode: 'shares', entryQtyValue: 5, qtyValue: 50 }));
        clock.t = T('08:57:00'); await svc.step(); k.open = 73000; clock.t = T('09:00:10'); await svc.step();
        const done = await settle(svc, e.id, ['체결완료', '실패', '확인 필요']); assert.equal(done.status, '체결완료');
        const [a, b] = svc._state().watches; const lot = svc.snapshot().lots[0];
        assert.equal(lot.qty, 15); assert.equal(a.baseQty, 15, '기존 % 건 기준 수량을 체결 수량만큼 올림'); assert.equal(a.shares, 5, '기존 건 주 수 그대로');
        assert.equal(b.fromEntry, e.id); assert.equal(b.shares, 5, '새 건 50% = (보유 15 − 기존 할당 5 = 10)의 절반 5주(보유 합산)');
        void old;
    }
    // 9) 다시 감시 체크: 만료된 진입 건은 그 날 하루만 새로 유효(20:00 뒤면 다음 거래일)
    {
        const { clock, k, svc } = build(); const e = await svc.create(entryInput({ entryBase: 'price' })); void k;
        clock.t = T('20:05:00'); await svc.step(); assert.equal(svc._state().entries[0].status, '만료');
        clock.t = T('21:00:00'); const r = await svc.setEnabled(e.id, true); assert.deepEqual([r.status, r.until], ['진입 대기', '2026-12-08'], '20:00 뒤 다시 켜면 다음 거래일 하루');
        clock.t = T('07:30:00', '2026-12-08'); svc.setEnabled(e.id, false); const x = svc._state().entries[0]; x.status = '만료'; const r2 = await svc.setEnabled(e.id, true); assert.equal(r2.until, '2026-12-08', '장 전에 켜면 그 날');
    }
    // 10) 입력 검사: 상한가 밖 환산가 · 잘못된 종목
    {
        const { svc } = build();
        await assert.rejects(() => svc.create(entryInput({ entryPct: '49' })), /상한가/); await assert.rejects(() => svc.create(entryInput({ code: '' })), /종목을 고르세요/);
        await assert.rejects(() => svc.create(entryInput({ entryQtyValue: '0' })), /금액을 입력/);
    }
    // 11) 서버 재시작: 주문 전에 멈춘 "진입 중" 건은 다시 발동하지 않고 확인 필요, 주문이 나간 건은 추적을 이어 가 체결 · 청산 감시 등록까지
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-rs-'));
        fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ watches: [], halted: false, entries: [
            { id: 'a1', entry: true, code: '005930', name: '삼성전자', status: '진입 중', enabled: false, base: 'open', op: 'le', cmp: 'prev', pct: 3, qtyMode: 'shares', qtyValue: 3, ticks: 10, until: '2026-12-07', orders: [{ ex: 'KRX', qty: 3, ordNos: [], filled: 0, state: '주문' }], log: [], firePrice: 73000 },
            { id: 'b2', entry: true, code: '005930', name: '삼성전자', status: '진입 중', enabled: false, base: 'open', op: 'le', cmp: 'prev', pct: 3, qtyMode: 'shares', qtyValue: 3, ticks: 10, until: '2026-12-07', orders: [{ ex: 'KRX', qty: 3, ordNos: ['0000701'], filled: 0, state: '주문' }], log: [], firePrice: 73000, qtyBefore: 0, exitInput: null }] }));
        const clock = { t: T('09:30:00') }, held = { qty: 3 };
        const r = d => ({ status: 200, data: { return_code: 0, ...d } });
        const http = { post: async (u, body, { headers }) => { const a = headers['api-id'];
            if (a === 'ka00001') return r({ acctNo: '3699577211' }); if (a === 'kt00018') return r({ acnt_evlt_remn_indv_tot: [{ stk_cd: 'A005930', stk_nm: '삼성전자', crd_tp: '00', crd_tp_nm: '', crd_loan_dt: '', rmnd_qty: '3', trde_able_qty: '3', pur_pric: '73000', pur_amt: '219000', cur_prc: '73000', evltv_prft: '0', prft_rt: '0' }] });
            if (a === 'ka10080') return r({ stk_min_pole_chart_qry: [{ cntr_tm: '20000101195900', cur_prc: '+72000' }] }); if (a === 'ka10001') return r({ cur_prc: '+73000', trde_qty: '1', base_pric: '72000', upl_pric: '+93600', lst_pric: '-50400' }); if (a === 'ka10075') return r({ oso: [] });
            if (a === 'kt00009') return r({ acnt_ord_cntr_prst_array: [{ ord_no: '0000701', cntr_qty: '3', cntr_uv: '73000', io_tp_nm: '현금매수', crd_deal_tp: '' }] }); return r({}); } };
        const svc = createShortStopLoss({ side: 'spot', directory: dir, http, getToken: async () => 't', enabled: () => true, entryEnabled: () => true, openDate: () => true, now: () => clock.t, log: () => {}, wait: async ms => { clock.t += ms; } });
        const [a, b] = svc._state().entries; assert.deepEqual([a.status, a.enabled], ['확인 필요', false], '주문 전에 멈춘 건은 다시 발동하지 않음'); void held;
        svc.start(); const done = await settle(svc, 'b2', ['체결완료', '실패', '확인 필요']); svc.stop(); assert.equal(done.status, '체결완료'); assert.equal(b.filled, 3);
    }
    // 12) 신용(융자) 진입(2026-12-05 사용자 요청): kt10006으로 매수, 신용 매수로 확인, 체결 뒤 그 융자 행(대출일 포함)에 청산 감시 건 등록
    {
        const { clock, k, svc } = build({ io: '신용매수', crd: '유통융자' }); const e = await svc.create(entryInput({ entryCredit: true }));
        assert.equal(e.kind, 'loan', '신용 진입 건은 목록에서 융자(빨강)로 보임');
        clock.t = T('08:57:00'); await svc.step(); k.open = 73000; clock.t = T('09:00:10'); await svc.step();
        const done = await settle(svc, e.id, ['체결완료', '실패', '확인 필요']); assert.equal(done.status, '체결완료');
        assert.deepEqual([k.orders.length, (k.credOrders || []).length], [0, 1], '신용은 kt10006, 현금 kt10000은 쓰지 않음'); assert.equal(k.credOrders[0].crd_deal_tp, undefined, '공식 명세에 없는 신용구분은 보내지 않음');
        const w = svc._state().watches[0]; assert.deepEqual([w.kind, w.loanRaw, w.loanDt, w.lotKey, w.fromEntry], ['loan', '20261209', '2026-12-09', '005930:20261209', e.id], '새 융자 행에 청산 감시 건(매도는 신용 매도 kt10007 · 대출일)');
    }
    // 13) 현금 진입인데 체결현황에 신용매수가 보이면 현금 매수로 인정하지 않는다(반대로 신용 진입에 현금매수가 보여도 마찬가지)
    for (const [credit, io, crd] of [[false, '신용매수', '유통융자'], [true, '현금매수', '']]) {
        const { clock, k, svc } = build({ io, crd }); const e = await svc.create(entryInput({ entryCredit: credit }));
        clock.t = T('08:57:00'); await svc.step(); k.open = 73000; clock.t = T('09:00:10'); await svc.step();
        const done = await settle(svc, e.id, ['실패', '확인 필요', '체결완료']); assert.notEqual(done.status, '체결완료', credit + ' ' + io); assert.equal(svc._state().halted, true);
    }
    // 13-2) 09:00 경계(2026-12-08): 보류 시간대(08:50~09:00)에 시작한 판정이 시가를 받아도 거래소 없는 주문을 내지 않고 다음 판정에서 낸다
    {
        const { clock, k, svc } = build();
        const e = await svc.create(entryInput());
        clock.t = T('08:57:00'); await svc.step();
        k.open = 73000; clock.t = T('08:59:59'); await svc.step();
        await new Promise(r => setTimeout(r, 50));
        assert.deepEqual([k.orders.length, svc._state().entries[0].status], [0, '진입 대기'], '보류 시간대에는 주문하지 않는다');
        clock.t = T('09:00:01'); await svc.step();
        const done = await settle(svc, e.id, ['체결완료', '실패', '확인 필요']);
        assert.deepEqual([done.status, k.orders.length, k.orders[0].dmst_stex_tp], ['체결완료', 1, 'SOR']);
    }
    // 13-3) NXT 시가(2026-12-08): 기본은 잠겨 있어 등록할 수 없다
    {
        const { svc } = build({ start: '07:52:00' });
        await assert.rejects(() => svc.create(entryInput({ entryBase: 'nxtopen' })), /NXT 시가 진입은 이 서버에서 켜지 않았습니다/);
    }
    // 13-4) NXT 시가를 켠 경우: 08:00 전 값(전날 값이 남아 있어도)은 판정하지 않고, 08:00 뒤 새 시가가 생기면 NXT로 주문한다
    {
        const { clock, k, svc } = build({ start: '07:52:00', nxtGate: true });
        k.nx = { open: 71000, volume: 5000 };
        const e = await svc.create(entryInput({ entryBase: 'nxtopen' }));
        await svc.step(); assert.equal(svc._state().entries[0].seen.pre, true);
        clock.t = T('08:00:02'); await svc.step(); await new Promise(r => setTimeout(r, 30));
        assert.deepEqual([k.orders.length, svc._state().entries[0].status], [0, '진입 대기'], '전날 값 그대로면 판정하지 않는다');
        // KRX와 같은 문제(2026-12-04): 거래량은 시가 신호가 아니다. 전날 시가가 남은 채 거래량만 생겨도 주문하지 않는다.
        k.nx = { open: 71000, volume: 7 }; clock.t = T('08:00:03'); await svc.step(); await new Promise(r => setTimeout(r, 30));
        assert.deepEqual([k.orders.length, svc._state().entries[0].status], [0, '진입 대기'], '거래량만 바뀐 전날 시가로는 판정하지 않는다');
        k.nx = { open: 0, volume: 0 }; clock.t = T('08:00:04'); await svc.step();
        assert.equal(k.orders.length, 0, '아직 NXT 시가 없음');
        k.nx = { open: 73000, volume: 3 }; clock.t = T('08:00:09'); await svc.step();
        const done = await settle(svc, e.id, ['체결완료', '실패', '확인 필요']);
        assert.deepEqual([done.status, k.orders.length, k.orders[0].dmst_stex_tp, k.orders[0].ord_uv], ['체결완료', 1, 'NXT', '74000']);
        assert.ok(done.log.some(l => l.kind === '판정' && /NXT 시가 73,000/.test(l.text)));
    }
    // 13-5) NXT 시가: 08:00 뒤에 처음 보면 놓침, 08:50까지 시가가 없으면 그날 종료
    {
        const a = build({ start: '07:52:00', nxtGate: true }); a.k.nx = { open: 0, volume: 0 };
        await a.svc.create(entryInput({ entryBase: 'nxtopen' }));
        a.k.nx = { open: 73000, volume: 10 }; a.clock.t = T('08:03:00'); await a.svc.step();
        assert.deepEqual([a.k.orders.length, a.svc._state().entries[0].status, a.svc._state().entries[0].log.some(l => l.kind === '시가 놓침')], [0, '만료', true]);
        const b = build({ start: '07:52:00', nxtGate: true }); b.k.nx = { open: 0, volume: 0 };
        await b.svc.create(entryInput({ entryBase: 'nxtopen' }));
        await b.svc.step(); b.clock.t = T('08:30:00'); await b.svc.step(); b.clock.t = T('08:50:01'); await b.svc.step();
        assert.deepEqual([b.k.orders.length, b.svc._state().entries[0].status, b.svc._state().entries[0].log.some(l => l.kind === '시가 없음')], [0, '만료', true]);
    }
    // 13-6) NXT 시가: rc 0인데 모든 값이 빈 응답(2026-12-08 07:53:14 실측)은 '시가가 비워짐'으로 보지 않는다
    {
        const { clock, k, svc } = build({ start: '07:52:00', nxtGate: true });
        k.nx = { open: 71000, volume: 5000 };
        await svc.create(entryInput({ entryBase: 'nxtopen' })); await svc.step();
        k.nx = { blank: true }; clock.t = T('07:53:14'); await svc.step();
        k.nx = { open: 71000, volume: 5000 }; clock.t = T('08:00:02'); await svc.step(); await new Promise(r => setTimeout(r, 30));
        assert.deepEqual([k.orders.length, svc._state().entries[0].status], [0, '진입 대기'], '08:00 전 빈 응답 뒤에도 전날 값으로는 판정하지 않는다');
        k.nx = { blank: true }; clock.t = T('08:00:03'); await svc.step();
        k.nx = { open: 71000, volume: 5000 }; clock.t = T('08:00:04'); await svc.step(); await new Promise(r => setTimeout(r, 30));
        assert.deepEqual([k.orders.length, svc._state().entries[0].status], [0, '진입 대기'], '08:00 뒤 빈 응답 뒤에도 같다');
    }
    // 13-7) 살아 있는 주문: 미체결 조회가 실패하거나 한 번 비어 와도 '없어졌다'고 끝내지 않는다(2026-12-08 실계좌 0043763)
    {
        const { clock, k, svc } = build(); const e = await svc.create(entryInput());
        clock.t = T('08:59:50'); await svc.step(); k.script = ['open', 'open', 'fail', 'fail', 'empty', 'open', 'open']; k.open = 73000; clock.t = T('09:00:10'); await svc.step();
        const done = await settle(svc, e.id, ['체결완료', '실패', '확인 필요']);
        assert.deepEqual([done.status, k.orders.length], ['체결완료', 1]);
        assert.ok(!done.log.some(l => /미체결 수량이 없어졌습니다/.test(l.text)), '살아 있는 주문을 없어졌다고 하지 않는다');
    }
    // 14) 수능일처럼 장이 10시에 열리는 날: 시가가 10:30까지 안 나와도 기다렸다가 10:00에 나오면 진입, 10:30까지 안 나오면 그날 종료
    {
        const { clock, k, svc } = build({ start: '09:50:00' }); const e = await svc.create(entryInput());
        await svc.step(); clock.t = T('09:59:50'); await svc.step(); clock.t = T('10:20:00'); await svc.step(); assert.equal(svc._state().entries[0].seen.judged, false, '10:20에도 시가 대기'); assert.equal(svc._state().entries[0].status, '진입 대기');
        k.open = 73000; clock.t = T('10:21:00'); await svc.step();
        const done = await settle(svc, e.id, ['체결완료', '실패', '확인 필요']); assert.equal(done.status, '체결완료', '시가가 10시대에 정해져도 진입');
        const g = build({ start: '09:50:00' }); await g.svc.create(entryInput()); await g.svc.step(); g.clock.t = T('10:31:00'); await g.svc.step(); await new Promise(r => setTimeout(r, 30));
        const x = g.svc._state().entries[0]; assert.deepEqual([x.status, x.log.some(l => l.kind === '시가 없음')], ['만료', true], '10:30까지 시가가 없으면 그날 종료');
    }
    // 6-2) 단일가 시간(15:20~15:30 KRX 종가 · 15:30~15:40 NXT 애프터)에는 현재가 조건이 맞아도 진입 주문을 내지 않는다(2026-12-17 사용자 결정: 의미 없는 호가)
    for (const hm of ['15:21:00', '15:29:30', '15:35:00']) {
        const { clock, k, svc } = build({ start: hm }); k.price = 74000;
        const e = await svc.create(entryInput({ entryBase: 'price', entryOp: 'le', entryQtyMode: 'shares', entryQtyValue: 5, stopOn: false, profitOn: false }));
        await svc.step(); clock.t += 4000; await svc.step(); await new Promise(r => setTimeout(r, 30));
        assert.equal(k.orders.length, 0, hm + ' 단일가: 조건이 맞아도 주문 없음'); assert.match(svc._state().entries.find(x => x.id === e.id).lastCheck.text, /주문하지 않음/);
    }
    console.log('entry-order: 모든 확인 통과');
})().catch(error => { console.error(error); process.exit(1); });
