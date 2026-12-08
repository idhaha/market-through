// 체결강도 카드(public/rank-strength-chart.js) 브라우저 시험: 한투 응답은 모의, 실제 화면 코드(공통 축 · 호버 · 캔들 · 자동 갱신)를 그대로 쓴다.
//  - 종목: 쏠림율 카드 선택을 따라가고, 쏠림율 카드 없이도 입력 · 종목수급 · 순위 테이블 선택과 저장값 복원이 된다 / 일 · 1분봉 전환 / 분봉이 채워지는 중(pending)이면 자동으로 다시 받아 점이 늘어난다
//  - 자동 갱신: RankChartAxis.refreshCharts(트레이딩 갱신 주기와 같은 경로)가 이 카드도 다시 받아 최신 값이 바뀐다
//  - 호버 값 · 100 기준선 위(빨강)/아래(파랑) 현재값 색 · 더 불러오기(과거 쪽 추가) · 캔들 토글(가격 캔들 그리기)
const fs = require('fs'), assert = require('node:assert/strict'), { chromium } = require('playwright');
(async () => {
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: { width: 1900, height: 1500 } }), errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.clock.install({ time: new Date('2026-12-07T12:00:00+09:00') });
        await page.addInitScript(() => {
            window.candleRects = 0; window.maStrokes = [];
            const proto = CanvasRenderingContext2D.prototype, clear = proto.clearRect, stroke = proto.stroke;
            const inCandle = canvas => canvas.closest?.('#rankStrengthChartPanel .rank-adr-candle-area');
            proto.clearRect = function (...a) { if (inCandle(this.canvas)) window.maStrokes = []; return clear.apply(this, a); };
            proto.stroke = function (...a) { if (inCandle(this.canvas)) window.maStrokes.push([this.strokeStyle, this.lineWidth]); return stroke.apply(this, a); };
            const old = CanvasRenderingContext2D.prototype.fillRect;
            CanvasRenderingContext2D.prototype.fillRect = function (...a) { if (this.canvas.closest?.('#rankStrengthChartPanel .rank-adr-candle-area')) window.candleRects++; return old.apply(this, a); };
        });
        const html = fs.readFileSync('public/index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, '');
        const requests = [], state = { latest: 98.5, minuteCalls: 0 };
        const dayRows = Array.from({ length: 40 }, (_, i) => { const d = new Date(Date.parse('2026-12-07T00:00:00+09:00') - (39 - i) * 86400000 * 1.0); return d; })
            .filter(d => ![0, 6].includes(new Date(d.getTime() + 9 * 3600000).getUTCDay())).map(d => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10).replaceAll('-', ''));
        const minutes = (count, day = '20261207') => Array.from({ length: count }, (_, i) => { const m = 540 + i; return `${day}${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}00`; });
        await page.route('http://strength.test/**', route => {
            const u = new URL(route.request().url()), q = u.searchParams; let data;
            if (u.pathname === '/api/strength/chart') {
                requests.push(u.search);
                if (q.get('mode') === 'day') {
                    if (q.get('cursor')) data = { success: true, mode: 'day', points: ['20261001', '20261002'].map(time => ({ time, value: 120, buy: 12, sell: 10 })), has_more: false, cursor: null, warnings: [] };
                    else data = { success: true, mode: 'day', points: dayRows.map((time, i) => ({ time, value: i === dayRows.length - 1 ? state.latest : 90 + (i % 5) * 4, buy: 1100 + i, sell: 1000 })), has_more: true, cursor: '20261030', warnings: [] };
                } else if (q.get('cursor')) {
                    const day = q.get('cursor');
                    data = { success: true, mode: 'minute', day, points: minutes(30, day).map((time, i) => ({ time, value: 95 + i % 4, price: 70000 + i, volume: 1000 * i })), has_more: day > '20261201', cursor: String(Number(day) - 1), warnings: [], pending: false };
                } else {
                    state.minuteCalls++;
                    const filled = state.minuteCalls === 1 ? 20 : 60;
                    data = { success: true, mode: 'minute', day: '2026-12-07', points: minutes(filled).map((time, i) => ({ time, value: i === filled - 1 ? state.latest : 100 + Math.sin(i / 5) * 3, price: 70000 + i, volume: 1000 * i })), has_more: false, cursor: null, warnings: [],
                        pending: filled < 60, progress: { done: filled, total: 391 } };
                }
            } else if (u.pathname === '/api/day-ma') {
                requests.push(u.pathname + u.search);
                data = { success: true, through: '20261204', rows: Array.from({ length: 70 }, (_, i) => { const d = new Date(Date.parse('2026-12-04T00:00:00Z') - i * 86400000); return [d.toISOString().slice(0, 10).replaceAll('-', ''), 70000, 70100]; }).filter(r => ![0, 6].includes(new Date(Date.parse(r[0].slice(0, 4) + '-' + r[0].slice(4, 6) + '-' + r[0].slice(6, 8) + 'T00:00:00Z')).getUTCDay())).reverse() };
            } else if (u.pathname === '/api/concentration-stock') {
                data = { success: true, stock: { code: '035420', name: 'NAVER', market: 'K' } };
            } else if (u.pathname === '/api/concentration-stocks') {
                data = { success: true, stocks: [{ code: '051910', name: 'LG화학', market: 'K' }] };
            } else if (u.pathname === '/api/concentration-chart') {
                const body = JSON.parse(route.request().postData() || '{}'), times = body.mode === 'minute' ? minutes(60, body.base_dt || '20261207') : dayRows;
                data = { success: true, market: 'K', has_more: false, cursor: null, points: times.map((time, i) => ({ time, stock_open: 70000 + i * 5, stock_high: 70100 + i * 5, stock_low: 69900 + i * 5, stock_price: 70050 + i * 5 })) };
            } else if (u.pathname === '/api/auth/session') data = { authenticated: true, user: { email: 'strength-test@example.test' } };
            else if (u.pathname.startsWith('/api/')) data = { success: true, series: [], points: [], has_more: false };
            if (data) return route.fulfill({ json: data });
            return route.fulfill({ contentType: 'text/html', body: html });
        });
        await page.goto('http://strength.test/');
        await page.addStyleTag({ content: fs.readFileSync('public/style.css', 'utf8') + '#loginOverlay{display:none!important}#tabContents,#tab_rank{display:block!important}' });
        for (const f of ['rank-chart-axis.js', 'day-ma.js', 'rank-supply-guide.js', 'concentration-chart.js', 'rank-turnover-chart.js', 'rank-strength-chart.js']) await page.addScriptTag({ path: 'public/' + f });
        await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
        const panel = page.locator('#rankStrengthChartPanel');
        assert.equal(await panel.count(), 1, '체결강도 카드가 메인 차트 줄에 생긴다');
        assert.equal(await panel.evaluate(el => el.parentElement.classList.contains('rank-chart-row')), true);
        assert.equal(await panel.locator('.strength-stock').inputValue(), '', '고르기 전에는 비어 있다');

        // 종목 선택(쏠림율 카드) → 일봉 체결강도
        await page.evaluate(() => window.selectRankChartStock({ code: '005930', name: '삼성전자' }));
        await page.waitForTimeout(800);
        assert.equal(await panel.locator('.strength-stock').inputValue(), '삼성전자');
        assert.equal(await panel.locator('.strength-stock').getAttribute('title'), '삼성전자 (005930)');
        assert.ok(requests.some(r => r.includes('code=005930') && r.includes('mode=day')), '일봉 요청이 나간다');
        assert.equal((await panel.locator('.strength-latest').textContent()).trim(), '98.50%');
        assert.equal(await panel.locator('.strength-latest').evaluate(el => el.style.color), 'rgb(37, 99, 235)', '100 아래는 파랑');
        assert.match(await panel.locator('.rank-adr-status').textContent(), /\d{4}-\d{2}-\d{2} ~ 2026-12-07/);
        assert.equal(await panel.locator('[data-more]').isDisabled(), false, '과거가 더 있으면 더 불러오기가 켜진다');

        // 자동 갱신 경로(트레이딩 갱신 주기와 같은 refreshCharts)가 이 카드도 다시 받아 최신 값이 바뀐다
        const before = requests.length;
        state.latest = 104.25;
        await page.evaluate(() => window.RankChartAxis.refreshCharts({ automatic: false }));
        await page.waitForTimeout(800);
        assert.ok(requests.length > before, '자동 갱신 때 체결강도를 다시 받는다');
        assert.equal((await panel.locator('.strength-latest').textContent()).trim(), '104.25%');
        assert.equal(await panel.locator('.strength-latest').evaluate(el => el.style.color), 'rgb(225, 29, 72)', '100 위는 빨강');

        // 호버: 값과 매수 · 매도 수량
        await panel.scrollIntoViewIfNeeded();
        const box = await panel.locator('.rank-adr-area canvas').boundingBox();
        await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
        await page.waitForTimeout(200);
        const hoverText = await panel.locator('.turnover-hover-info').textContent();
        assert.match(hoverText, /체결강도 \d+\.\d\d%/); assert.match(hoverText, /매수 [\d,]+ \/ 매도 [\d,]+주/);

        // 더 불러오기: 더 과거 쪽이 앞에 붙는다
        await panel.locator('[data-more]').click();
        await page.waitForTimeout(800);
        assert.ok(requests.some(r => r.includes('cursor=20261030')), '더 불러오기가 커서로 이어 받는다');
        assert.match(await panel.locator('.rank-adr-status').textContent(), /2026-10-01 ~/);

        // 분봉: 처음엔 채우는 중(20분) → 몇 초 뒤 자동으로 다시 받아 60분까지 늘어난다
        await panel.locator('[data-mode="minute"]').click();
        await page.waitForTimeout(600);
        assert.match(await panel.locator('.rank-adr-status').textContent(), /분봉 채우는 중 20\/391분/);
        await page.clock.fastForward(7000);
        await page.waitForTimeout(800);
        assert.ok(state.minuteCalls >= 2, '채우는 중이면 자동으로 다시 받는다');
        assert.doesNotMatch(await panel.locator('.rank-adr-status').textContent(), /채우는 중/);

        // 캔들 토글: 쏠림율 카드의 가격 캔들 한 벌로 가격 캔들을 그린다
        await panel.locator('.concentration-candle-toggle').click();
        await page.waitForTimeout(1000);
        assert.equal(await panel.locator('.concentration-candle-toggle').getAttribute('aria-expanded'), 'true');
        assert.ok(await page.evaluate(() => window.candleRects) >= 30, '가격 캔들이 그려진다');
        // 일봉 기준 이평(5 · 10 · 20 · 60일선, 1px): 분봉 캔들에만, 종목 일봉을 한 번 받아 그린다.
        await page.setViewportSize({ width: 1890, height: 1500 }); await page.waitForTimeout(800);
        const colors = await page.evaluate(() => [...new Set(window.maStrokes.filter(([, w]) => w === 1).map(([c]) => c))]);
        for (const color of ['#ff00ff', '#000080', '#ff6600', '#00a000']) assert.ok(colors.includes(color), '분봉 캔들에 일봉 이평선 ' + color + ': ' + colors.join(','));
        assert.deepEqual([...new Set(requests.filter(r => r.startsWith('/api/day-ma')).map(r => new URL('http://x' + r).searchParams.get('target')))], ['stock:005930']);
        await panel.locator('[data-mode="day"]').click(); await page.waitForTimeout(800);
        await page.setViewportSize({ width: 1900, height: 1500 }); await page.waitForTimeout(600);
        assert.ok(!(await page.evaluate(() => window.maStrokes)).some(([c]) => ['#ff00ff', '#000080', '#ff6600', '#00a000'].includes(c)), '일봉에서는 이평선을 그리지 않는다');
        await panel.locator('[data-mode="minute"]').click(); await page.waitForTimeout(800);
        // 과거 분봉 구간 보기(seek): 구간 끝 날짜로 바로 가서 구간 시작까지 저장일을 이어 받고, 구간 중 자동 갱신은 오늘 흐름을 섞지 않는다. 당일 버튼이 오늘로 돌려놓는다.
        requests.length = 0;
        await page.evaluate(async () => { window.RankChartAxis.showWindow('2026-12-01', '2026-12-03'); await window.RankChartAxis.restoreHistoryRange('strength', { first: '2026-12-01 08:00' }); });
        await page.waitForTimeout(600);
        const minuteRequests = requests.filter(r => r.includes('mode=minute'));
        assert.ok(minuteRequests.some(r => r.includes('cursor=20261203')), '구간 끝 날짜로 바로 간다: ' + minuteRequests.join(' '));
        assert.ok(minuteRequests.some(r => r.includes('cursor=20261201')), '구간 시작까지 이어 받는다: ' + minuteRequests.join(' '));
        assert.ok(!minuteRequests.some(r => !r.includes('cursor=')), '구간 보기에서는 오늘 분봉을 다시 받지 않는다: ' + minuteRequests.join(' '));
        assert.match(await panel.locator('.rank-adr-status').textContent(), /2026-12-01 ~ 2026-12-03/);
        requests.length = 0;
        await page.evaluate(() => window.refreshRankStrengthChart());
        await page.waitForTimeout(300);
        assert.equal(requests.filter(r => r.includes('mode=minute')).length, 0, '구간 보기 중 자동 갱신은 건너뛴다');
        await panel.locator('.chart-today-button').click();
        await page.waitForTimeout(800);
        assert.ok(requests.some(r => r.includes('mode=minute') && !r.includes('cursor=')), '당일 버튼은 오늘 분봉을 다시 받는다');
        assert.match(await panel.locator('.rank-adr-status').textContent(), /2026-12-07 ~ 2026-12-07/);
        if (process.env.STRENGTH_SHOT) await page.locator('.rank-chart-row').screenshot({ path: process.env.STRENGTH_SHOT });
        // 2026-12-08: 다시 열면 쏠림율 카드와 같은 종목으로 시작한다(실제 화면처럼 체결강도 스크립트가 쏠림율 카드 초기화보다 먼저 돈다).
        const reopen = async () => {
            await page.reload();
            for (const f of ['rank-chart-axis.js', 'day-ma.js', 'rank-supply-guide.js', 'concentration-chart.js', 'rank-turnover-chart.js', 'rank-strength-chart.js']) await page.addScriptTag({ path: 'public/' + f });
            await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
            await page.waitForTimeout(500);
        };
        requests.length = 0; await reopen();
        assert.equal(await panel.locator('.strength-stock').inputValue(), '삼성전자', '이 브라우저에 남은 선택으로 시작한다');
        assert.ok(requests.some(r => r.includes('code=005930')), '그 종목을 바로 조회한다');
        // 서버에 저장된 화면 설정이 선택을 나중에 되살려도(이 브라우저에는 없음) 따라간다
        await page.evaluate(() => localStorage.clear()); await reopen();
        assert.equal(await panel.locator('.strength-stock').inputValue(), '', '고른 종목이 없으면 비어 있다');
        await page.evaluate(() => window.applyConcentrationDisplaySettings({ selection: { code: '000660', name: 'SK하이닉스' } }));
        await page.waitForTimeout(500);
        assert.equal(await panel.locator('.strength-stock').inputValue(), 'SK하이닉스');
        // 2026-12-08: 쏠림율 카드 코드 없이도 같은 정책이 동작한다(입력 · 자동완성 · 종목수급 선택 · 순위 테이블 · 다시 열기).
        const alone = async () => {
            await page.reload();
            await page.addStyleTag({ content: fs.readFileSync('public/style.css', 'utf8') + '#loginOverlay{display:none!important}#tabContents,#tab_rank{display:block!important}' });
            for (const f of ['rank-chart-axis.js', 'day-ma.js', 'rank-supply-guide.js', 'rank-strength-chart.js']) await page.addScriptTag({ path: 'public/' + f });
            await page.waitForTimeout(500);
        };
        await page.evaluate(() => localStorage.clear()); await alone();
        const input = panel.locator('.strength-stock');
        await page.evaluate(() => { window.picked = []; document.addEventListener('rank-concentration-selection', e => window.picked.push([e.detail.source, e.detail.stock.code])); });
        requests.length = 0;
        await input.fill('035420'); await input.press('Enter'); await page.waitForTimeout(600);
        assert.equal(await input.inputValue(), 'NAVER', '코드를 입력하고 Enter를 누르면 바뀐다');
        assert.ok(requests.some(r => r.includes('code=035420')));
        await input.fill('LG'); await page.waitForTimeout(500);
        await panel.locator('[role="option"]').click(); await page.waitForTimeout(500);
        assert.equal(await input.inputValue(), 'LG화학', '자동완성 항목을 눌러 바꾼다');
        assert.deepEqual(await page.evaluate(() => window.picked), [['strength', '035420'], ['strength', '051910']], '여기서 고르면 다른 카드에 알린다');
        await page.evaluate(() => document.dispatchEvent(new CustomEvent('rank-stock-supply-selection', { detail: { code: '000660', stock: { code: '000660', name: 'SK하이닉스' } } })));
        await page.waitForTimeout(300);
        assert.equal(await input.inputValue(), 'SK하이닉스', '종목수급 선택을 직접 따라간다');
        await page.evaluate(() => { const body = document.getElementById('transactionBody'); body.innerHTML = '<tr data-chart-code="005930" data-chart-name="' + encodeURIComponent('삼성전자') + '" data-chart-market="K"><td>x</td></tr>'; body.querySelector('tr').click(); });
        await page.waitForTimeout(300);
        assert.equal(await input.inputValue(), '삼성전자', '순위 테이블 선택을 직접 따라간다');
        assert.equal(await page.evaluate(() => window.picked.length), 2, '따라갈 때는 다시 알리지 않는다');
        await alone();
        assert.equal(await input.inputValue(), '삼성전자', '쏠림율 카드 없이도 다시 열면 마지막 종목으로 시작한다');
        assert.deepEqual(errors, []);
        console.log('PASS 체결강도 카드: 선택 따라가기 · 일/분 · 자동 갱신 · 호버 · 더 불러오기 · 캔들');
    } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
