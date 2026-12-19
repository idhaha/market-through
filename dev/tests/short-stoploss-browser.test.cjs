'use strict';
// 대주 StopLoss 창(2026-11-19) 브라우저 확인: 가짜 키움 응답 + 실제 서비스 · 화면 파일.
// 잔고 표시 → 행 선택 → 조건 추가 → 감시 체크 끄기/켜기 → 발동 · 체결 → 기록 창, 드롭다운 순서, 달력 자동 조정, 정책 i.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const express = require('express'), { chromium } = require('playwright');
const { createShortStopLoss } = require('../../short-stoploss-service');
const { createShortStopLossAccounts } = require('../../short-stoploss-accounts');

(async () => {
    const k = { upl: 30000, lst: 1000, price: 7000, orders: [], book: new Map(), seq: 500 };
    const http = { post: async (url, body, { headers }) => {
        const api = headers['api-id'], r = data => ({ status: 200, data: { return_code: 0, ...data } });
        if (api === 'ka00001') return r({ acctNo: '3699577211' });
        if (api === 'kt00018') return r({ acnt_evlt_remn_indv_tot: [{ stk_cd: 'A004980', stk_nm: '/성신양회', crd_tp: '05', crd_tp_nm: '대주', crd_loan_dt: '20261123', rmnd_qty: String(k.qty || 1), trde_able_qty: String(k.qty || 1), pur_pric: '7030', cur_prc: String(k.price), evltv_prft: String(7030 - k.price), prft_rt: '0.4' },
            { stk_cd: 'A003280', stk_nm: '/흥아해운', crd_tp: '05', crd_tp_nm: '대주', crd_loan_dt: '20261123', rmnd_qty: '1', trde_able_qty: '1', pur_pric: '1560', cur_prc: '1559', evltv_prft: '1', prft_rt: '0.06' },
            ...(k.many ? Array.from({ length: 20 }, (_, i) => ({ stk_cd: 'A003280', stk_nm: '/흥아해운', crd_tp: '05', crd_tp_nm: '대주', crd_loan_dt: String(20261001 + i), rmnd_qty: '1', trde_able_qty: '1', pur_pric: '1560', cur_prc: '1559', evltv_prft: '1', prft_rt: '0.06' })) : [])] });
        if (api === 'ka10085') return r({ acnt_prft_rt: [{ stk_cd: '004980', loan_dt: '20261123', expr_dt: '20270222' }, { stk_cd: '003280', loan_dt: '20261123', expr_dt: '20270222' }] });
        if (api === 'ka10001') return body.stk_cd === '003280_NX' ? r({ cur_prc: '', base_pric: '' }) : r({ cur_prc: '+' + k.price, trde_qty: '100', upl_pric: '+' + (k.upl || 8900), lst_pric: k.lst ? '+' + k.lst : '', base_pric: '6850' });
        if (api === 'ka10004') return r({ sel_fpr_bid: '+' + (k.price + 10) });
        // 키움 분봉(트레일링 미리보기, 2026-11-28): 지금 시각의 봉부터 거슬러 종가 7,020 · 7,000 × 9 → 10이평 7,002
        if (api === 'ka10080') { k.charts = (k.charts || 0) + 1; const N = Number(body.tic_scope) * 60000, last = Math.floor(clock.t / N) * N; return r({ stk_min_pole_chart_qry: [7020, ...Array(9).fill(7000)].map((c, i) => ({ cntr_tm: new Date(last - i * N + 9 * 3600000).toISOString().replace(/\D/g, '').slice(0, 14), cur_prc: '-' + c })) }); }
        if (api === 'kt10006') { const o = String(++k.seq).padStart(7, '0'); k.orders.push(body); k.book.set(o, +body.ord_uv); return r({ ord_no: o }); }
        if (api === 'ka10075') return r({ oso: [] });
        if (api === 'kt00009') return r({ acnt_ord_cntr_prst_array: [...k.book].map(([o, p]) => ({ ord_no: o, cntr_qty: '1', cntr_uv: String(p - 10), io_tp_nm: '대주매수상환', crd_deal_tp: '유통대주매수상환' })) });
        return r({});
    } };
    const clock = { t: Date.parse('2026-11-20T10:00:00+09:00') };
    let on = false;
    const svc = createShortStopLoss({ directory: fs.mkdtempSync(path.join(os.tmpdir(), 'ss-browser-')), http, getToken: async () => 't', enabled: () => on,
        openDate: d => d !== '2026-12-25', now: () => clock.t, log: () => {}, wait: async ms => { clock.t += ms; } });
    const app = express(); app.use(express.json());
    const seenTokens = new Set(); app.use((req, res, next) => { if (req.headers['x-ss-token']) seenTokens.add(req.headers['x-ss-token']); next(); });
    // 독립창 앱의 여는 토큰 → 창 토큰 바꾸기(실제 규칙은 short-stoploss-window.test.cjs): 한 번만 바꿔 준다
    const usedLaunch = new Set();
    app.post('/api/short-stoploss/window-exchange', (req, res) => { const l = req.headers['x-ss-launch']; if (usedLaunch.has(l)) return res.status(401).json({ error: '이미 쓴 연결입니다. 메인 화면에서 대주StopLoss 버튼을 다시 누르세요.' }); usedLaunch.add(l); res.json({ token: 'S' + l.slice(0, 8) }); });
    app.get('/api/short-stoploss/window-info', (req, res) => res.json({ scale: 2 })); // 메인 화면 배율 200%(보기배율 동기화 시험)
    app.get('/api/trading-session/calendar', (req, res) => res.json({ days: { '2026-12-25': false } }));
    // 서버와 같이 계좌 묶음으로 붙인다(계좌 하나, 2026-11-21)
    createShortStopLossAccounts([{ id: 'main', svc }]).mount(app, { allowed: () => true });
    // 현물(2026-11-29): 현금 삼성전자(매입 7,100) · 융자 성신양회 · 대주 행(빼야 함), 계좌 현금미수금 5,000
    const spotHttp = { post: async (url, body, { headers }) => {
        const api = headers['api-id'], r = data => ({ status: 200, data: { return_code: 0, ...data } });
        if (api === 'ka00001') return r({ acctNo: '3699577211' });
        if (api === 'kt00018') return r({ acnt_evlt_remn_indv_tot: [{ stk_cd: 'A005930', stk_nm: '삼성전자', crd_tp: '00', crd_tp_nm: '', crd_loan_dt: '', rmnd_qty: '10', trde_able_qty: '10', pur_pric: '7100', pur_amt: '71000', cur_prc: '7000', evltv_prft: '-1000', prft_rt: '-1.41' },
            { stk_cd: 'A004980', stk_nm: '성신양회', crd_tp: '03', crd_tp_nm: '유통융자', crd_loan_dt: '20261125', rmnd_qty: '20', trde_able_qty: '20', pur_pric: '6900', pur_amt: '138000', cur_prc: '7000', evltv_prft: '2000', prft_rt: '1.45' },
            { stk_cd: 'A004980', stk_nm: '/성신양회', crd_tp: '05', crd_tp_nm: '대주', crd_loan_dt: '20261123', rmnd_qty: '1', trde_able_qty: '1', pur_pric: '7030', cur_prc: '7000' }] });
        if (api === 'ka10085') return r({ acnt_prft_rt: [{ stk_cd: '004980', loan_dt: '20261125', expr_dt: '20270325' }] });
        if (api === 'kt00005') return r({ ch_uncla: '5000', entr_d1: '-00015826094', entr_d2: '000003736581' });
        if (api === 'ka10001') return r({ cur_prc: '+7000', trde_qty: '100', upl_pric: '+9100', lst_pric: '+4900', base_pric: '7000' });
        if (api === 'ka10080') { const N = Number(body.tic_scope) * 60000, last = Math.floor(clock.t / N) * N; return r({ stk_min_pole_chart_qry: [7000, ...Array(9).fill(7020)].map((c, i) => ({ cntr_tm: new Date(last - i * N + 9 * 3600000).toISOString().replace(/\D/g, '').slice(0, 14), cur_prc: '-' + c })) }); }
        return r({});
    } };
    const spotSvc = createShortStopLoss({ side: 'spot', directory: fs.mkdtempSync(path.join(os.tmpdir(), 'spot-browser-')), http: spotHttp, getToken: async () => 't', enabled: () => false,
        openDate: d => d !== '2026-12-25', now: () => clock.t, log: () => {}, wait: async ms => { clock.t += ms; } });
    createShortStopLossAccounts([{ id: 'main', svc: spotSvc }], { base: '/api/short-stoploss/spot' }).mount(app, { allowed: () => true });
    app.use(express.static(path.join(__dirname, '..', '..', 'public')));
    const server = app.listen(0); const port = server.address().port;
    const browser = await chromium.launch({ headless: true, channel: 'msedge' }); const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    // 주문창(2026-11-29)은 처음 열면 현물 탭: 아래 대주 시험 페이지는 대주 탭으로 연다
    const shortTab = p => p.addInitScript(() => { try { localStorage.setItem('order-tab', 'short'); localStorage.setItem('order-filter', 'short'); } catch {} }); await shortTab(page);
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    try {
        await page.goto(`http://127.0.0.1:${port}/short-stoploss.html`);
        await page.waitForSelector('#lotsTable tbody tr.pick');
        assert.equal(await page.locator('#lotsTable tbody tr.pick').count(), 2);
        assert.equal(await page.textContent('#acct'), '3699-5772', '계좌 문구는 앞 8자리(2026-12-06)');
        assert.ok((await page.$$eval('.acct-tag', t => t.map(x => x.textContent))).every(x => x === '3699-5772'), '계좌가 하나여도 계좌 앞 8자리 표시(2026-11-24)');
        assert.equal(await page.locator('#lotsTable tbody tr').nth(1).locator('.pill.none').count(), 1, '흥아해운 NXT 비대상 표시');
        assert.deepEqual(await page.$$eval('#ticks option', o => [o[0].textContent, o.at(-1).textContent]), ['+10틱', '+1틱']);
        // 체결가 줄(2026-11-27): "체결가 [+10틱] 지정가 또는 ☐상한가로 대주상환 i", i는 하나
        assert.equal(await page.evaluate(() => { const r = document.getElementById('ticks').closest('.row'); return [...r.children].filter(c => !c.classList.contains('sr') && !c.classList.contains('tip')).map(c => c.tagName === 'SELECT' ? '[' + c.selectedOptions[0].textContent + ']' : (c.querySelector('input[type=checkbox]') ? '☐' : '') + c.textContent.trim()).join(' '); }), '체결가 [+10틱] 지정가 또는 ☐상한가로 대주상환');
        assert.deepEqual([await page.locator('[aria-label="상한가 설명"]').count(), await page.evaluate(() => document.getElementById('ticks').closest('.row').querySelectorAll('button.i').length)], [0, 1], 'i는 하나로 합침');
        assert.deepEqual(await page.$$eval('#qtyPct option', o => o.map(x => x.textContent).join(' ')), '100% 100%-1주 90% 80% 70% 60% 50% 40% 30% 20% 10%', '100%-1주는 100% 바로 아래(2026-11-27)');
        assert.deepEqual(await page.$$eval('#chasePct option', o => [o[0].textContent, o.at(-1).textContent]), ['+10%', '+1%']);
        assert.equal(await page.inputValue('#ticks'), '10');
        // 회귀(2026-11-21): 유효기간은 잔고 행을 고르기 전에도 비어 있지 않고 기본 1개월(서버 날짜 기준, 휴장일 → 직전 거래일)
        await page.waitForFunction(() => document.querySelector('#until').value === '2026-12-18');
        // 왼쪽 두 칸(대주 잔고 · 감시 목록)의 합 = 오른쪽 청산 조건 설정 높이, 두 칸은 같은 높이, 표는 칸 안에서 세로 스크롤
        const g = await page.evaluate(() => { const [a, b] = [...document.querySelectorAll('.ss-left .card.half')].map(e => e.getBoundingClientRect()); const f = document.querySelector('.ss-form').getBoundingClientRect();
            return { a: a.height, b: b.height, top: a.top - f.top, bottom: b.bottom - f.bottom, scroll: getComputedStyle(document.querySelector('.card.half .tbl-wrap')).overflowY }; });
        assert.ok(Math.abs(g.a - g.b) <= 1 && Math.abs(g.top) <= 1 && Math.abs(g.bottom) <= 1 && g.scroll === 'auto', JSON.stringify(g));
        // 행 선택 → 조건 추가
        // 회귀(2026-11-27 사용자 지적): 잔고를 고르는 순간 설정란 종목 줄에 KRX · NXT 표시(두 줄)가 들어오며 설정 카드 높이가 늘었다
        const formBox = () => page.evaluate(() => ({ card: Math.round(document.getElementById('formCard').getBoundingClientRect().height * 10) / 10, name: Math.round(document.getElementById('fName').getBoundingClientRect().height * 10) / 10, doc: document.documentElement.scrollHeight }));
        // 회귀(2026-11-27 사용자 지적): 상한가 체크박스와 "상한가로" · "지정가 또는" 글자의 세로 가운데가 맞는다(1px 이내)
        const ulAlign = await page.evaluate(() => { const mid = r => r.top + r.height / 2, box = document.getElementById('upperLimit'), lab = box.parentElement, txt = document.createRange(), before = document.createRange();
            txt.selectNodeContents(lab.lastChild); before.selectNodeContents(lab.previousElementSibling); return [mid(box.getBoundingClientRect()), mid(txt.getBoundingClientRect()), mid(before.getBoundingClientRect())].map(v => Math.round(v * 10) / 10); });
        // 상자는 글자 줄 가운데보다 1px 아래(실제 잉크 기준으로는 상자가 0.5~0.8px 위에 그려져 1px 내림, 100~150% 배율 실측 차이 0.5px 이하)
        assert.ok(Math.abs(ulAlign[0] - ulAlign[1] - 1) <= 0.5 && Math.abs(ulAlign[1] - ulAlign[2]) <= 1, '상한가 체크박스 · 글자 세로 정렬 ' + ulAlign.join(','));
        const formBefore = await formBox();
        await page.locator('#lotsTable tbody tr.pick').first().click();
        assert.deepEqual(await formBox(), formBefore, '잔고를 골라도 설정 카드 높이가 그대로');
        assert.equal(await page.inputValue('#until'), '2026-12-18', '기본 1개월(12-20 일요일 → 12-18)');
        // 회귀(2026-11-23): 계좌는 대출일 아래 따로, 빈 감시가의 회색 글자는 "현재 7,000"(입력값처럼 보이지 않게)
        assert.equal(await page.textContent('#fAcct'), '3699-5772', '설정란 계좌도 앞 8자리(2026-11-24)');
        // 회귀(2026-11-23): 평가손익(대주)은 이익 빨강 · 손실 파랑(예전에는 이익이 파랑)
        const plColor = pl => page.evaluate(pl => { const td = document.createElement('td'); td.className = 'r ' + (pl > 0 ? 'pl-up' : 'pl-down'); document.querySelector('#lotsTable tbody tr').append(td); const c = getComputedStyle(td).color; td.remove(); return c; }, pl);
        assert.deepEqual([await plColor(1), await plColor(-1)], ['rgb(179, 38, 30)', 'rgb(21, 87, 176)']);
        assert.equal(await page.$eval('#lotsTable tbody tr td:nth-child(7)', td => getComputedStyle(td).color), 'rgb(179, 38, 30)', '실제 잔고 행(평가손익 +1)은 빨강');
        assert.equal(await page.getAttribute('#trigger', 'placeholder'), '현재 7,000');
        // 감시가 기본값(청산이라 업틱룰 무관): 현재가 7,000이 들어가 있어 고치지 않고 바로 조건 추가 가능, 직접 고치기 전까지는 현재가를 따라간다
        assert.equal(await page.inputValue('#trigger'), '7,000'); assert.equal(await page.isDisabled('#addBtn'), false); assert.match(await page.textContent('#chaseNote'), /7,700원/);
        k.price = 7020; await page.click('#refreshBtn'); await page.waitForFunction(() => document.querySelector('#trigger').value === '7,020');
        await page.click('#trigUp'); assert.equal(await page.inputValue('#trigger'), '7,030');
        k.price = 7000; await page.click('#refreshBtn'); await page.waitForTimeout(2500); assert.equal(await page.inputValue('#trigger'), '7,030', '화살표로 고친 뒤에는 따라가지 않음');
        await page.fill('#trigger', ''); assert.equal(await page.isDisabled('#addBtn'), true);
        // 회귀(2026-11-23): 전각 숫자로 쳐도 감시가로 읽어 조건 추가가 켜지고 추격 한도 금액이 나온다(예전: 0으로 읽혀 꺼짐 · "-원")
        await page.locator('#trigger').focus(); await page.keyboard.insertText('７３００');
        assert.equal(await page.isDisabled('#addBtn'), false); assert.match(await page.textContent('#chaseNote'), /8,030원/);
        await page.locator('#ticks').focus(); assert.equal(await page.inputValue('#trigger'), '7,300', '칸을 떠나면 보통 숫자로 바꿈');
        // 체크박스 · 라디오와 글자 사이(2026-11-27 사용자 요청: 공간 낭비, 전 약 11px): 5px 이하
        const boxGaps = await page.evaluate(() => [...document.querySelectorAll('label.row > input[type=checkbox], label.row > input[type=radio], .ss-topmost > input')].filter(i => i.offsetParent).map(i => {
            const r = document.createRange(), n = i.nextSibling; if (!n) return null; r.selectNodeContents(n); const t = r.getClientRects()[0] || (n.getBoundingClientRect && n.getBoundingClientRect());
            return t ? Math.round(t.left - i.getBoundingClientRect().right) : null; }).filter(v => v !== null));
        assert.ok(boxGaps.length >= 6 && boxGaps.every(g => g >= 0 && g <= 5), '체크박스 · 라디오와 글자 사이 5px 이하: ' + boxGaps.join(','));
        // 미체결 추격 한도(2026-11-27): 선택칸 · % · 금액 · i가 한 줄에 있고 i는 하나, 설정 카드 밖으로 넘치지 않는다
        const chaseRow = await page.evaluate(() => { const row = document.getElementById('fix').closest('.row.oneline'), card = document.getElementById('formCard').getBoundingClientRect();
            const tops = ['fix', 'chasePct', 'chaseNote'].map(id => Math.round(document.getElementById(id).getBoundingClientRect().top + document.getElementById(id).getBoundingClientRect().height / 2));
            const ib = row.querySelectorAll('button.i'); return { same: Math.max(...tops) - Math.min(...tops) <= 4, iCount: ib.length, box: !!row.closest('.box'), fits: [...row.children].every(c => c.getBoundingClientRect().right <= card.right + 0.5), text: row.textContent.replace(/s+/g, ' ').slice(0, 40) }; });
        assert.deepEqual([chaseRow.same, chaseRow.iCount, chaseRow.box, chaseRow.fits], [true, 1, true, true], JSON.stringify(chaseRow)); // 2026-11-28부터 주문 박스 안
        assert.equal(await page.textContent('#qtyCalc'), '1주', '수량 % 계산은 "=" 없이 주식 수만(2026-11-27)');
        assert.equal(await page.evaluate(() => { const sel = document.getElementById('chasePct'), row = sel.closest('.row.oneline'); return [...row.children].filter(c => !c.classList.contains('sr') && !c.classList.contains('tip')).map(c => c === sel ? sel.selectedOptions[0].textContent : c.textContent.trim()).join(' '); }), '미체결 추격 한도는 발동가의 +10% 8,030원');
        // 한 호가씩: 빈 칸이면 현재가 기준(↑ 7,010 · ↓ 7,000), 가격대 경계에서 단위가 바뀐다, 호가 단위에 안 맞는 값은 맞는 호가로
        const step = async (v, how) => { await page.fill('#trigger', v); if (how === 'up' || how === 'down') await page.click(how === 'up' ? '#trigUp' : '#trigDown'); else { await page.locator('#trigger').focus(); await page.keyboard.press(how); } return page.inputValue('#trigger'); };
        assert.deepEqual([await step('', 'up'), await step('', 'down'), await step('', 'ArrowUp')], ['7,010', '7,000', '7,010']);
        assert.deepEqual([await step('2,000', 'down'), await step('1,999', 'up'), await step('2,000', 'ArrowUp'), await step('5,000', 'ArrowDown'), await step('20,000', 'down'), await step('7,003', 'up'), await step('7,003', 'down')],
            ['1,999', '2,000', '2,005', '4,995', '19,990', '7,010', '7,000']);
        // 회귀(2026-11-23): 그날 하한가(시험 1,000) · 상한가(시험 30,000)에 닿으면 그 방향 화살표는 더 눌리지 않고, 범위 밖 값은 조건 추가를 끈다
        assert.equal(await step('1,001', 'down'), '1,000'); assert.equal(await page.isDisabled('#trigDown'), true, '하한가 아래는 없음'); assert.equal(await page.isDisabled('#trigUp'), false);
        await page.keyboard.press('ArrowDown'); assert.equal(await page.inputValue('#trigger'), '1,000');
        assert.equal(await step('29,950', 'up'), '30,000'); assert.equal(await page.isDisabled('#trigUp'), true, '상한가 위는 없음');
        await page.keyboard.press('ArrowUp'); assert.equal(await page.inputValue('#trigger'), '30,000');
        await page.fill('#trigger', '31,000'); assert.equal(await page.isDisabled('#addBtn'), true); assert.match(await page.textContent('#chaseNote'), /상한가 30,000보다 높습니다/);
        assert.ok(await page.evaluate(() => { const row = document.getElementById('fix').closest('.row.oneline'), right = document.getElementById('formCard').getBoundingClientRect().right; return [...row.children].every(c => c.getBoundingClientRect().right <= right + 0.5); }), '범위 안내 문구도 설정 카드 안에');
        assert.equal(await step('31,000', 'down'), '30,000', '범위 밖에서 누르면 가까운 끝으로');
        await page.fill('#trigger', '900'); assert.equal(await page.isDisabled('#addBtn'), true); assert.match(await page.textContent('#chaseNote'), /하한가 1,000보다 낮습니다/);
        await page.fill('#trigger', '28,000'); assert.equal(await page.textContent('#chaseNote'), '30,000원(상한가)', '추격 한도도 상한가를 넘지 않음'); assert.equal(await page.isDisabled('#addBtn'), false);
        // 회귀(2026-11-23): 계좌가 하나뿐이어도 표의 대출일 아래 줄에 계좌 뒤 4자리를 보인다
        // 회귀(2026-11-24): 열 순서(잔고: 종목 · 보유수량 · 가능수량 · 공매도단가 · 현재가 · 평가손익(대주) · 대출일 · 만기일), 계좌 표시 단어 없음,
        // 거래소 표시는 종목명 왼쪽, 계좌 앞 8자리는 종목명 아래 줄 종목 코드 오른쪽
        assert.deepEqual(await page.$$eval('#lotsTable thead th', t => t.map(x => x.textContent)), ['종목', '보유수량', '가능수량', '매입액', '매입단가', '현재가', '평가손익', '대출일', '만기일']);
        assert.equal(await page.locator('label[for="acct"]').count(), 0);
        assert.deepEqual((await page.$$eval('#lotsTable .acct-tag', t => t.map(x => [x.textContent, x.closest('td').cellIndex, x.parentElement.className]))).filter((v, i, a) => i === 0 || JSON.stringify(v) !== JSON.stringify(a[0])), [['3699-5772', 0, 'code']]);
        assert.equal(await page.$eval('#lotsTable tbody .namecell', n => n.firstElementChild.className), 'ex', '거래소 표시가 종목명 왼쪽');
        assert.equal(await page.textContent('.ge'), '≧');
        await page.fill('#trigger', '7300');
        assert.match(await page.textContent('#chaseNote'), /8,030/);
        // 상한가로 체크(2026-11-27): 고르면 정정 · 추격 한도가 꺼지고 '상한가 주문', 다시 +10틱이면 돌아옴
        await page.check('#upperLimit');
        assert.deepEqual([await page.textContent('#chaseNote'), await page.isDisabled('#fix'), await page.isDisabled('#chasePct'), await page.evaluate(() => window.__ssFormValue?.().upperLimit ?? null)], ['상한가 주문', true, true, null]);
        assert.equal(await page.isDisabled('#ticks'), true, '상한가로면 틱 칸 꺼짐');
        await page.uncheck('#upperLimit'); assert.match(await page.textContent('#chaseNote'), /8,030/); assert.equal(await page.isDisabled('#fix'), false); assert.equal(await page.isDisabled('#ticks'), false);
        // 주 수는 남은 가능수량(1주)보다 많이 넣을 수 없다. 2026-11-24에는 조건 추가를 끄고 이유를 보였고, 2026-11-27 사용자 요청으로 남은 수량으로 바꿔 넣는다. 서버는 여전히 거부한다
        await page.check('input[name="qtyMode"][value="shares"]'); await page.fill('#qtyShares', '2');
        assert.equal(await page.inputValue('#qtyShares'), '1'); assert.equal(await page.isDisabled('#addBtn'), false); assert.equal(await page.isVisible('#qtyNote'), false);
        const over = await page.evaluate(async () => { const st = await (await fetch('/api/short-stoploss/state')).json(); const r = await fetch('/api/short-stoploss/watches', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lotKey: st.lots[0].key, trigger: 7300, ticks: 10, chasePct: 10, qtyMode: 'shares', qtyValue: 2 }) }); return [r.status, (await r.json()).error]; });
        assert.deepEqual(over, [400, '남은 가능수량(1주)보다 많이 설정할 수 없습니다']);
        await page.fill('#qtyShares', '1'); assert.equal(await page.isDisabled('#addBtn'), false); assert.equal(await page.isVisible('#qtyNote'), false);
        await page.check('input[name="qtyMode"][value="pct"]');
        // 달력: 아이콘을 눌러야 뜨고, 휴장일을 고르면 직전 거래일
        assert.equal(await page.isHidden('#cal'), true);
        await page.click('#calBtn'); assert.equal(await page.isVisible('#cal'), true);
        await page.click('#cal .hd button[aria-label="다음 달"]').catch(() => {});
        await page.fill('#until', '2026-12-25'); await page.dispatchEvent('#until', 'change');
        assert.equal(await page.inputValue('#until'), '2026-12-24');
        await page.fill('#until', ''); await page.dispatchEvent('#until', 'change');
        assert.equal(await page.inputValue('#until'), '2026-12-18', '칸을 비우면 기본 1개월로 돌아감');
        // 직접 고른 날짜는 2초마다 오는 상태 갱신에 덮어쓰이지 않는다
        await page.fill('#until', '2026-12-24'); await page.dispatchEvent('#until', 'change'); await page.locator('#trigger').focus(); await page.waitForTimeout(2600);
        assert.equal(await page.inputValue('#until'), '2026-12-24', '직접 고른 날짜 유지');
        await page.fill('#until', '2027-05-01'); await page.dispatchEvent('#until', 'change');
        assert.equal(await page.inputValue('#until'), '2027-02-22', '만기일 이후 → 만기일');
        page.on('dialog', d => d.dismiss());
        // 회귀(2026-11-19): 날짜를 고친 직후 조건 추가를 누르면 안내 줄이 나타나 버튼을 밀어 클릭이 빗나갔다.
        await page.click('#addBtn');
        await page.waitForSelector('#watchTable tbody .st');
        assert.equal(await page.textContent('#watchTable tbody .st'), '감시중');
        // 회귀(2026-11-23): 수량 칸은 설정(주 · %)과 상관없이 주 수 먼저, %는 괄호. 값은 설정한 그대로(주 설정은 그 주 수, % 설정은 가능수량 × % 내림 · 최소 1주)
        assert.deepEqual(await page.$$eval('#watchTable thead th', t => t.map(x => x.textContent)), ['감시', '상태', '종목', '감시 · 청산액', '감시 · 청산수량', '청산 조건', '주문 방식', '판정 · 결과', '대출일', '유효기간', '조작']);
        assert.equal(await page.textContent('#watchTable tbody tr td:nth-child(6)'), '≥ 7,300', '청산 조건 열: 켠 조건만 꼬리표(2026-11-28)');
        assert.equal(await page.textContent('#watchTable tbody tr td:nth-child(5)'), '1주 (100%)');
        assert.equal(await page.textContent('#watchTable tbody tr td:nth-child(4)'), '7,030', '감시 · 청산액(2026-12-02) = 감시 1주 × 매입단가 7,030');
        // 회귀(2026-11-24): 같은 묶음을 다시 고르면 남은 가능수량 0(1주 모두 할당) → 조건 추가 꺼짐
        await page.locator('#lotsTable tbody tr.pick').first().click();
        assert.deepEqual(await (async () => ({ add: [await page.isDisabled('#addBtn'), await page.$eval('#addBtn', n => n.classList.contains('primary'))], edit: [await page.isDisabled('#editBtn'), await page.$eval('#editBtn', n => n.classList.contains('primary'))] }))(), { add: [true, true], edit: [true, false] }, '잔고 행을 고르면(새 설정) 조건 추가가 파랑, 조건 수정은 무색 · 꺼짐');
        assert.equal(await page.textContent('#qtyNote'), '남은 가능수량이 없습니다(다른 감시 건에 모두 할당)'); assert.equal(await page.isDisabled('#addBtn'), true);
        // 회귀(2026-11-26 사용자 지적): 설정란 대출일 줄의 가능수량도 감시 등록 수량을 뺀 남은 수량(전에는 1주 그대로 보였음), 한 줄에 다 보임
        assert.equal(await page.textContent('#fLot'), '0주 (감시 등록 1주 제외) · 매입단가 7,030', '가능수량 줄에 매입단가(2026-11-28)');
        assert.equal(await page.evaluate(() => document.getElementById('fLot').previousElementSibling.textContent), '가능수량', '제목은 가능수량(대출일 · 만기는 설정란에 안 보임, 2026-11-26)');
        assert.ok(await page.$eval('#fLot', n => n.scrollWidth <= n.clientWidth + 1 && n.getClientRects().length === 1), '가능수량 줄이 잘리지 않음');
        await page.locator('#watchTable tbody tr.pick').first().click(); assert.equal(await page.isVisible('#qtyNote'), false, '그 감시 건을 고를 때는 자기 수량을 빼지 않음');
        assert.equal(await page.textContent('#fLot'), '1주 · 매입단가 7,030', '감시 건을 고르면 자기 수량은 가능수량에 들어감');
        // 파란 버튼(2026-11-27): 감시 건을 고르면 조건 추가는 무색 · 꺼짐, 조건 수정은 파랑 · 켜짐
        assert.deepEqual(await (async () => ({ add: [await page.isDisabled('#addBtn'), await page.$eval('#addBtn', n => n.classList.contains('primary'))], edit: [await page.isDisabled('#editBtn'), await page.$eval('#editBtn', n => n.classList.contains('primary'))] }))(), { add: [true, false], edit: [false, true] });
        // 상한가로 체크해 조건 수정 → 서버에 상한가로 저장('상한가 지정가'), 다시 고르면 드롭다운이 상한가. 되돌려 둔다
        const method = () => page.evaluate(async () => (await (await fetch('/api/short-stoploss/state')).json()).watches.find(w => w.status === '감시중'));
        await page.check('#upperLimit'); await page.click('#editBtn'); await page.waitForFunction(() => /상한가 지정가/.test(document.querySelector('#watchTable tbody tr td:nth-child(7)')?.textContent || ''));
        assert.equal((await method()).upperLimit, true);
        await page.locator('#lotsTable tbody tr.pick').first().click(); await page.locator('#watchTable tbody tr.pick').first().click(); assert.equal(await page.isChecked('#upperLimit'), true);
        await page.uncheck('#upperLimit'); await page.click('#editBtn'); await page.waitForFunction(() => /[+]10틱/.test(document.querySelector('#watchTable tbody tr td:nth-child(7)')?.textContent || ''));
        assert.deepEqual([(await method()).upperLimit, (await method()).ticks], [false, 10]);
        const q = (w, able) => page.evaluate(([w, able]) => { const st = { lotKey: 'x', ...w }; const lots = able == null ? [] : [{ key: 'x', able, qty: Math.max(able, 10) }]; return window.__ssQtyTextWith(st, lots); }, [w, able]);
        assert.deepEqual([await q({ qtyMode: 'pct', qtyValue: 30 }, 10), await q({ qtyMode: 'pct', qtyValue: 10 }, 5), await q({ qtyMode: 'shares', qtyValue: 3 }, 10), await q({ qtyMode: 'shares', qtyValue: 10 }, 10),
            await q({ qtyMode: 'pct', qtyValue: 50 }, null), await q({ qtyMode: 'shares', qtyValue: 4 }, null), await q({ qtyMode: 'pct', qtyValue: 50, orders: [{ qty: 7 }] }, 0), await q({ qtyMode: 'pct', qtyValue: 100 }, 0),
            await q({ qtyMode: 'pct', qtyValue: 100, status: '체결완료', orders: [{ qty: 2, filled: 2 }] }, null), await q({ qtyMode: 'shares', qtyValue: 3, status: '체결완료', orders: [{ qty: 2, filled: 2 }, { qty: 1, filled: 1 }] }, null),
            await q({ qtyMode: 'shares', qtyValue: 3, status: '체결완료', orders: [{ qty: 3, filled: 3, able: 10 }] }, null), await q({ qtyMode: 'shares', qtyValue: 3, status: '주문접수', orders: [{ qty: 3, filled: 0 }] }, 9),
            await q({ qtyMode: 'pct', qtyValue: 60, shares: 6, baseQty: 10 }, 10), await q({ qtyMode: 'pct', qtyValue: 100, shares: 4, baseQty: 10 }, 4), await q({ qtyMode: 'pct', qtyValue: 60, shares: 6, baseQty: 10, status: '체결완료', orders: [{ qty: 6, filled: 6, able: 10 }] }, 4)],
            ['3주 (30%)', '1주 (10%)', '3주 (30%)', '10주 (100%)', '- (50%)', '4주', '7주 (70%)', '0주 (0%)', '2주 (100%)', '3주 (100%)', '3주 (30%)', '3주 (30%)', '6주 (60%)', '4주 (40%)', '6주 (60%)']);
        // 2026-12-04: % 건은 등록 뒤 체결로 늘어난 보유도 같은 %로 더한다(100%-1주: 보유 28 → 38주면 27 → 37주, 지금 보유 대비 %). 주 수 건 · 보유가 줄면 그대로
        const qg = (w, lot) => page.evaluate(([w, lot]) => window.__ssQtyTextWith({ lotKey: 'x', ...w }, [{ key: 'x', ...lot }]), [w, lot]);
        assert.deepEqual([await qg({ qtyMode: 'pct', qtyValue: -1, shares: 27, baseQty: 28 }, { qty: 38, able: 38 }), await qg({ qtyMode: 'pct', qtyValue: 50, shares: 10, baseQty: 20 }, { qty: 25, able: 25 }),
            await qg({ qtyMode: 'shares', qtyValue: 5, shares: 5, baseQty: 20 }, { qty: 30, able: 30 }), await qg({ qtyMode: 'pct', qtyValue: 100, shares: 20, baseQty: 20 }, { qty: 15, able: 15 })],
            ['37주 (97%)', '12주 (48%)', '5주 (25%)', '20주 (100%)']);
        // 감시 · 청산액(2026-12-02): 수량 칸의 주 수 × 매입단가(등록 때 값 → 없으면 잔고 단가), 체결완료 뒤에는 × 체결가(여러 개면 평균 · 약)
        const amt = (w, lot) => page.evaluate(([w, lot]) => window.__ssAmtWith({ lotKey: 'x', ...w }, lot ? [{ key: 'x', able: 10, qty: 10, ...lot }] : []), [w, lot]);
        assert.deepEqual([await amt({ qtyMode: 'shares', qtyValue: 3, avgPrice: 7000 }, { sellPrice: 6900 }), await amt({ qtyMode: 'shares', qtyValue: 3 }, { sellPrice: 6900 }), await amt({ qtyMode: 'shares', qtyValue: 3 }, null),
            await amt({ qtyMode: 'pct', qtyValue: 50 }, null), await amt({ qtyMode: 'shares', qtyValue: 3, avgPrice: 7000, status: '체결완료', orders: [{ qty: 3, filled: 3, fillPrices: [7100] }] }, null),
            await amt({ qtyMode: 'shares', qtyValue: 3, avgPrice: 7000, status: '체결완료', orders: [{ qty: 2, filled: 2, fillPrices: [7100] }, { qty: 1, filled: 1, fillPrices: [7110] }] }, null),
            await amt({ qtyMode: 'shares', qtyValue: 3, avgPrice: 7000, status: '체결완료', orders: [{ qty: 3, filled: 3 }] }, null), await amt({ qtyMode: 'shares', qtyValue: 3, avgPrice: 7000, status: '주문접수', orders: [{ qty: 3, filled: 0 }] }, null)],
            [{ v: 21000 }, { v: 20700 }, null, null, { v: 21300, approx: false }, { v: 21315, approx: true }, null, { v: 21000 }]);
        // 상태 칸 등 말줄임 칸은 마우스를 올리면 전체 문구(title), 종목 코드는 이름 아래 줄
        assert.equal(await page.getAttribute('#watchTable tbody tr td:nth-child(2)', 'title'), '감시중');
        const nm = await page.evaluate(() => { const n = document.querySelector('#watchTable tbody .namecell .name').getBoundingClientRect(), c = document.querySelector('#watchTable tbody .namecell .code').getBoundingClientRect(); return c.top >= n.bottom - 1; });
        assert.equal(nm, true, '코드가 이름 아래 줄');
        // 열 경계를 끌어 폭 조절 → 다시 열어도 유지 → 두 번 누르면 처음 폭
        const colW = () => page.evaluate(() => Math.round(document.querySelectorAll('#watchTable thead th')[2].getBoundingClientRect().width));
        const w0 = await colW();
        const grip = page.locator('#watchTable thead th').nth(2).locator('.col-grip');
        const gb = await grip.boundingBox();
        await page.mouse.move(gb.x + 3, gb.y + gb.height / 2); await page.mouse.down(); await page.mouse.move(gb.x + 43, gb.y + gb.height / 2, { steps: 5 }); await page.mouse.up();
        const w1 = await colW(); assert.ok(Math.abs(w1 - w0 - 40) <= 2, JSON.stringify({ w0, w1 }));
        await page.reload(); await page.waitForSelector('#watchTable tbody .st');
        assert.ok(Math.abs(await colW() - w1) <= 2, '다시 열어도 폭 유지');
        await page.locator('#watchTable thead th').nth(2).locator('.col-grip').dblclick();
        { const w2 = await colW(); assert.ok(Math.abs(w2 - w0) <= 2, '두 번 누르면 처음 폭 ' + JSON.stringify({ w0, w1, w2 })); }
        await page.locator('#lotsTable tbody tr.pick').first().click(); await page.fill('#trigger', '7300');
        // 감시 체크 끄기/켜기
        const cols = () => page.evaluate(() => [...document.querySelectorAll('#watchTable thead th, #lotsTable thead th')].map(th => Math.round(th.getBoundingClientRect().left)));
        const colsBefore = await cols();
        const box = page.locator('#watchTable tbody input[type=checkbox]').first();
        await box.uncheck(); await page.waitForFunction(() => document.querySelector('#watchTable tbody .st').textContent === '중지');
        assert.deepEqual(await cols(), colsBefore, '감시를 꺼도 열 위치가 그대로');
        assert.equal(await page.$eval('#watchTable thead th', th => getComputedStyle(th).textAlign), 'center');
        await page.check('#watchAll'); await page.waitForFunction(() => document.querySelector('#watchTable tbody .st').textContent === '감시중');
        // 주문 처리 중에는 판정 · 결과 칸에 지금 주문 가격 · 정정 횟수 · 체결 수량
        const proc = await page.evaluate(() => { const w = { status: '정정중', firePrice: 6940, orders: [{ ex: 'KRX', price: 7500, cap: 7630, attempts: 2, filled: 0, qty: 1 }] }; return window.__ssLastText ? window.__ssLastText(w) : null; });
        assert.equal(proc, 'KRX 주문 7,500 · 정정 2회 · 0/1주 체결');
        // 자동 주문 꺼짐이면 발동하지 않는다
        k.price = 7350; await svc.step();
        assert.equal(k.orders.length, 0);
        // 켜면 발동 → 대주상환(77) → 체결완료
        // 회귀(2026-11-26 사용자 지적): 꺼진 서버는 위 표시 · 판정 칸이 '꺼짐', 켜면 화면도 '자동 주문 켜짐(대주만)'(현물 스위치는 따로, 2026-12-05)(예전엔 켜진 서버에서도 늘 꺼짐)
        assert.equal(await page.textContent('#autoState'), '자동 주문 off');
        on = true; await page.waitForFunction(() => document.getElementById('autoState').textContent === '자동 주문 on(대주만)', null, { timeout: 5000 });
        await svc.step();
        for (let i = 0; i < 50 && svc._state().watches[0].status !== '체결완료'; i++) await new Promise(r => setTimeout(r, 10));
        assert.equal(k.orders.length, 1); assert.equal(k.orders[0].crd_deal_tp, '77'); assert.equal(k.orders[0].ord_uv, '7450');
        await page.waitForFunction(() => document.querySelector('#watchTable tbody .st').textContent === '체결완료', null, { timeout: 5000 });
        // 기록 창
        await page.locator('#watchTable tbody button', { hasText: '기록' }).first().click();
        await page.waitForSelector('#logModal:not([hidden])');
        const logText = await page.textContent('#logList');
        assert.match(logText, /발동/); assert.match(logText, /상환대주/); assert.match(logText, /체결/);
        await page.click('#logModal [data-close]');
        // 잔고가 많아도 창 전체는 스크롤되지 않고 대주 잔고 칸 안에서만 스크롤된다(창 크기 고정 설계)
        k.many = true; await page.click('#refreshBtn'); await page.waitForFunction(() => document.querySelectorAll('#lotsTable tbody tr').length > 20);
        const sc = await page.evaluate(() => { const w = document.querySelector('#lotsTable').closest('.tbl-wrap'); return { page: document.documentElement.scrollHeight - innerHeight, inner: w.scrollHeight - w.clientHeight }; });
        assert.ok(sc.page <= 0 && sc.inner > 0, JSON.stringify(sc));
        // 안내 문구 · 전체 중지 띠는 겹쳐 뜨고 배치를 밀지 않는다
        const shift = await page.evaluate(() => { const r = () => document.querySelector('.ss-main').getBoundingClientRect().top; const b = r(); document.getElementById('messageText').textContent = '시험 안내'; document.getElementById('message').hidden = false; document.getElementById('haltBanner').hidden = false; const after = r(); document.getElementById('messageOk').click(); document.getElementById('haltBanner').hidden = true; return after - b; });
        assert.equal(shift, 0);
        // 안내 문구는 확인을 눌러야 없어진다
        await page.evaluate(() => { document.getElementById('messageText').textContent = '시험'; document.getElementById('message').hidden = false; });
        await page.waitForTimeout(300); assert.equal(await page.isVisible('#message'), true);
        await page.click('#messageOk'); assert.equal(await page.isVisible('#message'), false);
        // 메인 화면 버튼이 여는 크기(2026-11-28부터 1220×880, 2026-12-02 금액 열로 1304×880)에서 창 전체 스크롤도, 설정란 안 스크롤도 없다
        // 넓은 창: 남는 폭을 모든 열이 기본 폭 비율대로 나눠 가진다(한 열만 크게 늘어나지 않음, 2026-11-20 사용자 지적)
        await page.setViewportSize({ width: 1700, height: 900 });
        await page.waitForTimeout(200);
        const wide = await page.evaluate(() => [...document.querySelectorAll('#lotsTable thead th')].map(h => Math.round(h.getBoundingClientRect().width)));
        // 날짜 · 보유 · 가능수량은 기본 폭 그대로, 종목 · 가격 · 평가손익만 기본 폭 비율로 넓어짐(2026-11-20 사용자 요청: 날짜는 딱 맞게)
        assert.deepEqual([wide[1], wide[2], wide[3], wide[7], wide[8]], [60, 70, 84, 72, 72], JSON.stringify(wide)); // 열 순서 2026-11-24(2026-12-02 공매도액 추가): 종목 · 보유수량 · 가능수량 · 공매도액 · 공매도단가 · 현재가 · 평가손익 · 대출일 · 만기일
        assert.ok(Math.abs(wide[0] / wide[6] - 150 / 120) < 0.05, JSON.stringify(wide));
        await page.setViewportSize({ width: 1304, height: 880 });
        const fit = await page.evaluate(() => { const f = document.querySelector('.ss-form'); return { page: document.documentElement.scrollHeight - innerHeight, form: f.scrollHeight - f.clientHeight, wrapped: f.getBoundingClientRect().top > 100 }; });
        assert.deepEqual(fit, { page: 0, form: 0, wrapped: false }, JSON.stringify(fit));
        // 설정란 폭은 438px 고정(가장 긴 줄에 맞춤), 감시 목록(청산 조건 열)은 1304 창에서 가로 스크롤 없이 들어간다(2026-11-28)
        await page.waitForTimeout(300); const fitW = await page.evaluate(() => [Math.round(document.getElementById('formCard').getBoundingClientRect().width), ...['#watchTable', '#lotsTable'].map(t => { const w = document.querySelector(t).parentElement; return w.scrollWidth - w.clientWidth; })]);
        assert.deepEqual(fitW, [438, 0, 0], '설정란 폭 · 표 가로 넘침 ' + JSON.stringify(fitW));
        // 가운데 화살표로 청산 조건 설정을 접고 편다(기본 펼침). 접어도 왼쪽 가로폭 · 높이는 그대로이고(2026-11-20 사용자 지시), 위쪽 띠의 상태 · 시각 · 시간대는 그대로 보인다
        const foldInfo = () => page.evaluate(() => { const f = document.querySelector('.ss-form'), l = document.querySelector('.ss-left').getBoundingClientRect(), top = id => { const r = document.getElementById(id).getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= 44; };
            return { formShown: f.offsetWidth > 0, leftW: Math.round(l.width), leftH: Math.round(l.height), expanded: document.getElementById('foldBtn').getAttribute('aria-expanded'), page: document.documentElement.scrollHeight - innerHeight, header: ['autoState', 'clock', 'segment'].every(top) }; });
        const open0 = await foldInfo(); assert.equal(open0.formShown, true); assert.equal(open0.expanded, 'true');
        await page.click('#foldBtn');
        const closed = await foldInfo(); assert.equal(closed.formShown, false); assert.equal(closed.expanded, 'false'); assert.ok(closed.leftW === open0.leftW && closed.leftH === open0.leftH && closed.page === 0 && closed.header, JSON.stringify([open0, closed]));
        await page.setViewportSize({ width: 640, height: 880 });
        const narrow = await foldInfo(); assert.ok(narrow.leftW <= 640 - 24 && narrow.leftH === open0.leftH && narrow.page === 0 && narrow.header && !narrow.formShown, '좁은 창에서 접은 상태 ' + JSON.stringify(narrow));
        await page.setViewportSize({ width: 1304, height: 880 });
        await page.click('#foldBtn'); const open1 = await foldInfo(); assert.deepEqual([open1.formShown, open1.leftW, open1.expanded], [true, open0.leftW, 'true']);
        // 독립창 앱(2026-11-20): 앱이 주는 window.chrome.webview를 흉내 낸다. 주소의 토큰을 X-SS-Token으로 보내고,
        // 접으면 창 폭을 화살표 옆까지 줄이라고(resize-window:-N), 펴면 다시 N만큼 늘리라고 앱에 알린다. 접힘 상태는 다시 열어도 그대로
        const np = await browser.newPage({ viewport: { width: 1304, height: 880 } }); np.on('pageerror', e => errors.push(String(e))); await shortTab(np);
        await np.addInitScript(() => { window.chrome = window.chrome || {}; window.chrome.webview = { postMessage: m => { (window.__msgs = window.__msgs || []).push(m); } }; });
        const tok = 'a'.repeat(64); seenTokens.clear();
        await np.goto(`http://127.0.0.1:${port}/short-stoploss.html#token=${tok}`); await np.waitForSelector('#lotsTable tbody tr.pick');
        assert.ok(seenTokens.has('S' + tok.slice(0, 8)) && !seenTokens.has(tok), '여는 토큰은 바꾸는 데만 쓰고 대주 API에는 창 토큰'); assert.equal(await np.evaluate(() => location.hash), '', '주소에서 토큰을 지운다');
        // 항상 위 체크박스(2026-11-26 사용자 요청): 독립창 앱에서만 보이고, 켜고 끄면 앱에 topmost 메시지를 보낸다. 머리줄이 넘치지 않는다.
        assert.equal(await page.isVisible('#topmostWrap'), false, '브라우저에서는 항상 위를 감춤'); assert.equal(await np.isVisible('#topmostWrap'), true, '앱에서는 항상 위가 보임');
        // 기본값 켜짐(2026-12-18 사용자 요청): 열자마자 체크돼 있고 앱에 topmost:true를 보낸다. 끄면 기억해 다시 열어도 꺼진 채로 둔다
        assert.equal(await np.isChecked('#topmost'), true, '항상 위 기본 켜짐'); assert.ok((await np.evaluate(() => window.__msgs || [])).includes('topmost:true'), '열 때 앱에 topmost:true');
        await np.uncheck('#topmost'); assert.equal(await np.evaluate(() => localStorage.getItem('ss-topmost')), 'false'); await np.check('#topmost'); assert.equal(await np.evaluate(() => localStorage.getItem('ss-topmost')), 'true');
        // 메인창과 보기배율 동기화(2026-11-26 사용자 요청): 기본 끔이면 메인 배율(200%)을 따라가지 않아 Ctrl+로 키운 배율이 유지되고, 켜면 바로 따라간다. 시계 오른쪽 → 동기화 → 항상 위 순서
        await np.waitForTimeout(2600); assert.equal(await np.isChecked('#scaleSync'), false, '기본 끔');
        assert.deepEqual((await np.evaluate(() => window.__msgs || [])).filter(m => m.startsWith('page-scale:')), [], '끔: 메인 배율을 따라가지 않음');
        await np.check('#scaleSync'); await np.waitForFunction(() => (window.__msgs || []).includes('page-scale:2'));
        assert.equal(await np.evaluate(() => localStorage.getItem('ss-scale-sync')), 'true', '이 창에 저장');
        await np.uncheck('#scaleSync'); const nScale = (await np.evaluate(() => window.__msgs)).filter(m => m.startsWith('page-scale:')).length; await np.waitForTimeout(5600);
        assert.equal((await np.evaluate(() => window.__msgs)).filter(m => m.startsWith('page-scale:')).length, nScale, '다시 끄면 더 따라가지 않음');
        assert.ok(await np.evaluate(() => { const r = id => document.getElementById(id).getBoundingClientRect(); return r('clock').right <= r('scaleSync').left && r('scaleSync').right <= r('topmost').left && Math.abs(r('clock').top + r('clock').height / 2 - (r('topmost').top + r('topmost').height / 2)) < 4; }), '시계 → 동기화 → 항상 위, 한 줄');
        assert.deepEqual((await np.evaluate(() => window.__msgs || [])).filter(m => m.startsWith('topmost:')), ['topmost:true', 'topmost:false', 'topmost:true'], '열 때 켬 · 끔 · 다시 켬');
        assert.ok(await np.$eval('.ss-top', h => h.scrollWidth <= h.clientWidth && document.querySelector('.ss-topmost').getBoundingClientRect().right <= h.getBoundingClientRect().right), '1200 폭 머리줄에 항상 위가 다 보임');
        const nInfo = () => np.evaluate(() => ({ msgs: window.__msgs || [], leftW: Math.round(document.querySelector('.ss-left').getBoundingClientRect().width), closed: document.body.classList.contains('form-closed'), fold: JSON.parse(localStorage.getItem('short-stoploss-fold') || 'null'), need: Math.ceil(document.querySelector('.ss-fold').getBoundingClientRect().right) + 12 }));
        const n0 = await nInfo(); assert.deepEqual(n0.msgs.filter(m => m.startsWith('resize-window')), [], '처음에는 창 크기를 바꾸지 않는다');
        await np.click('#foldBtn'); const n1 = await nInfo();
        const cut = 1304 - n1.need; assert.ok(cut > 400, JSON.stringify(n1));
        assert.deepEqual(n1.msgs.filter(m => m.startsWith('resize-window')), [`resize-window:${-cut},0,1304,880`], JSON.stringify(n1));
        assert.equal(n1.leftW, n0.leftW, '접어도 잔고 · 감시 목록 폭 그대로'); assert.deepEqual(n1.fold, { closed: true, left: n1.fold.left, openWidth: 1304 });
        // 앱이 창을 줄인 것처럼 화면 폭을 맞춘다. 접은 채로 닫았다 다시 열면(앱이 접은 크기로 창을 연다) 접힌 상태로 열리고 창 크기는 건드리지 않는다
        await np.setViewportSize({ width: n1.need, height: 880 });
        await np.reload(); await np.waitForSelector('#lotsTable tbody tr.pick'); const n2 = await nInfo();
        assert.equal(n2.closed, true); assert.equal(n2.leftW, n0.leftW); assert.deepEqual(n2.msgs.filter(m => m.startsWith('resize-window')), [], JSON.stringify(n2));
        assert.ok(seenTokens.size === 1 && usedLaunch.size === 1, '새로고침 뒤에도 같은 창 토큰(다시 바꾸지 않음)');
        // 펴기(2026-11-28 사용자 지적: 설정란이 왼쪽에 잠깐 보였다가 오른쪽으로 옮겨 감): 창을 먼저 늘려 달라고 하고, 창이 늘어나기 전에는 설정란을 보이지 않는다
        await np.click('#foldBtn'); const n3 = await nInfo();
        assert.deepEqual(n3.msgs.filter(m => m.startsWith('resize-window')), [`resize-window:${cut},0,${n1.need},880`], JSON.stringify(n3));
        assert.equal(n3.closed, true, '창이 늘어나기 전에는 접힌 그대로'); assert.deepEqual(n3.fold, { closed: false });
        const flash = await np.evaluate(() => { const f = document.getElementById('formCard').getBoundingClientRect(); return f.width > 0 && f.left < innerWidth / 2; }); assert.equal(flash, false, '설정란이 왼쪽에 보이지 않음');
        await np.setViewportSize({ width: 1304, height: 880 }); await np.waitForFunction(() => !document.body.classList.contains('form-closed'), null, { timeout: 2000 });
        assert.ok(await np.evaluate(() => { const f = document.getElementById('formCard').getBoundingClientRect(), l = document.querySelector('.ss-left').getBoundingClientRect(); return f.left > l.right && Math.abs(f.top - l.top) < 2; }), '창이 늘어난 뒤 설정란은 오른쪽에');
        // 메인 화면 버튼을 다시 누르면 앱이 새 토큰을 넘긴다(서버 재시작 뒤 이어 쓰기)
        await np.check('#topmost'); const topBefore = (await np.evaluate(() => window.__msgs)).filter(m => m === 'topmost:true').length;
        const tok2 = 'b'.repeat(64); await np.evaluate(t => window.refreshNativeShortStopLossCredentials(t), tok2); await np.waitForTimeout(500);
        assert.equal((await np.evaluate(() => window.__msgs)).filter(m => m === 'topmost:true').length, topBefore + 1, '메인 화면에서 다시 열어도(앱이 항상 위를 끔) 체크돼 있으면 다시 켠다'); await np.uncheck('#topmost');
        assert.ok(seenTokens.has('S' + tok2.slice(0, 8)), '새 창 토큰으로 다시 조회');
        // 이미 쓴 여는 토큰이 다시 오면 안내를 띄우되, 쓰던 창 토큰으로 계속 조회한다
        seenTokens.clear(); await np.evaluate(t => window.refreshNativeShortStopLossCredentials(t), tok); await np.waitForTimeout(2600);
        assert.match(await np.textContent('#messageText'), /이미 쓴 연결/); assert.ok(seenTokens.has('S' + tok2.slice(0, 8)), '쓰던 창 토큰 유지');
        await np.close();
        // 예전 크기(1200×660)로 기억된 창(2026-11-28 사용자 요청: 스크롤이 생기지 않게): 열 때 한 번만 폭 104(2026-12-02 금액 열로 1304까지, 예전 20) · 설정란이 넘치는 높이만큼 늘려 달라고 앱에 알린다
        {
            const op = await browser.newPage({ viewport: { width: 1200, height: 660 } }); op.on('pageerror', e => errors.push(String(e))); await shortTab(op);
            await op.addInitScript(() => { window.chrome = window.chrome || {}; window.chrome.webview = { postMessage: m => { (window.__msgs = window.__msgs || []).push(m); } }; });
            await op.goto(`http://127.0.0.1:${port}/short-stoploss.html#token=${'c'.repeat(64)}`); await op.waitForSelector('#lotsTable tbody tr.pick');
            await op.evaluate(() => { localStorage.removeItem('short-stoploss-fold'); }); await op.reload(); await op.waitForSelector('#lotsTable tbody tr.pick'); await op.waitForTimeout(2600);
            const over = await op.evaluate(() => { const f = document.getElementById('formCard'); return f.scrollHeight - f.clientHeight; });
            const sent = (await op.evaluate(() => window.__msgs || [])).filter(m => m.startsWith('resize-window'));
            assert.ok(over > 100 && sent.length === 1 && sent[0] === `resize-window:104,${over},1200,660`, '예전 크기 창 늘리기 ' + JSON.stringify({ over, sent }));
            await op.close();
        }
        // 설정란 i 풍선은 왼쪽 칸 경계에 잘리지 않고 창 안에 다 보인다(2026-11-20 사용자 지적)
        for (const label of ['미체결 정정 설명', '수량 설명']) {
            // 설정란이 세로로 스크롤되므로(2026-11-28) 먼저 보이게 스크롤한 뒤 올린다(스크롤하면 풍선이 닫힌다)
            await page.locator(`.ss-form [aria-label="${label}"]`).scrollIntoViewIfNeeded(); await page.waitForTimeout(150);
            await page.hover(`.ss-form [aria-label="${label}"]`);
            const b = await page.evaluate(() => { const r = document.getElementById('floatTip').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, vis: getComputedStyle(document.getElementById('floatTip')).display, w: innerWidth, h: innerHeight }; });
            assert.ok(b.vis === 'block' && b.l >= 0 && b.r <= b.w && b.t >= 0 && b.b <= b.h, label + ' ' + JSON.stringify(b));
        }
        assert.equal(await page.locator('.ss-form [aria-label="주문 거래소 설명"]').count(), 0, '주문 거래소 i는 주문창 i(정책)로 합쳐졌다(2026-12-18 사용자 요청)');
        await page.mouse.move(5, 5);
        // 정책 i
        await page.click('#policyBtn'); assert.match(await page.textContent('#policyBody'), /추격 한도/);
        // 안내(i) 창의 닫기(2026-12-19): 맨 위는 'x'가 아니라 '닫기' 글자, 맨 아래에도 닫기
        assert.deepEqual(await page.$$eval('#policyModal [data-close]', list => list.map(b => b.textContent.trim())), ['닫기', '닫기'], '정책 창 닫기 단추는 위 · 아래 두 개');
        await page.locator('#policyModal [data-close]').last().click(); assert.equal(await page.$eval('#policyModal', m => m.hidden), true, '맨 아래 닫기로 닫힌다');
        await page.click('#policyBtn');
        // 주문 거래소 설명 합침(2026-12-18): 막대 · 표 · 장 시작 · 종가 단일가 · 장 마감 뒤 설명이 주문창 i 안에 그대로 있다
        assert.equal(await page.locator('#policyBody .exbar').count(), 1, '시간대 막대');
        assert.equal(await page.locator('#policyBody table:nth-of-type(2) tbody tr').count(), 8);
        assert.match(await page.textContent('#policyBody'), /15:30~15:40: NXT 애프터 단일가라 새로 판정/);
        assert.equal(await page.locator('#policyBody .mk-unk').count(), 0, '? 칸 없음(11/30 08:00~08:50 SOR 확인으로 모두 채움)');
        assert.match(await page.textContent('#policyBody'), /11\/30 08:20 프리마켓 SOR 주문도 NXT에서 체결/);
        // 11/25 실계좌 시험 결과가 풍선 표와 설명에도 보인다(2026-11-26 사용자 요청)
        const tipText = await page.textContent('#policyBody');
        assert.match(tipText, /접수 × 장개시전 \(11\/25\)/); assert.match(tipText, /접수 ○ · 체결 ○ → NXT \(11\/25\)/);
        assert.match(tipText, /2번 모두 NXT에서 체결/); assert.match(tipText, /NXT는 08:50~09:00 · 15:20~15:30에 신규 주문을 받지 않습니다/);
        // 2026-12-02: 09:00:30 정정 보류 · 15:20:05부터 KRX 예상체결가(ka10007) 설명
        assert.match(tipText, /09:00~09:00:30: KRX 시가 단일가/); assert.match(tipText, /15:20~15:30: KRX 종가 단일가라 판정 · 주문하지 않습니다/); assert.match(tipText, /15:30~15:40: NXT 애프터 단일가라 새로 판정 · 주문하지 않습니다/); assert.doesNotMatch(tipText, /예상체결가로 판정합니다/);

        // 정책 표 3개: 확인 주기(3줄) · 엔진 시간표(8줄, 2026-11-24) · 서버 재시작(5줄)
        assert.equal(await page.locator('#policyBody table').count(), 3);
        assert.ok((await page.locator('#policyBody table').nth(0).textContent()).includes('내 주문체결(00) · 3초 조회')); assert.equal(await page.locator('#policyBody table').nth(0).locator('tbody tr').count(), 3);
        const tt = page.locator('#policyBody table').nth(1);
        assert.deepEqual(await tt.locator('thead th').allTextContents(), ['시간', 'KRX', 'NXT', 'SOR', '판정(현재가)', '엔진 주문']);
        assert.equal(await tt.locator('tbody tr').count(), 8);
        assert.deepEqual(await tt.locator('tbody tr').nth(5).locator('th, td').allTextContents(), ['15:40~16:00', '접수 × 장종료 (11/24)', '접수 ○ · 체결 ○', '접수 ○ · 체결 ○ → NXT (11/25)', 'NXT 체결가', 'NXT (비대상은 16:00 대기)']);
        assert.deepEqual(await tt.locator('tbody tr').nth(4).locator('.mk').evaluateAll(n => n.map(x => [x.textContent, getComputedStyle(x).backgroundColor])),
            [['×', 'rgb(138, 147, 163)'], ['×', 'rgb(138, 147, 163)'], ['○', 'rgb(31, 138, 76)'], ['△', 'rgb(242, 193, 78)'], ['○', 'rgb(31, 138, 76)'], ['△', 'rgb(242, 193, 78)']], '기호마다 색');
        // 15:30~15:40 SOR은 11/27 실계좌로 NXT 15:40 단일가 체결 확인. 08:00~08:50 SOR은 11/30 NXT 체결 확인
        assert.equal((await tt.locator('tbody tr').nth(4).locator('td').nth(2).textContent()), '접수 ○ (11/25) · 체결 △ 15:40 → NXT (11/27)');
        // 08:00~08:50 SOR은 11/30 실계좌로 NXT 체결 확인 → ? 칸 없음
        assert.equal((await tt.locator('tbody tr').nth(0).locator('td').nth(2).textContent()), '접수 ○ (11/25) · 체결 ○ → NXT (11/30)');
        assert.equal(await tt.locator('.mk-unk').count(), 0, '? 칸 없음');
        assert.ok(await page.$eval('#policyModal .modal-box', b => b.scrollWidth <= b.clientWidth), '시간표가 가로로 넘치지 않음');
        assert.match(await page.locator('#policyBody table').nth(2).textContent(), /주문 전에 꺼짐/); assert.equal(await page.locator('#policyBody table').nth(2).locator('tbody tr').count(), 5);
        // 회귀(2026-11-27 사용자 지적): 10주 중 9주를 감시 등록 → 그 감시 건을 본 뒤 같은 종목 잔고를 고르면 '주' 칸은 남은 1주, 조건 추가 켜짐
        // (전: '주' 칸에 감시 건의 9주가 남아 "남은 가능수량 1주보다 많습니다"로 조건 추가가 꺼졌다)
        await page.click('#policyClose').catch(() => {}); await page.keyboard.press('Escape');
        k.qty = 10; k.many = false; await page.click('#refreshBtn'); await page.waitForFunction(() => /10/.test(document.querySelector('#lotsTable tbody tr td:nth-child(3)')?.textContent || ''));
        assert.equal((await page.evaluate(async () => { const st = await (await fetch('/api/short-stoploss/state')).json(), key = st.lots.find(l => l.code === '004980').key; const r = await fetch('/api/short-stoploss/watches', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lotKey: key, trigger: 7300, ticks: 10, chasePct: 10, qtyMode: 'shares', qtyValue: 9 }) }); return r.status; })), 200);
        await page.click('#refreshBtn'); await page.waitForFunction(() => [...document.querySelectorAll('#watchTable tbody tr.pick')].some(tr => /9주/.test(tr.textContent)));
        await page.locator('#watchTable tbody tr.pick', { hasText: '9주' }).first().click(); assert.equal(await page.inputValue('#qtyShares'), '9');
        await page.locator('#lotsTable tbody tr.pick').first().click();
        assert.deepEqual([await page.inputValue('#qtyShares'), await page.inputValue('#qtyPct'), await page.textContent('#fLot'), await page.isVisible('#qtyNote'), await page.isDisabled('#addBtn')], ['1', '100', '1주 (감시 등록 9주 제외) · 매입단가 7,030', false, false]);
        // 100%-1주: 남은 1주면 쓸 수 없다고 알리고 조건 추가 꺼짐
        await page.check('input[name="qtyMode"][value="pct"]'); await page.selectOption('#qtyPct', '-1'); assert.deepEqual([await page.textContent('#qtyNote'), await page.isDisabled('#addBtn')], ['100%-1주는 남은 가능수량이 2주 이상일 때만 쓸 수 있습니다', true]);
        await page.selectOption('#qtyPct', '100');
        // 남은 수량보다 많이 치면 남은 수량으로 바뀐다(2026-11-27 사용자 요청)
        await page.check('input[name="qtyMode"][value="shares"]'); await page.fill('#qtyShares', ''); await page.locator('#qtyShares').pressSequentially('5');
        assert.deepEqual([await page.inputValue('#qtyShares'), await page.isVisible('#qtyNote'), await page.isDisabled('#addBtn')], ['1', false, false]);
        // '주' 칸 위아래 화살표(2026-11-27): 남은 1주에서 ↑ 꺼짐 · ↓ 꺼짐(1주가 최소)
        await page.check('input[name="qtyMode"][value="shares"]'); assert.deepEqual([await page.isDisabled('#sharesUp'), await page.isDisabled('#sharesDown')], [true, true]);
        // 9주 감시 건을 지우면 남은 10주 → 100%-1주 = 9주
        await page.evaluate(async () => { const st = await (await fetch('/api/short-stoploss/state')).json(); for (const w of st.watches.filter(w => w.status === '감시중')) await fetch('/api/short-stoploss/watches/' + w.id, { method: 'DELETE' }); });
        await page.click('#refreshBtn'); await page.waitForTimeout(1500); await page.locator('#lotsTable tbody tr.pick').first().click();
        await page.check('input[name="qtyMode"][value="pct"]'); await page.selectOption('#qtyPct', '-1');
        assert.deepEqual([await page.textContent('#qtyCalc'), await page.isDisabled('#addBtn')], ['9주', false]);
        // 수량 줄(2026-11-27 사용자 결정): "남은 N주의" 문구 없음, '주'를 골라도 % 뒤 주 수가 그대로 보이고 줄 · 설정창 너비가 변하지 않는다
        const qtyBox = () => page.evaluate(() => [[...document.querySelector('.qty-row').querySelectorAll('span, label')].filter(n => !n.closest('.tip')).some(n => /남은 [0-9,]+주의/.test(n.textContent)), document.getElementById('qtyCalc').textContent, Math.round(document.querySelector('.qty-row').getBoundingClientRect().width), Math.round(document.getElementById('formCard').getBoundingClientRect().width), document.querySelector('.qty-row').getBoundingClientRect().height < 30]);
        const qtyPctMode = await qtyBox(); await page.check('input[name="qtyMode"][value="shares"]'); const qtySharesMode = await qtyBox();
        assert.deepEqual(qtySharesMode, qtyPctMode, '수량 % ↔ 주 전환에도 같은 모양: ' + JSON.stringify([qtyPctMode, qtySharesMode]));
        assert.deepEqual(qtyPctMode.slice(0, 2), [false, '9주']);
        await page.check('input[name="qtyMode"][value="pct"]');
        assert.ok(await page.$eval('#qtyPct', n => n.scrollWidth <= n.clientWidth + 1 && n.closest('.row').scrollWidth <= n.closest('.row').clientWidth + 1), '100%-1주가 칸 안에 보임');
        assert.equal(await page.inputValue('#qtyPct'), '-1', '잔고를 고르면 기본 100%-1주');
        // '주' 칸: 화살표 ↑ ↓ · 키보드, 1 ~ 남은 10주
        await page.check('input[name="qtyMode"][value="shares"]'); await page.fill('#qtyShares', '9'); await page.click('#sharesUp'); assert.equal(await page.inputValue('#qtyShares'), '10'); assert.equal(await page.isDisabled('#sharesUp'), true);
        await page.click('#sharesDown'); await page.locator('#qtyShares').press('ArrowDown'); assert.equal(await page.inputValue('#qtyShares'), '8');
        await page.fill('#qtyShares', '1'); assert.equal(await page.isDisabled('#sharesDown'), true);
        assert.ok(await page.evaluate(() => { const r = document.getElementById('sharesUp').closest('.row'), c = document.getElementById('formCard').getBoundingClientRect(); const mid = n => { const b = n.getBoundingClientRect(); return b.top + b.height / 2; }; return [...r.children].every(x => x.getBoundingClientRect().right <= c.right + 0.5 && x.getClientRects().length === 1) && Math.abs(mid(document.querySelector('input[name="qtyMode"][value="pct"]')) - mid(document.getElementById('qtyShares'))) <= 4 && document.querySelector('.qty-row > span').getClientRects().length === 1 && document.querySelector('.qty-row > span').getBoundingClientRect().height < 24; }), '수량 줄은 줄바꿈 없이 한 줄, 카드 안(2026-11-27: 줄바꿈 대신 칸 · 간격을 줄이고 모자라면 설정창이 넓어짐)');
        // 수량 줄(2026-11-27 사용자 요청): % 쪽과 주 쪽 사이를 벌림(14px 이상), 남은 수량이 큰 종목(12,345주)도 한 줄 · 설정 카드 안
        await page.evaluate(async () => { const st = await (await fetch('/api/short-stoploss/state')).json(); for (const w of st.watches.filter(w => w.status === '감시중')) await fetch('/api/short-stoploss/watches/' + w.id, { method: 'DELETE' }); });
        k.qty = 12345; await page.click('#refreshBtn'); await page.waitForFunction(() => /12,345/.test(document.querySelector('#lotsTable tbody tr td:nth-child(3)')?.textContent || ''));
        await page.locator('#lotsTable tbody tr.pick').first().click(); await page.check('input[name="qtyMode"][value="pct"]'); await page.selectOption('#qtyPct', '-1');
        const bigQty = await page.evaluate(() => { const row = document.querySelector('.qty-row'), card = document.getElementById('formCard').getBoundingClientRect(), calc = document.getElementById('qtyCalc').getBoundingClientRect(), radio = document.querySelector('input[name="qtyMode"][value="shares"]').getBoundingClientRect();
            return { calc: document.getElementById('qtyCalc').textContent, gap: Math.round(radio.left - calc.right), oneLine: row.getBoundingClientRect().height < 30, inCard: [...row.querySelectorAll('*')].filter(n => n.offsetParent && !n.closest('.tipbox')).every(n => n.getBoundingClientRect().right <= card.right + 0.5) }; });
        assert.ok(bigQty.calc === '12,344주' && bigQty.gap >= 14 && bigQty.oneLine && bigQty.inCard, JSON.stringify(bigQty));
        // 청산 조건 박스(2026-11-28 사용자 결정): 익절(목표가 · 트레일링) · 손절 · 주문. 매입단가 7,030
        await page.setViewportSize({ width: 1500, height: 1000 });
        k.price = 7000; await page.click('#refreshBtn'); await page.waitForTimeout(1500);
        await page.locator('#lotsTable tbody tr.pick').first().click();
        assert.match(await page.textContent('#fLot'), / · 매입단가 7,030$/);
        // 기본: 손절 · 원(현재가)만 켜짐(예전과 같음), 익절 꺼짐
        assert.deepEqual([await page.isChecked('#stopOn'), await page.isChecked('#profitOn'), await page.isDisabled('#targetPct'), await page.isDisabled('#trailMin'), await page.$eval('#tpBox', b => b.classList.contains('dis'))], [true, false, true, true, true]);
        // 익절을 켜면 목표가 % 기본 -3.0(2026-11-29, 예전 -5.0) → 7,030 × 0.97 = 6,819.1 → 호가 내림 6,810원
        // 목표가 아래 라디오는 '목표가' 글자 첫 위치에서 시작(2026-11-28 사용자 요청, 1px 이내)
        assert.ok(await page.evaluate(() => { const lab = document.getElementById('targetOn').parentElement, r = document.createRange(); r.selectNodeContents(lab.lastChild);
            return [...document.querySelectorAll('input[name=targetMode]')].every(x => Math.abs(x.getBoundingClientRect().left - r.getBoundingClientRect().left) <= 1); }), '목표가 라디오 들여쓰기');
        assert.equal(await page.inputValue('#targetPrice'), '6,810', '목표가(원) 칸 기본값은 매입단가 -3%(비워 두지 않음, 2026-11-28 · 11-29)');
        await page.check('#profitOn'); assert.deepEqual([await page.textContent('#targetCalc'), await page.isDisabled('#targetPct'), await page.isDisabled('#targetPrice')], ['(6,810원)', false, true]);
        // 손절 % → 7,030 × 1.03 = 7,240.9 → 호가 올림 7,250원, 원 칸은 잠김. 화살표는 0.5%p씩
        await page.check('input[name="stopMode"][value="pct"]'); assert.deepEqual([await page.textContent('#stopCalc'), await page.isDisabled('#trigger')], ['(7,250원)', true]);
        await page.click('#slPctUp'); assert.deepEqual([await page.inputValue('#stopPct'), await page.textContent('#stopCalc')], ['+3.5', '(7,280원)']);
        await page.click('#tpPctDown'); assert.deepEqual([await page.inputValue('#targetPct'), await page.textContent('#targetCalc')], ['-3.5', '(6,780원)']);
        await page.fill('#targetPct', '-3.0'); await page.check('input[name="stopMode"][value="price"]');
        // 아무 조건도 켜지 않으면 조건 추가 꺼짐
        await page.uncheck('#stopOn'); await page.uncheck('#profitOn'); assert.equal(await page.isDisabled('#addBtn'), true);
        await page.check('#profitOn'); assert.equal(await page.isDisabled('#addBtn'), false);
        // 손절을 끈 채 조건 추가 → 확인 창(익절 박스 자리, 창 오른쪽 경계 안). '손절 켜기'는 창을 닫고 손절을 켠다
        await page.click('#addBtn'); await page.waitForSelector('#stopOffDlg:not([hidden])');
        const dlg = await page.evaluate(() => { const c = document.querySelector('#stopOffDlg .cf').getBoundingClientRect(), t = document.getElementById('tpBox').getBoundingClientRect(); return { dl: Math.round(c.left - t.left), dt: Math.round(c.top - t.top), right: c.right <= innerWidth - 7, text: document.getElementById('stopOffText').textContent }; });
        assert.ok(dlg.right && dlg.dl <= 0 && dlg.dt === 0 && /매입단가 7,030원/.test(dlg.text), JSON.stringify(dlg));
        await page.click('#stopOffNo'); assert.deepEqual([await page.isHidden('#stopOffDlg'), await page.isChecked('#stopOn')], [true, true]);
        // 그대로 등록: 손절 없이 익절 목표가(-3%) · 트레일링(15분 10이평)
        // 트레일링을 켜면 바로 아래 줄에 "시:분 현재 봉 종가 ≧ 이평 (차이%)"(서버가 키움 분봉으로 계산), 부등호는 위 줄 '≧'와 같은 가로 위치
        await page.check('#trailOn'); await page.waitForFunction(() => /현재/.test(document.getElementById('trNow').textContent));
        const pre = await page.evaluate(() => { const c = id => { const r = document.getElementById(id).getBoundingClientRect(); return r.left + r.width / 2; }; return { text: document.getElementById('trNow').textContent, d: Math.abs(c('trOp') - c('trLt')) }; });
        assert.ok(/^\d\d:\d\d 현재 7,020≧7,002\(\+0\.26%\)$/.test(pre.text) && pre.d <= 1, '트레일링 현재 줄 ' + JSON.stringify(pre));
        const charts = k.charts; await page.selectOption('#trailMa', '5'); await page.waitForFunction(() => /7,004/.test(document.getElementById('trNow').textContent));
        assert.equal(k.charts, charts, '이평만 바꾸면 서버가 20초 동안 같은 분봉을 다시 쓴다(키움 조회 안 늘어남)'); await page.selectOption('#trailMa', '10');
        await page.uncheck('#stopOn'); await page.click('#addBtn'); await page.click('#stopOffOk');
        await page.waitForFunction(() => /≤ 6,810/.test(document.querySelector('#watchTable tbody')?.textContent || ''));
        assert.equal(await page.locator('#watchTable tbody tr', { hasText: '6,810' }).locator('td').nth(5).textContent(), '≤ 6,81015분 10이평');
        assert.deepEqual(await page.locator('#watchTable tbody tr', { hasText: '6,810' }).locator('.cond-tags .tag').evaluateAll(t => t.map(x => x.title)), ['익절 목표가 ≤ 6,810 (매입단가 -3%)', '익절 트레일링 15분봉 종가 ≥ 10이평']);
        const saved = svc._state().watches.find(w => w.target === 6810 && w.profitOn); // 익절을 끈 건도 목표가 칸 값(기본 6,810)은 저장된다
        assert.deepEqual([saved.stopOn, saved.profitOn, saved.targetMode, saved.trailOn, saved.trailMin, saved.trailMa, saved.avgPrice], [false, true, 'pct', true, 15, 10, 7030]);
        // 감시 건을 골라도 트레일링 현재 줄이 보인다. 감시 목록 판정 칸에는 마지막 판정 봉 문구
        saved.trail = { bar: Date.parse('2026-11-20T10:30:00+09:00'), close: 7020, ma: 7045, at: clock.t, text: '시험' };
        await page.click('#refreshBtn'); await page.waitForTimeout(1500);
        await page.locator('#watchTable tbody tr', { hasText: '6,810' }).locator('td').nth(2).click();
        await page.waitForFunction(() => /현재 7,020≧7,002/.test(document.getElementById('trNow').textContent));
        assert.deepEqual([await page.isChecked('#stopOn'), await page.isChecked('#trailOn'), await page.inputValue('#targetPct')], [false, true, '-3.0'], '고른 감시 건의 설정이 칸에 채워짐');
        // ---- 현물 탭(2026-11-29 사용자 결정): 처음 열면 현물, 방향만 반대, 탭은 마지막에 보던 것 ----
        const sp = await browser.newPage({ viewport: { width: 1304, height: 880 } }); sp.on('pageerror', e => errors.push(String(e))); sp.on('dialog', d => d.accept());
        await sp.goto(`http://127.0.0.1:${port}/short-stoploss.html`); await sp.waitForSelector('#lotsTable tbody tr.pick');
        // ---- 잔고 탭(2026-12-05 사용자 결정): 현물 · 대주 탭을 '잔고' 하나로. 대주 행 옅은 파랑 · 신용(융자) 행 옅은 빨강, 이름 앞 / · * ----
        assert.deepEqual([await sp.title(), await sp.textContent('h1'), await sp.textContent('#tabHold'), await sp.getAttribute('#tabHold', 'aria-selected'), await sp.locator('#tabSpot, #tabShort').count()], ['주문', '주문', '잔고', 'true', 0], '탭은 잔고 하나');
        assert.deepEqual(await sp.$$eval('.ss-filter button', b => b.map(x => x.textContent + ':' + x.getAttribute('aria-pressed'))), ['전체:true', '현물:false', '대주:false'], '처음에는 전체');
        assert.deepEqual(await sp.$$eval('.ss-left h2', h => h.map(x => x.innerText.trim())), ['잔고', '감시 목록']);
        await sp.waitForFunction(() => document.querySelectorAll('#lotsTable tbody tr.pick').length === 4);
        {
            const rows = await sp.$$eval('#lotsTable tbody tr.pick', t => t.map(x => ({ n: x.querySelector('.name').firstChild.textContent, c: x.className.replace(/\b(pick|sel)\b/g, '').trim(), bg: getComputedStyle(x).backgroundColor })));
            assert.deepEqual(rows.map(r => [r.n, r.c]), [['삼성전자', ''], ['*성신양회', 'r-loan'], ['/성신양회', 'r-short'], ['/흥아해운', 'r-short']], '현물 · 신용 · 대주를 한 표에, 이름 앞 * · /');
            const lum = c => { const m = c.match(/\d+/g).map(Number); return m; };
            const [cash, loan, sh] = [rows[0].bg, rows[1].bg, rows[2].bg].map(lum);
            assert.ok(sh[2] > sh[0] + 8 && sh[0] >= 220 && sh[1] >= 220 && sh[2] >= 240, '대주 행은 아주 옅은 파랑 ' + rows[2].bg);
            assert.ok(loan[0] > loan[2] + 8 && loan[0] >= 240 && loan[1] >= 220 && loan[2] >= 220, '신용 행은 아주 옅은 빨강 ' + rows[1].bg);
            assert.notEqual(rows[0].bg, rows[1].bg); assert.notEqual(rows[0].bg, rows[2].bg); void cash;
        }
        // 행을 고르면 설정란 방향이 그 행을 따른다: 대주 행 → 대주상환(+틱 · ≧), 현물 행 → 매도(-틱 · ≦)
        await sp.locator('#lotsTable tbody tr.pick', { hasText: '/흥아해운' }).click();
        assert.deepEqual([await sp.evaluate(() => window.__ssSide()), await sp.$eval('#ticks option', o => o.textContent), await sp.evaluate(() => document.querySelector('#slBox .ge').innerText.trim())], ['short', '+10틱', '≧'], '대주 행 → 대주 방향');
        await sp.locator('#lotsTable tbody tr.pick', { hasText: '삼성전자' }).click();
        assert.deepEqual([await sp.evaluate(() => window.__ssSide()), await sp.$eval('#ticks option', o => o.textContent), await sp.evaluate(() => document.querySelector('#slBox .ge').innerText.trim())], ['spot', '-10틱', '≦'], '현물 행 → 현물 방향');
        // 감시 목록 판정 · 결과의 손익률(2026-12-05 사용자 요청): 매입단가 대비 +/-부호 소수점 1자리. 현물은 오르면 +, 대주는 내리면 +
        assert.deepEqual(await sp.evaluate(() => {
            const lots = [{ key: 'spot|a', price: 7000, sellPrice: 6900 }, { key: 'short|b', price: 1559, sellPrice: 1500 }], t = w => window.__ssPnlText(w, lots);
            return [t({ side: 'spot', status: '감시중', lotKey: 'spot|a', avgPrice: 6900 }), t({ side: 'spot', status: '감시중', lotKey: 'spot|a', avgPrice: 7100 }), t({ side: 'short', status: '감시중', lotKey: 'short|b', avgPrice: 1500 }),
                t({ side: 'short', status: '감시중', lotKey: 'short|b', avgPrice: 1560 }), t({ side: 'spot', status: '체결완료', lotKey: 'spot|a', avgPrice: 7000, orders: [{ fillPrices: [7070] }] }), t({ side: 'short', status: '체결완료', lotKey: 'short|b', avgPrice: 1500, orders: [{ fillPrices: [1490, 1500] }] }),
                t({ side: 'spot', status: '감시중', lotKey: 'spot|a', avgPrice: 7000 }), t({ side: 'spot', status: '실패', lotKey: 'spot|a', avgPrice: 6900 })];
        }), ['손익 +1.4%', '손익 -1.4%', '손익 -3.9%', '손익 +0.1%', '손익 +1.0%', '손익 +0.3%', '손익 0.0%', ''], '현물은 오르면 +, 대주는 내리면 +, 소수 첫째 자리, 감시 중 = 현재가 · 체결 뒤 = 체결가 평균, 실패 · 가격 없음은 빈 값');
        await sp.click('.ss-filter button[data-filter="spot"]');
        await sp.waitForFunction(() => document.querySelectorAll('#lotsTable tbody tr.pick').length === 2);
        assert.deepEqual([await sp.evaluate(() => window.__ssFilter()), await sp.evaluate(() => window.localStorage.getItem('order-filter'))], ['spot', 'spot']);
        assert.deepEqual(await sp.$$eval('#lotsTable thead th', t => t.map(x => x.innerText.trim())), ['종목', '보유수량', '가능수량', '매입액', '매입단가', '현재가', '평가손익', '대출일', '만기일']);
        assert.deepEqual(await sp.$$eval('#lotsTable tbody tr.pick', t => t.map(x => x.querySelector('.name').innerText.replace(/\s+/g, ' ').trim())), ['삼성전자현금', '*성신양회융자'], '현금 · 융자 줄, 대주 행은 빠짐');
        await sp.waitForFunction(() => /당일 미수금/.test(document.getElementById('unclTags').textContent));
        assert.deepEqual(await sp.$$eval('#unclTags .kind', n => n.map(x => x.textContent)), ['3699-5772', '당일 미수금', 'D+1 미수금', 'D+2 미수금'], '이름은 박스(2026-12-18)');
        assert.equal((await sp.innerText('#unclTags')).replace(/\s+/g, ' '), '3699-5772 당일 미수금 0.5 만원, D+1 미수금 1,582.6 만원, D+2 미수금 0원', '당일 · D+1 · D+2 미수금(2026-12-18)');
        assert.equal(await sp.locator('#lotsTable .mi-box').count(), 0, '종목별 미수 박스는 없음(키움이 종목별 미수를 주지 않음)');
        assert.deepEqual(await sp.evaluate(() => [0, 5000, 35057181, 1234567890, 1e8, 123456789012345].map(window.__ssKrw)), ['0원', '0.5 만원', '3,505.7 만원', '12.3 억원', '1.0 억원', '123.4 조원'], '금액 단위');
        assert.equal(await sp.$$eval('#lotsTable tbody tr.pick .code', t => t.filter(c => c.scrollWidth > c.clientWidth + 0.5).length), 0, '미수 박스를 붙여도 종목코드 · 계좌 박스가 잘리지 않음')
        assert.deepEqual(await sp.$$eval('#ticks option', o => [o[0].textContent, o.at(-1).textContent]), ['-10틱', '-1틱']);
        assert.deepEqual(await sp.$$eval('#chasePct option', o => [o[0].textContent, o.at(-1).textContent]), ['-10%', '-1%']);
        assert.deepEqual(await sp.evaluate(() => [...document.querySelectorAll('#slBox .ge, #targetSub .le, #trOp')].map(x => x.innerText.trim())), ['≧', '≧', '≦', '≦', '≦'], '목표가 ≧ · 트레일링 ≦ · 손절 ≦(화면 순서)');
        assert.deepEqual(await sp.evaluate(() => [...document.querySelectorAll('#tpBox .tag.tp, #slBox .tag.sl')].map(x => x.innerText.trim())), ['오르면', '내리면']);
        assert.equal(await sp.evaluate(() => document.getElementById('upperLimit').parentElement.innerText.trim()), '하한가로');
        // 회귀(2026-12-02 사용자 지적: 종목명이 길면 현금 꼬리표가 줄바꿈돼 설정란 높이가 바뀜): 순서는 KRX · NXT → 현금(위) · 종목코드(아래) → 종목명, 한 줄 고정 높이
        const spForm = () => sp.evaluate(() => Math.round(document.getElementById('formCard').scrollHeight));
        const spBefore = [await spForm(), Math.round(await sp.$eval('#fName', n => n.getBoundingClientRect().height))];
        await sp.locator('#lotsTable tbody tr.pick').first().click();
        assert.deepEqual(await sp.$eval('#fName', n => [...n.children].map(c => c.className)), ['ex', 'fn-kc', 'fn-name'], '종목 줄 순서');
        assert.deepEqual(await sp.$eval('#fName .fn-kc', n => [...n.children].map(c => c.textContent)), ['현금', '005930'], '현금 위 · 종목코드 아래');
        for (const long of ['삼성전자', 'TIGER 미국S&P500레버리지(합성 H) 아주 긴 종목 이름']) {
            const g = await sp.evaluate(t => { document.querySelector('#fName .fn-name').textContent = t; const r = id => document.querySelector(id).getBoundingClientRect(), n = r('#fName'), kc = r('#fName .fn-kc'), nm = document.querySelector('#fName .fn-name');
                return { h: Math.round(n.height), form: Math.round(document.getElementById('formCard').scrollHeight), oneLine: Math.abs(kc.top + kc.height / 2 - (n.top + n.height / 2)) <= 1 && nm.getClientRects().length === 1 && r('#fName .fn-name').right <= n.right + 0.5 }; }, long);
            assert.deepEqual(g, { h: spBefore[1], form: spBefore[0], oneLine: true }, '종목명 길이와 상관없이 한 줄 · 높이 그대로 ' + long + ' ' + JSON.stringify([g, spBefore]));
        }
        assert.match(await sp.textContent('#fLot'), / · 매입단가 7,100$/);
        assert.equal(await sp.inputValue('#targetPrice'), '7,320', '목표가 기본값 매입단가 +3% = 7,313 → 호가 올림 7,320');
        await sp.check('#profitOn'); assert.deepEqual([await sp.inputValue('#targetPct'), await sp.textContent('#targetCalc')], ['+3.0', '(7,320원)']);
        await sp.check('input[name="stopMode"][value="pct"]'); assert.deepEqual([await sp.inputValue('#stopPct'), await sp.textContent('#stopCalc')], ['-3.0', '(6,880원)'], '손절 % = 7,100 × 0.97 = 6,887 → 호가 내림 6,880');
        await sp.click('#slPctUp'); assert.deepEqual([await sp.inputValue('#stopPct'), await sp.textContent('#stopCalc')], ['-2.5', '(6,920원)'], '↑는 화면 숫자 기준 +0.5');
        assert.equal(await sp.textContent('#chaseNote'), '6,230원', '추격 한도(아래, 기본 10%) = 6,920 × 0.9 = 6,228 → 호가 올림 6,230');
        await sp.check('#trailOn'); await sp.waitForFunction(() => /현재/.test(document.getElementById('trNow').textContent));
        assert.match(await sp.textContent('#trNow'), /^\d\d:\d\d 현재 7,000≦7,018\(-0\.26%\)$/, '트레일링 현재 줄: 종가 7,000 ≦ 이평 7,018');
        { const f = await sp.evaluate(() => { const c = document.getElementById('formCard'); return [document.documentElement.scrollHeight - innerHeight, c.scrollHeight - c.clientHeight, c.getBoundingClientRect().top > 120]; }); assert.ok(f[0] === 0 && f[1] >= 0 && f[1] <= 45 && f[2] === false, '현물 탭 1304×880: 창 전체 스크롤 없음, 설정란은 접힌 진입 박스 한 줄(약 38px)만큼만 안에서 스크롤(2026-12-05 사용자 결정: 진입 박스가 늘면 설정란 안에서 스크롤) ' + JSON.stringify(f)); }
        if (process.env.SS_SHOT) await sp.screenshot({ path: process.env.SS_SHOT });
        await sp.click('#addBtn');
        await sp.waitForFunction(() => /≤ 6,920/.test(document.querySelector('#watchTable tbody')?.textContent || ''));
        await sp.waitForFunction(() => /손익 -1.4%/.test(document.querySelector('#watchTable tbody tr')?.textContent || ''), null, { timeout: 8000 }); // 매입단가 7,100 · 현재가 7,000
        const sw = spotSvc._state().watches[0];
        assert.deepEqual([sw.kind, sw.trigger, sw.target, sw.lotKey, svc._state().watches.some(w => w.trigger === 6920)], ['cash', 6920, 7320, '005930:cash', false], '현물 건은 현물 서비스에만');
        assert.deepEqual(await sp.locator('#watchTable tbody tr').first().locator('.cond-tags .tag').evaluateAll(t => t.map(x => x.title)), ['익절 목표가 ≥ 7,320 (매입단가 +3%)', '익절 트레일링 15분봉 종가 ≤ 10이평', '손절 ≤ 6,920 (매입단가 -2.5%)']);
        // 열 정렬(2026-11-29): 거래대금 상위 표와 같은 화살표 · 점, 내림차순 → 오름차순 → 원래 순서, 2초 새로 그리기 뒤에도 유지
        const lotNames = () => sp.$$eval('#lotsTable tbody tr.pick .name', t => t.map(x => x.firstChild.textContent));
        const sortIcons = sel => sp.$$eval(sel + ' thead th', t => t.map(th => th.querySelector('.sort-icon circle') ? 'dot' : th.querySelector('.sort-icon path.u') ? 'arrow' : '-'));
        assert.deepEqual(await sortIcons('#lotsTable'), Array(9).fill('arrow'), '처음에는 모든 열에 화살표');
        assert.equal((await sortIcons('#watchTable')).at(-1), '-', '조작 열은 정렬하지 않음');
        assert.deepEqual(await sp.$$eval('#lotsTable thead th', t => t.map(x => x.innerText.trim())), ['종목', '보유수량', '가능수량', '매입액', '매입단가', '현재가', '평가손익', '대출일', '만기일'], '머리글 글자는 그대로');
        await sp.click('#lotsTable thead th:nth-child(2) .sort-btn');
        assert.deepEqual([await lotNames(), await sp.getAttribute('#lotsTable thead th:nth-child(2)', 'aria-sort'), await sortIcons('#lotsTable')],
            [['*성신양회', '삼성전자'], 'descending', ['dot', 'arrow', 'dot', 'dot', 'dot', 'dot', 'dot', 'dot', 'dot']], '보유수량 내림차순(20 · 10), 다른 열은 점');
        await sp.waitForTimeout(2600); assert.deepEqual(await lotNames(), ['*성신양회', '삼성전자'], '2초마다 새로 그려도 정렬 유지');
        await sp.click('#lotsTable thead th:nth-child(2) .sort-btn');
        assert.deepEqual([await lotNames(), await sp.getAttribute('#lotsTable thead th:nth-child(2)', 'aria-sort')], [['삼성전자', '*성신양회'], 'ascending']);
        await sp.click('#lotsTable thead th:nth-child(2) .sort-btn');
        assert.deepEqual([await lotNames(), await sortIcons('#lotsTable')], [['삼성전자', '*성신양회'], Array(9).fill('arrow')], '세 번째는 원래 순서 · 모두 화살표');
        // 매입액(2026-12-02): 키움 매입금액 71,000 · 138,000. 다른 열과 같은 정렬(내림 → 오름 → 원래)
        assert.deepEqual(await sp.$$eval('#lotsTable tbody tr.pick td:nth-child(4)', t => t.map(x => x.textContent)), ['71,000', '138,000']);
        await sp.click('#lotsTable thead th:nth-child(4) .sort-btn'); assert.deepEqual([await lotNames(), await sp.getAttribute('#lotsTable thead th:nth-child(4)', 'aria-sort')], [['*성신양회', '삼성전자'], 'descending'], '매입액 내림차순(138,000 · 71,000)');
        await sp.click('#lotsTable thead th:nth-child(4) .sort-btn'); assert.deepEqual(await lotNames(), ['삼성전자', '*성신양회'], '매입액 오름차순');
        await sp.click('#lotsTable thead th:nth-child(4) .sort-btn');
        await sp.click('#lotsTable thead th:nth-child(5) .sort-btn'); assert.deepEqual(await lotNames(), ['삼성전자', '*성신양회'], '매입단가 내림차순(7,100 · 6,900)');
        await sp.click('#lotsTable thead th:nth-child(5) .sort-btn'); await sp.click('#lotsTable thead th:nth-child(5) .sort-btn');
        if (process.env.SS_SHOT_SORT) { await sp.click('#lotsTable thead th:nth-child(7) .sort-btn'); await sp.screenshot({ path: process.env.SS_SHOT_SORT }); await sp.click('#lotsTable thead th:nth-child(7) .sort-btn'); await sp.click('#lotsTable thead th:nth-child(7) .sort-btn'); }
        // 대주만 보기: 대주 행만, 설정란도 대주 방향. 다시 열면 마지막에 고른 보기(대주)
        await sp.click('.ss-filter button[data-filter="short"]'); await sp.waitForFunction(() => { const b = document.querySelector('#lotsTable tbody'); return b && /성신양회/.test(b.textContent) && !/삼성전자/.test(b.textContent); });
        assert.deepEqual(await sp.$$eval('.ss-left h2', h => h.map(x => x.innerText.trim())), ['잔고', '감시 목록']);
        assert.deepEqual([await sp.innerText('#unclTags'), await sp.$eval('#ticks option', o => o.textContent), await sp.evaluate(() => document.querySelector('#slBox .ge').innerText.trim())], ['', '+10틱', '≧']);
        await sp.reload(); await sp.waitForSelector('#lotsTable tbody tr.pick');
        assert.deepEqual(await sp.$$eval('.ss-filter button', b => b.map(x => x.getAttribute('aria-pressed'))), ['false', 'false', 'true'], '다시 열면 마지막에 고른 대주 보기');
        // 잔고와 감시 목록 사이 끌어서 높이 조절(2026-12-05 사용자 요청): 띠를 아래로 끌면 잔고가 커지고 감시 목록이 줄며, 다시 열어도 유지, 두 번 누르면 반반
        {
            const hs = () => sp.evaluate(() => ({ a: document.getElementById('lotsCard').getBoundingClientRect().height, b: document.getElementById('watchCard').getBoundingClientRect().height, bar: document.getElementById('split').getBoundingClientRect().height, left: document.querySelector('.ss-left-inner').getBoundingClientRect().height }));
            const h0 = await hs(); assert.ok(Math.abs(h0.a - h0.b) <= 1 && h0.bar === 12 && Math.abs(h0.a + h0.b + h0.bar - h0.left) <= 1, '처음에는 반반 ' + JSON.stringify(h0));
            const bb = await sp.locator('#split').boundingBox(); await sp.mouse.move(bb.x + bb.width / 2, bb.y + 6); await sp.mouse.down(); await sp.mouse.move(bb.x + bb.width / 2, bb.y + 6 + 100, { steps: 5 }); await sp.mouse.up();
            const h1 = await hs(); assert.ok(h1.a > h0.a + 90 && h1.b < h0.b - 90 && Math.abs(h1.a + h1.b + h1.bar - h1.left) <= 1, '아래로 끌면 잔고가 커짐 ' + JSON.stringify([h0, h1]));
            const bb2 = await sp.locator('#split').boundingBox(); await sp.mouse.move(bb2.x + 20, bb2.y + 6); await sp.mouse.down(); await sp.mouse.move(bb2.x + 20, bb2.y - 3000, { steps: 4 }); await sp.mouse.up();
            const h2 = await hs(); assert.ok(h2.a >= 89 && h2.a <= 100 && h2.b > h0.b + 100, '끌어도 잔고 칸 최소 높이는 지킴 ' + JSON.stringify(h2));
            await sp.mouse.move(bb2.x + 20, h2.a + (await sp.locator('.ss-left-inner').boundingBox()).y + 6); await sp.mouse.down(); await sp.mouse.move(bb2.x + 20, bb2.y + 6 + 40, { steps: 4 }); await sp.mouse.up();
            const h3 = await hs(); await sp.reload(); await sp.waitForSelector('#lotsTable tbody tr.pick'); const h4 = await hs(); assert.ok(Math.abs(h4.a - h3.a) <= 2, '다시 열어도 비율 유지 ' + JSON.stringify([h3, h4]));
            await sp.locator('#split').focus(); await sp.keyboard.press('ArrowDown'); const h5 = await hs(); assert.ok(h5.a > h4.a, '키보드 ↓로도 조절');
            await sp.locator('#split').dblclick(); const h6 = await hs(); assert.ok(Math.abs(h6.a - h6.b) <= 1, '두 번 누르면 반반 ' + JSON.stringify(h6));
            assert.equal(await sp.evaluate(() => localStorage.getItem('short-stoploss-split')), null, '반반이면 저장값을 지움');
        }
        await sp.close(); spotSvc.stop();
        assert.deepEqual(errors, []);
        console.log('short-stoploss-browser: 모든 확인 통과');
    } finally { await browser.close(); server.close(); svc.stop(); }
})().catch(error => { console.error(error); process.exit(1); });
