'use strict';
// 새로 잡힌 종목 깜박임(2026-12-29): 전고 돌파 표에 새로 들어온 종목 행의 테마 칸 말고 모든 칸이 테마 색으로 깜박이고, 행을 누르면 멈춘다.
// 처음 받은 목록 · 과거 날짜 · 조건이 바뀐 첫 목록은 깜박이지 않는다. 실제 app.js 표 그리기 · new-alert.js · style.css를 Chrome에서 확인한다.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { chromium } = require('playwright');
test('전고 돌파 표: 새로 들어온 종목만 깜박이고 눌러서 멈춘다', async () => {
    const source = fs.readFileSync('public/app.js', 'utf8').replace(/\r\n/g, '\n');
    const slice = (a, b) => { const i = source.indexOf(a); assert.ok(i >= 0, a); return source.slice(i, source.indexOf(b, i + a.length)); };
    const html = fs.readFileSync('public/index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, '');
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: { width: 2100, height: 1000 } }), errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.route('http://t.test/**', r => r.fulfill({ contentType: 'text/html', body: html }));
        await page.goto('http://t.test/');
        await page.addStyleTag({ content: fs.readFileSync('public/style.css', 'utf8') + '#loginOverlay{display:none!important}#tabContents,#tab_rank{display:block!important}' });
        const item = (code, i) => ({ stk_cd: code, stk_nm: '종목' + i, mkt_type: 'K', fluc_rt: '1.0', trde_amt: 100, theme: '반도체' });
        await page.addScriptTag({ content: `window.rankChartRowAttributes=()=>'';const watchlistBody=document.getElementById('watchlistBody');const saveAppData=()=>{};
            ${slice('function formatNumber(', '/**\n * 테이블 렌더링')}
            ${slice('let watchlistCustom =', '// --- State Variables ---')}
            ${slice('window.watchlistAlerts =', 'function renderWatchlistTable(')}
            ${slice('function renderWatchlistTable(', '/**\n * 관심종목 그룹 목록 로드')}
            ${slice('// 순위 칸을 누르면', 'if (watchlistHighDaysSelect) {')}
window.feed = (codes, alerts) => { const items = codes.map((code, i) => (${item.toString()})(code, i + 1)); window.watchlistAlerts.set(alerts); renderWatchlistTable(items); };` });
        const acks = [];
        await page.route('http://t.test/api/watchlist_alert_ack', route => { acks.push(JSON.parse(route.request().postData())); route.fulfill({ contentType: 'application/json', body: '{"success":true}' }); });
        const blinking = () => page.locator('#watchlistBody tr.alert-new').evaluateAll(rows => rows.map(r => r.dataset.watchCode));
        await page.evaluate(() => window.feed(['000001', '000002'], []));
        assert.deepEqual(await blinking(), [], '서버가 알려 주지 않은 종목은 깜박이지 않는다');
        await page.evaluate(() => window.feed(['000001', '000002', '000003'], ['000003']));
        assert.deepEqual(await blinking(), ['000003'], '서버가 새로 잡았다고 알린 종목만 깜박인다');
        const row = page.locator('#watchlistBody tr[data-watch-code="000003"]');
        await row.evaluate(r => r.style.setProperty('--tc', 'rgb(220, 38, 38)'));
        assert.equal(await row.locator('td:nth-child(4)').evaluate(el => getComputedStyle(el).animationName), 'alertBlink', '이름 칸이 깜박인다');
        assert.equal(await row.locator('td.theme-cell').evaluate(el => getComputedStyle(el).animationName), 'none', '테마 칸은 깜박이지 않고 제 색을 지킨다');
        const alphas = [];
        for (let i = 0; i < 20; i++) {
            const value = await row.locator('td:nth-child(4)').evaluate(el => getComputedStyle(el).backgroundColor), m = value.match(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/);
            if (m && m[4] !== '0') assert.deepEqual(m.slice(1, 4), ['220', '38', '38'], '깜박이는 색은 테마 색: ' + value);
            alphas.push(m && m[4] != null ? Number(m[4]) : 1); await page.waitForTimeout(100);
        }
        assert.ok(Math.max(...alphas) > .6 && Math.min(...alphas) < .4, '배경이 테마 색과 투명 사이를 오간다: ' + alphas.join(' '));
        await page.evaluate(() => window.feed(['000001', '000002', '000003'], ['000003']));
        assert.deepEqual(await blinking(), ['000003'], '다시 그려도 계속 깜박인다');
        await row.locator('td:nth-child(4)').click();
        assert.deepEqual(await blinking(), [], '행을 누르면 멈춘다');
        await page.waitForFunction(() => true); await page.waitForTimeout(100);
        assert.deepEqual(acks, [{ code: '000003' }], '눌렀다고 서버에 알려 멀티 차트도 멈추게 한다');
        await page.evaluate(() => window.feed(['000001', '000002', '000003'], ['000003']));
        assert.deepEqual(await blinking(), [], '확인한 종목은 서버 값이 늦게 바뀌어도 이 화면에서는 다시 깜박이지 않는다');
        await page.evaluate(() => window.feed(['000001', '000002', '000003'], []));
        assert.deepEqual(await blinking(), [], '서버가 끄면 꺼진다');
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
