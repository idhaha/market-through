'use strict';
// 조건 진입 화면(2026-12-05): 진입 박스(현물만) · 접기 · 전일종가/특정가격 칸 너비 고정 · 문장 · 호가 단위 화살표 · 종목 자동완성 · 경고 말풍선(설정란 밖, 크기 불변) · 등록 · 감시 목록 행.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const express = require('express'), { chromium } = require('playwright');
const { createShortStopLoss } = require('../../short-stoploss-service');
const { createShortStopLossAccounts } = require('../../short-stoploss-accounts');

(async () => {
    const clock = { t: Date.parse('2026-12-07T10:00:00+09:00') }, k = { open: 0, price: 73000 };
    const r = d => ({ status: 200, data: { return_code: 0, ...d } });
    const spotHttp = { post: async (u, body, { headers }) => {
        const a = headers['api-id'];
        if (a === 'ka00001') return r({ acctNo: '3699577211' });
        if (a === 'kt00018') return r({ acnt_evlt_remn_indv_tot: [{ stk_cd: 'A005930', stk_nm: '삼성전자', crd_tp: '00', crd_tp_nm: '', crd_loan_dt: '', rmnd_qty: '10', trde_able_qty: '10', pur_pric: '71000', pur_amt: '710000', cur_prc: '73000', evltv_prft: '0', prft_rt: '0' }] });
        if (a === 'ka10085') return r({ acnt_prft_rt: [] });
        if (a === 'kt00005') return r({ ch_uncla: '0' });
        if (a === 'ka10001') return r({ stk_nm: body.stk_cd.startsWith('005930') ? '삼성전자' : '삼성SDI', cur_prc: '+' + k.price, trde_qty: '100', base_pric: '72000', open_pric: k.open ? '+' + k.open : '0', upl_pric: '+93600', lst_pric: '-50400' });
        if (a === 'ka10080') { const bar = (t, open, close) => ({ cntr_tm: t, open_pric: '+' + open, cur_prc: '+' + close }); return r({ stk_min_pole_chart_qry: [bar('20261207080000', 72500, 72000), ...Array.from({ length: 96 }, (_, i) => bar('20261204' + String(Math.floor(i / 4)).padStart(2, '0') + String((i % 4) * 15).padStart(2, '0') + '00', 72000, 72000))] }); }
        return r({});
    } };
    const dayMa = async () => ({ rows: Array.from({ length: 40 }, (_, i) => ['202610' + String(i + 1).padStart(2, '0'), 72000, 72000]).filter(x => x[0] <= '20261031').concat([['20261204', 72000, 72000]]) });
    const shortHttp = { post: async (u, b, { headers }) => headers['api-id'] === 'kt00018' ? r({ acnt_evlt_remn_indv_tot: [] }) : headers['api-id'] === 'ka00001' ? r({ acctNo: '3699577211' }) : r({}) };
    const mk = (side, http) => createShortStopLoss({ side, directory: fs.mkdtempSync(path.join(os.tmpdir(), 'enb-')), http, getToken: async () => 't', enabled: () => false, entryEnabled: () => false, nxtOpenEnabled: () => true, openDate: () => true, now: () => clock.t, log: () => {}, dayMa, wait: async ms => { clock.t += ms; } });
    const shortSvc = mk('short', shortHttp), spotSvc = mk('spot', spotHttp), shortSvc28 = mk('short', shortHttp), spotSvc28 = mk('spot', spotHttp); // 계좌 둘(main · 28): 진입 계좌 고르기 시험
    const app = express(); app.use(express.json());
    app.get('/api/trading-session/calendar', (q, s) => s.json({ days: {} }));
    createShortStopLossAccounts([{ id: 'main', svc: shortSvc }, { id: '28', svc: shortSvc28 }]).mount(app, { allowed: () => true });
    const stocks = [{ code: '005930', name: '삼성전자', market: '코스피' }, { code: '006400', name: '삼성SDI', market: '코스피' }, { code: '028260', name: '삼성물산', market: '코스피' }];
    createShortStopLossAccounts([{ id: 'main', svc: spotSvc }, { id: '28', svc: spotSvc28 }], { base: '/api/short-stoploss/spot', searchStocks: async q => stocks.filter(x => x.name.includes(q) || x.code.includes(q)) }).mount(app, { allowed: () => true });
    app.use(express.static(path.join(__dirname, '..', '..', 'public')));
    const server = app.listen(0), port = server.address().port;
    const browser = await chromium.launch({ headless: true, channel: 'msedge' }), page = await browser.newPage({ viewport: { width: 1304, height: 880 } }); page.on('dialog', d => d.accept());
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(() => { try { localStorage.setItem('order-tab', 'spot'); localStorage.setItem('order-filter', 'spot'); } catch {} });
    try {
        await page.goto(`http://127.0.0.1:${port}/short-stoploss.html`); await page.waitForSelector('#lotsTable tbody tr.pick');
        // 1) 진입 박스: 현물에만, 처음에는 접힘 · 꺼짐 한 줄(요약)
        assert.equal(await page.isVisible('#enBox'), true);
        assert.deepEqual(await page.evaluate(() => [document.getElementById('enOn').checked, document.getElementById('enBox').classList.contains('fold'), document.getElementById('enBody').offsetHeight]), [false, true, 0], '처음에는 접힘 · 꺼짐');
        assert.equal(await page.locator('#enOffTag').count(), 0, '진입 박스에 "진입 주문 off" 글자는 없음'); assert.match(await page.getAttribute('#autoState', 'title'), /진입 주문 off/, '서버 진입 주문 스위치가 꺼져 있으면 위쪽 상태 풍선에 표시');
        const nameBox = () => page.evaluate(() => { const n = document.getElementById('fName').getBoundingClientRect(), c = document.getElementById('formCard').getBoundingClientRect(); return [Math.round(n.height * 10) / 10, Math.round(c.width)]; });
        const nameBefore = await nameBox();
        // 2) 진입 켜기: 펼쳐지고 종목 입력 · 기본값 KRX 시가 ≦ 전일종가 대비 +3.0%
        await page.check('#enOn');
        assert.deepEqual(await page.evaluate(() => [document.getElementById('enBox').classList.contains('fold'), document.getElementById('enBase').value, document.getElementById('enOp').value, document.getElementById('enCmp').value, document.getElementById('enVal').value, document.getElementById('enTicks').value]), [false, 'open', 'le', 'prev', '+3.0', '10']);
        assert.equal(await page.evaluate(() => document.getElementById('enSearch').closest('#fName') !== null), true, '진입 종목 입력은 설정란 맨 위 종목 줄에 있음(진입 박스 안 별도 줄 없음)');
        assert.deepEqual(await nameBox(), nameBefore, '진입을 켜도 종목 줄 높이 · 설정란 폭 불변');
        assert.deepEqual(await page.$$eval('#enBase option', o => o.map(x => x.textContent + (x.disabled ? '(잠김)' : ''))), ['KRX 시가', 'NXT 시가', '현재가'], 'NXT 시가 선택 가능');
        assert.deepEqual(await page.$$eval('#enOp option', o => o.map(x => x.textContent)), ['≦', '<', '≧', '>']);
        // 3) 자동완성: 두 글자 → 후보 3개, 화살표 ↓ · Enter로 삼성SDI 선택 → 종목 시세 읽음
        await page.fill('#enSearch', '삼성'); await page.waitForSelector('#enList div'); assert.deepEqual(await page.$$eval('#enList div', d => d.map(x => x.querySelector('b').textContent)), ['삼성전자', '삼성SDI', '삼성물산']);
        await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.__ssEntry().target?.code === '006400');
        assert.deepEqual(await nameBox(), nameBefore, '종목을 고른 뒤에도 종목 줄 높이 불변'); assert.equal(await page.locator('#fName .pill.krx').count(), 1, '고른 종목의 KRX · NXT 표시가 입력 칸 앞에 보임');
        assert.equal(await page.inputValue('#enSearch'), '삼성SDI 006400'); assert.equal(await page.isVisible('#enList'), false);
        // 진입 계좌(2026-12-05): 계좌가 둘 이상이면 진입 박스에 계좌 칸이 보이고, 고르기 전에는 경고 · 조건 추가 꺼짐
        assert.equal(await page.isVisible('#enAcct'), true); assert.deepEqual(await page.$$eval('#enAcct option', o => o.map(x => x.value)), ['', 'main', '28']);
        await page.waitForFunction(() => window.__ssEntry().warn?.anchor === 'enAcct'); assert.equal(await page.isDisabled('#addBtn'), true); assert.equal(await page.textContent('#enWarn'), '진입 계좌를 고르세요');
        await page.selectOption('#enAcct', 'main'); await page.waitForFunction(() => !window.__ssEntry().warn);
        // 현금 · 신용: 진입 박스 제목줄(계좌 칸 옆) 라디오, 기본 현금, 신용을 고르면 요청에 실림. '구분' 글자 없음
        assert.equal(await page.evaluate(() => document.getElementById('enAcct').closest('.box.en > .row') !== null && document.querySelector('input[name="enCredit"]').closest('.box.en > .row') !== null && !document.getElementById('enBox').textContent.includes('구분')), true);
        assert.deepEqual(await page.$$eval('input[name="enCredit"]', r => r.map(x => [x.value, x.checked])), [['cash', true], ['credit', false]]);
        // 4) 문장: 전일종가 72,000 × 1.03 = 74,160 → 호가 내림 74,100 이하
        await page.waitForFunction(() => /74,100원/.test(document.getElementById('enCalc').textContent));
        assert.equal(await page.textContent('#enCalc'), 'KRX 시가가 74,100원(전일종가 72,000 +3.0%) 이하이면 매수');
        await page.selectOption('#enOp', 'ge'); assert.equal(await page.textContent('#enCalc'), 'KRX 시가가 74,200원(전일종가 72,000 +3.0%) 이상이면 매수', '≧는 호가 올림'); await page.selectOption('#enOp', 'le');
        await page.selectOption('#enBase', 'price'); assert.match(await page.textContent('#enCalc'), /^현재가가 74,100원/);
        // 5) 전일종가 ↔ 특정가격: 칸 너비 · 설정란 크기 불변, 특정가격은 호가 단위 화살표
        const geo = () => page.evaluate(() => { const q = id => { const b = document.getElementById(id).getBoundingClientRect(); return [Math.round(b.width * 10) / 10, Math.round(b.height * 10) / 10]; }; return { form: q('formCard'), box: q('enBox'), val: q('enVal'), unit: q('enUnit'), calcRow: (b => [Math.round(b.width * 10) / 10, Math.round(b.height * 10) / 10])(document.getElementById('enCalc').parentElement.getBoundingClientRect()), sw: document.getElementById('formCard').scrollWidth - document.getElementById('formCard').clientWidth }; });
        const g1 = await geo(); await page.selectOption('#enCmp', 'price'); await page.fill('#enVal', '49,950'); const g2 = await geo();
        assert.deepEqual(g2, g1, '전일종가 대비 ↔ 특정가격 대비를 바꿔도 칸 · 설정란 크기가 같음');
        assert.equal(await page.textContent('#enUnit'), '원'); await page.click('#enUp'); assert.equal(await page.inputValue('#enVal'), '50,000', '49,950 ↑ 50,000'); await page.click('#enUp'); assert.equal(await page.inputValue('#enVal'), '50,100'); await page.click('#enDown'); await page.click('#enDown'); assert.equal(await page.inputValue('#enVal'), '49,950', '50,000 ↓ 49,950(단위 50원)');
        await page.fill('#enVal', '73,000'); await page.selectOption('#enCmp', 'prev'); assert.equal(await page.inputValue('#enVal'), '+3.0'); assert.deepEqual(await geo(), g1);
        // 5-1) 이평 기준(2026-12-13): 값 칸 · 화살표는 숨기고 자리는 그대로, 문장에 지금 이평값
        assert.deepEqual(await page.$$eval('#enCmp option', o => o.map(x => x.textContent)), ['전일종가 대비', '특정가격 대비', '15분봉 2이평', '실시간 5이평', '실시간 10이평', '실시간 20이평']);
        for (const [v, name, price] of [['ma5', '실시간 5이평', '72,100'], ['ma10', '실시간 10이평', '72,000'], ['ma20', '실시간 20이평', '72,000'], ['m15x88', '15분봉 2이평', '72,000']]) {
            await page.selectOption('#enCmp', v); await page.waitForFunction(p => document.getElementById("enCalc").textContent.includes(p), price);
            assert.equal(await page.textContent('#enCalc'), `현재가가 ${name}(지금 ${price}원) 이하이면 매수`);
            assert.deepEqual(await page.evaluate(() => ['enVal', 'enUp', 'enDown'].map(id => getComputedStyle(document.getElementById(id)).visibility)), ['hidden', 'hidden', 'hidden']);
            assert.deepEqual(await geo(), g1, '이평 기준에서도 설정란 크기 불변');
        }
        await page.selectOption('#enCmp', 'prev'); assert.equal(await page.inputValue('#enVal'), '+3.0'); assert.equal(await page.isVisible('#enVal'), true);
        // 6) 경고: 시가 기준 + 오늘 유효기간인데 오늘 시가가 이미 지남 → 설정란 왼쪽 바깥 흰 바탕 · 붉은 글씨 말풍선, 조건 추가 꺼짐, 크기 불변
        // NXT 시가: 장중(10:00)에는 유효기간 기본값이 다음 거래일, 오늘로 바꾸면 경고
        await page.selectOption('#enBase', 'nxtopen'); assert.match(await page.textContent('#enCalc'), /^NXT 시가가 74,100원/); assert.equal(await page.inputValue('#enUntil'), '2026-12-08');
        await page.fill('#enUntil', '2026-12-07'); assert.equal(await page.textContent('#enWarn'), '오늘은 이미 NXT 시가가 지났습니다. 진입 유효기간을 다음 거래일로 하세요'); await page.fill('#enUntil', '2026-12-08');
        await page.selectOption('#enBase', 'open'); k.open = 73000; await page.evaluate(() => document.querySelector('#refreshBtn').click()); await page.waitForTimeout(300);
        await page.waitForFunction(() => document.getElementById('enSearch').value && window.__ssEntry().target); await page.evaluate(() => window.__ssEntry()); // 시세 새로 읽기
        await page.click('#enSearch'); await page.fill('#enSearch', '삼성SDI'); await page.keyboard.press('Enter'); await page.waitForFunction(() => window.__ssEntry().target?.open === 73000);
        const w1 = await page.evaluate(() => { const w = document.getElementById('enWarn'), f = document.getElementById('formCard').getBoundingClientRect(), b = w.getBoundingClientRect(), c = getComputedStyle(w); return { hidden: w.hidden, text: w.textContent, pos: c.position, bg: c.backgroundColor, color: c.color, left: b.right <= f.left, add: document.getElementById('addBtn').disabled }; });
        assert.equal(await page.inputValue('#enUntil'), '2026-12-08', '오늘 시가가 지났으면 유효기간 기본값은 다음 거래일(2026-12-08)'); assert.equal(w1.hidden, true, '다음 거래일이 기본이라 경고 없음'); await page.fill('#enUntil', '2026-12-07');
        // 진입 유효 달력(2026-12-14): 시작 날짜 색은 주문 유효기간과 같고, 달력 버튼으로 고른다(휴장일은 직전 거래일로 · 고른 값은 자동 기본값이 덮지 않음)
        const color = id => page.evaluate(i => getComputedStyle(document.getElementById(i)).color, id);
        assert.equal(await color('enFrom'), await color('fromDay'), '시작 날짜 색');
        assert.equal(await page.isVisible('#enCal'), false); await page.click('#enCalBtn'); assert.equal(await page.isVisible('#enCal'), true);
        const calBox = await page.locator('#enCal').boundingBox(); assert.ok(calBox.y >= 0 && calBox.x >= 0 && calBox.y + calBox.height <= 880, '달력이 화면 안에 보임 ' + JSON.stringify(calBox));
        assert.deepEqual(await page.evaluate(() => { const c = document.getElementById('enCal'), i = document.getElementById('enUntil').getBoundingClientRect(); return [c.getBoundingClientRect().top >= i.bottom, c.scrollWidth <= c.clientWidth]; }), [true, true], '달력은 날짜 칸 아래에 열리고 글자가 넘치지 않음');
        await page.screenshot({ path: path.join(os.tmpdir(), 'entry-cal.png') });
        const pickDay = d => page.locator('#enCal .grid button', { hasText: new RegExp('^' + d + '$') }).click();
        await pickDay(12); assert.equal(await page.inputValue('#enUntil'), '2026-12-11', '토요일을 고르면 직전 거래일'); assert.equal(await page.isVisible('#enCal'), false); assert.match(await page.textContent('#enCalNote'), /휴장일/);
        await page.waitForTimeout(1300); assert.equal(await page.inputValue('#enUntil'), '2026-12-11', '고른 값은 그대로');
        await page.click('#enCalBtn'); await page.mouse.click(1000, 8); assert.equal(await page.isVisible('#enCal'), false, '밖을 누르면 닫힘');
        await page.evaluate(() => { const u = document.getElementById('enUntil'); u.value = '2026-12-07'; u.dataset.auto = '0'; u.dispatchEvent(new Event('change')); });
        const w2 = await page.evaluate(() => { const w = document.getElementById('enWarn'), f = document.getElementById('formCard').getBoundingClientRect(), b = w.getBoundingClientRect(), c = getComputedStyle(w); return { hidden: w.hidden, text: w.textContent, pos: c.position, bg: c.backgroundColor, color: c.color, left: b.right <= f.left, add: document.getElementById('addBtn').disabled }; });
        assert.deepEqual(w2, { hidden: false, text: '오늘은 이미 시가가 지났습니다. 진입 유효기간을 다음 거래일로 하면 그날 시가부터 판정합니다', pos: 'fixed', bg: 'rgb(255, 255, 255)', color: 'rgb(179, 38, 30)', left: true, add: true });
        assert.deepEqual(await geo(), g1, '경고가 떠도 설정란 크기 불변');
        await page.fill('#enUntil', '2026-12-08'); assert.equal(await page.isHidden('#enWarn'), true, '내일 이후로 두면 경고 사라짐'); assert.equal(await page.isDisabled('#addBtn'), false);
        // 6-1) 자동완성: Enter로 고르면 목록이 닫히고, 한글 조합 중 Enter(조합 확정 input이 뒤따름)여도 다시 열리지 않는다
        await page.fill('#enSearch', '삼성'); await page.waitForFunction(() => document.getElementById('enList') && !document.getElementById('enList').hidden);
        await page.keyboard.press('Enter'); await page.waitForTimeout(400);
        assert.equal(await page.evaluate(() => document.getElementById('enList').hidden), true, 'Enter로 고르면 목록이 닫힘');
        await page.fill('#enSearch', '삼성'); await page.waitForFunction(() => !document.getElementById('enList').hidden);
        await page.evaluate(() => { const i = document.getElementById('enSearch'); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true })); i.value = '삼성'; i.dispatchEvent(new Event('compositionend', { bubbles: true })); i.dispatchEvent(new Event('input', { bubbles: true })); });
        await page.waitForTimeout(500);
        assert.equal(await page.evaluate(() => document.getElementById('enList').hidden), true, '조합 중 Enter 뒤에도 목록이 다시 열리지 않음');
        assert.match(await page.inputValue('#enSearch'), /[0-9]{6}$/, '조합 중 Enter로도 종목이 골라짐');
        await page.fill('#enSearch', '삼성SDI'); await page.waitForFunction(() => !document.getElementById('enList').hidden); await page.keyboard.press('Enter'); await page.waitForFunction(() => /006400/.test(document.getElementById('enSearch').value) && window.__ssEntry().target?.open === 73000); // 원래 종목으로 되돌림
        // 7) 등록: 청산은 손절만(기본 % 매입단가 3%) → 진입 대기 건이 감시 목록에, 예정 청산 꼬리표는 점선
        await page.check('input[name="enCredit"][value="credit"]'); await page.fill('#enAmt', '3000000'); await page.click('#addBtn');
        await page.waitForFunction(() => document.querySelectorAll('#watchTable tbody tr.pick').length === 1);
        const e = spotSvc._state().entries[0];
        assert.deepEqual([e.code, e.base, e.op, e.cmp, e.pct, e.qtyMode, e.qtyValue, e.ticks, e.until, e.status], ['006400', 'open', 'le', 'prev', 3, 'amount', 3000000, 10, '2026-12-08', '진입 대기']); assert.equal(e.credit, true, '신용 진입');
        assert.deepEqual([e.plan.stopOn, e.plan.trigger, e.plan.estEntry], [true, 71800, 74100], '예정 손절: 예상 진입가 74,100 × 0.97 = 71,877 → 71,800');
        const row = await page.evaluate(() => { const tr = document.querySelector('#watchTable tbody tr.pick'); const tags = [...tr.querySelectorAll('.cond-tags .tag')].map(t => [t.textContent, t.className.replace('tag ', '')]); return { status: tr.children[1].textContent.trim(), name: tr.querySelector('.name').textContent, tags, qty: tr.children[4].textContent, amt: tr.children[3].textContent, method: tr.children[6].textContent, last: tr.children[7].textContent }; });
        assert.deepEqual([row.status, row.tags], ['진입 대기', [['진입 시가 ≦ +3.0%', 'en'], ['≤ 71,800', 'sl dash']]]); assert.match(row.name, /삼성SDI.*융자.*진입/, '신용 진입 건은 융자 꼬리표'); assert.deepEqual([row.amt, row.method], ['예정 3,000,000', '+10틱 지정가 · 정정 안 함']); assert.match(row.qty, /^예정 약 39주$/); assert.match(row.last, /진입 주문 off/);
        // 8) 행을 누르면 진입 칸이 채워지고 수정 가능(조건 추가는 꺼짐)
        await page.click('#enOn'); await page.waitForTimeout(100); assert.equal(await page.isChecked('#enOn'), false); await page.locator('#watchTable tbody tr.pick').click();
        await page.waitForFunction(() => document.getElementById('enOn').checked && document.getElementById('enSearch').value.includes('삼성SDI'));
        assert.deepEqual(await page.evaluate(() => [document.getElementById('enBase').value, document.getElementById('enVal').value, document.getElementById('enAmt').value, document.getElementById('enUntil').value, document.getElementById('addBtn').disabled, document.getElementById('editBtn').disabled, document.getElementById('formMode').textContent]), ['open', '+3.0', '3,000,000', '2026-12-08', true, false, '진입 건 수정 (진입 대기)']);
        await page.fill('#enAmt', '4000000'); await page.click('#editBtn'); await page.waitForTimeout(600); assert.equal(spotSvc._state().entries[0].qtyValue, 4000000, '수정이 서버에 저장됨');
        // 9) 감시 체크 끄기 · 켜기
        const box = page.locator('#watchTable tbody tr.pick input[type=checkbox]');
        await box.uncheck(); await page.waitForFunction(() => /중지/.test(document.querySelector('#watchTable tbody tr.pick').children[1].textContent)); assert.equal(spotSvc._state().entries[0].status, '중지');
        await box.check(); await page.waitForFunction(() => /진입 대기/.test(document.querySelector('#watchTable tbody tr.pick').children[1].textContent));
        // 10) 기록 창 · 삭제(진입 건도 같은 길로)
        await page.locator('#watchTable tbody tr.pick button', { hasText: '기록' }).click(); await page.waitForSelector('#logModal:not([hidden])');
        assert.match(await page.textContent('#logTitle'), /삼성SDI/); assert.match(await page.textContent('#logList'), /등록/); await page.keyboard.press('Escape');
        await page.locator('#watchTable tbody tr.pick button', { hasText: '삭제' }).click(); await page.waitForFunction(() => !document.querySelector('#watchTable tbody tr.pick'));
        assert.equal(spotSvc._state().entries.length, 0);
        // 10-1) 이평 진입 등록 → 감시 목록 꼬리표 → 행을 누르면 그 이평이 다시 선택됨
        await page.click('#enSearch'); await page.fill('#enSearch', '삼성SDI'); await page.waitForSelector('#enList div'); await page.keyboard.press('Enter'); await page.waitForFunction(() => window.__ssEntry().target?.code === '006400');
        await page.selectOption('#enCmp', 'ma20'); await page.waitForFunction(() => window.__ssEntry().target?.maCmp === 'ma20'); await page.click('#addBtn');
        await page.waitForFunction(() => document.querySelectorAll('#watchTable tbody tr.pick').length === 1);
        assert.deepEqual([spotSvc._state().entries[0].cmp, spotSvc._state().entries[0].base], ['ma20', 'open']);
        assert.equal(await page.textContent('#watchTable tbody tr.pick .cond-tags .tag'), '시가 ≦ 실20이평');
        await page.screenshot({ path: path.join(os.tmpdir(), 'entry-ma.png') });
        // 10-2) 같은 종목에 조건 하나 더(2026-12-14 사용자 지적): 등록 직후 고른 건과 같은 조건이면 '조건 추가'는 꺼지고(두 번 누름 방지), 조건을 바꾸면 켜져 새 건이 된다
        const buttons = () => page.evaluate(() => [document.getElementById('addBtn').disabled, document.getElementById('editBtn').disabled]);
        await page.waitForTimeout(1300); assert.deepEqual(await buttons(), [true, false], '같은 조건이면 추가 꺼짐');
        await page.fill('#enAmt', '2000000'); assert.equal(await page.isDisabled('#addBtn'), true, '수량만 바꾸면 추가 꺼짐(조건 수정)');
        await page.selectOption('#enCmp', 'ma10'); await page.waitForFunction(() => window.__ssEntry().target?.maCmp === 'ma10' && !document.getElementById('addBtn').disabled); assert.deepEqual(await buttons(), [false, false]);
        const blue = () => page.evaluate(() => [document.getElementById('addBtn').classList.contains('primary'), document.getElementById('editBtn').classList.contains('primary')]);
        assert.deepEqual(await blue(), [true, true], '켜진 버튼은 둘 다 파란색');
        // 값이 없는 칸(-)은 가운데, 값이 있는 칸은 그대로(2026-12-14)
        for (const id of ['lotsTable', 'watchTable']) {
            const cells = await page.$$eval(`#${id} tbody td`, l => l.map(td => [td.textContent.trim() === '-', getComputedStyle(td).textAlign]));
            assert.ok(cells.some(c => c[0]), id + ' - 칸 있음'); assert.deepEqual(cells.filter(c => c[0] !== (c[1] === 'center')), [], id + ' - 칸만 가운데');
        }
        await page.click('#addBtn'); await page.waitForFunction(() => document.querySelectorAll('#watchTable tbody tr.pick').length === 2);
        assert.deepEqual(spotSvc._state().entries.map(e => [e.code, e.cmp, e.status]), [['006400', 'ma20', '진입 대기'], ['006400', 'ma10', '진입 대기']], '먼저 등록한 건은 그대로이고 새 건이 생김');
        await page.waitForFunction(() => document.getElementById('addBtn').disabled); await page.waitForTimeout(600);
        await page.locator('#watchTable tbody tr.pick', { hasText: '실10이평' }).locator('button', { hasText: '삭제' }).click(); await page.waitForFunction(() => document.querySelectorAll('#watchTable tbody tr.pick').length === 1);
        await page.click('#enOn'); await page.selectOption('#enCmp', 'prev'); await page.locator('#watchTable tbody tr.pick').click();
        await page.waitForFunction(() => document.getElementById('enOn').checked && document.getElementById('enCmp').value === 'ma20');
        await page.locator('#watchTable tbody tr.pick button', { hasText: '삭제' }).click(); await page.waitForFunction(() => !document.querySelector('#watchTable tbody tr.pick'));
        // 11) 보유 종목(삼성전자)을 골라 진입을 켜고 다른 종목으로 바꾸기(2026-12-06 사용자 지적): 갱신(폴링)이 와도 종목 칸이 입력 칸으로 그대로 있고, 다른 종목을 고를 수 있다
        await page.reload(); await page.waitForSelector('#lotsTable tbody tr.pick');
        await page.locator('#lotsTable tbody tr.pick').first().click(); await page.waitForTimeout(200);
        await page.click('#addBtn'); await page.waitForFunction(() => document.querySelector('#watchTable tbody tr.pick')); // 예전 청산 기록 하나(삼성전자)
        await page.locator('#lotsTable tbody tr.pick').first().click();
        if (!(await page.isChecked('#enOn'))) await page.check('#enOn');
        await page.waitForFunction(() => document.getElementById('enSearch').value.includes('삼성전자'));
        const inField = () => page.evaluate(() => document.getElementById('enAcWrap').parentNode === document.getElementById('fName'));
        for (let i = 0; i < 3; i++) { await page.evaluate(() => document.querySelector('#refreshBtn').click()); await page.waitForTimeout(300); assert.equal(await inField(), true, '갱신 뒤에도 종목 칸이 입력 칸'); }
        await page.fill('#enSearch', '삼성SDI'); await page.waitForFunction(() => !document.getElementById('enList').hidden);
        await page.evaluate(() => document.querySelector('#refreshBtn').click()); await page.waitForTimeout(400);
        assert.equal(await page.inputValue('#enSearch'), '삼성SDI', '입력 중 갱신이 와도 입력한 글자가 그대로'); assert.equal(await inField(), true);
        await page.keyboard.press('Enter'); await page.waitForFunction(() => document.getElementById('enSearch').value.includes('006400'));
        for (let i = 0; i < 2; i++) { await page.evaluate(() => document.querySelector('#refreshBtn').click()); await page.waitForTimeout(300); assert.equal(await inField(), true); assert.match(await page.inputValue('#enSearch'), /006400/, '고른 종목이 갱신에도 유지'); }
        // 12) 위 상태에서 감시 목록의 예전 기록(삼성전자)을 골라 진입을 켜면 그 기록의 종목(삼성전자)이 진입 종목이 된다
        await page.locator('#watchTable tbody tr.pick').first().click(); await page.waitForTimeout(200);
        assert.equal(await page.isChecked('#enOn'), false, '청산 기록을 고르면 진입 체크는 꺼짐');
        await page.check('#enOn'); await page.waitForFunction(() => document.getElementById('enSearch').value.includes('005930'));
        for (let i = 0; i < 2; i++) { await page.evaluate(() => document.querySelector('#refreshBtn').click()); await page.waitForTimeout(300); assert.match(await page.inputValue('#enSearch'), /005930/, '갱신이 와도 기록의 종목이 유지'); assert.equal(await inField(), true); }
        // 13) 전체 삭제 체크(2026-12-16): 체크하면 확인 뒤 목록의 처리 중이 아닌 건을 모두 지우고 체크는 바로 풀린다
        assert.ok(await page.$('#watchDelAll'), '전체 삭제 체크 있음'); assert.equal(await page.isDisabled('#watchDelAll'), false);
        await page.check('#watchDelAll', { force: true }).catch(() => {}); await page.waitForFunction(() => !document.querySelector('#watchTable tbody tr.pick'));
        assert.equal(await page.isChecked('#watchDelAll'), false, '지운 뒤 체크 해제'); assert.equal(await page.isDisabled('#watchDelAll'), true, '지울 건이 없으면 꺼짐');
        // 14) 특정가격 기본값(2026-12-24 사용자 요청): 종목을 고르면 특정가격 칸이 그 종목 현재가로 채워지고, 같은 종목을 다시 고르면 고친 값을 그대로 둔다
        await page.reload(); await page.waitForSelector('#lotsTable tbody tr.pick');
        await page.check('#enOn'); await page.selectOption('#enCmp', 'price'); assert.equal(await page.inputValue('#enVal'), '', '종목을 고르기 전에는 빈칸');
        await page.locator('#lotsTable tbody tr.pick').first().click();
        await page.waitForFunction(() => window.__ssEntry().target?.code === '005930');
        assert.equal(await page.inputValue('#enVal'), '73,000', '잔고 행(삼성전자)을 고르면 그 종목 현재가'); assert.equal(await page.textContent('#enUnit'), '원');
        k.price = 75000; await page.fill('#enSearch', '삼성SDI'); await page.waitForFunction(() => !document.getElementById('enList').hidden); await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.__ssEntry().target?.code === '006400');
        assert.equal(await page.inputValue('#enVal'), '75,000', '자동완성으로 다른 종목을 고르면 그 종목 현재가');
        await page.fill('#enVal', '76,000'); await page.fill('#enSearch', '삼성SDI'); await page.waitForFunction(() => !document.getElementById('enList').hidden); await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.__ssEntry().target?.code === '006400' && window.__ssEntry().target.price === 75000); await page.waitForTimeout(200);
        assert.equal(await page.inputValue('#enVal'), '76,000', '같은 종목을 다시 고르면 고친 값 유지');
        await page.evaluate(() => document.querySelector('#refreshBtn').click()); await page.waitForTimeout(400); assert.equal(await page.inputValue('#enVal'), '76,000', '갱신이 와도 고친 값 유지');
        await page.locator('#lotsTable tbody tr.pick').first().click(); await page.waitForFunction(() => window.__ssEntry().target?.code === '005930');
        assert.equal(await page.inputValue('#enVal'), '75,000', '다시 다른 종목(잔고 행)을 고르면 그 종목 현재가');
        await page.selectOption('#enCmp', 'prev'); assert.equal(await page.inputValue('#enVal'), '+3.0', '전일종가 대비 % 값은 그대로');
        assert.deepEqual(errors, []);
    } catch (error) { throw error; } finally { await browser.close(); server.close(); }
    console.log('entry-order-browser: 모든 확인 통과');
})().catch(error => { console.error(error); process.exit(1); });
