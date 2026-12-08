'use strict';
// '순위에 ETF 포함' 체크박스(2026-12-08 사용자 지적): '데이터 수집 i' 왼쪽, 순위표만 다시 조회(차트 카드는 그대로),
// 조회 중에는 표를 흐리게, 늦게 온 옛 응답은 버린다. 실제 index.html · app.js, 응답만 모의.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { chromium } = require('playwright');
const root = path.join(__dirname, '..', '..', 'public');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
    const browser = await chromium.launch({ headless: true, channel: 'msedge' }), page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const errors = [], seen = [];
    let delayOn = 0, settings = {};
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => { const stub = () => new Proxy(function () {}, { get: (t, k) => k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : stub(), apply: () => stub(), construct: () => stub() }); window.FullCalendar = stub(); });
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'etf.test') return route.abort();
        if (!url.pathname.startsWith('/api/')) {
            const file = path.join(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
            if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
            const type = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream';
            return route.fulfill({ contentType: type + '; charset=utf-8', body: fs.readFileSync(file) });
        }
        seen.push(url.pathname);
        const etf = url.searchParams.get('etf') === '1';
        const item = { stk_cd: etf ? '069500' : '005930', stk_nm: etf ? 'KODEX 200' : '삼성전자', mkt_type: 'K', etf, trde_amt: '10', rank: 1 };
        let json = { success: true, points: [], items: [] };
        if (url.pathname === '/api/auth/session') json = { authenticated: true, user: { email: 'a@example.test' } };
        else if (url.pathname === '/api/settings') { if (route.request().method() === 'POST') settings = route.request().postDataJSON(); json = { ...settings, success: true }; }
        else if (['/api/transaction_rank', '/api/watchlist_rank'].includes(url.pathname)) json = { success: true, items: [item] };
        else if (url.pathname === '/api/stock') json = { success: true, data: { kiwoom: [item], efriend: [] } };
        if (etf && delayOn) await sleep(delayOn);
        await route.fulfill({ json }).catch(() => {});
    });
    const bodies = ['transactionBody', 'tableBody', 'watchlistBody'];
    const read = () => page.evaluate(ids => ids.map(id => { const b = document.getElementById(id); return [b.textContent.includes('KODEX 200'), b.style.opacity]; }), bodies);
    try {
        await page.goto('http://etf.test/');
        await page.waitForTimeout(3000);
        const place = await page.evaluate(() => {
            const label = document.getElementById('rankIncludeEtf').closest('label'), info = document.querySelector('#tab_rank .data-collection-info');
            const a = label.getBoundingClientRect(), b = info.getBoundingClientRect();
            return { next: label.nextElementSibling === info, left: a.right <= b.left + 1, sameRow: Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 8 };
        });
        assert.deepEqual(place, { next: true, left: true, sameRow: true }, "'데이터 수집 i' 바로 왼쪽");

        // 켜기: 응답이 늦는 동안 표 세 개가 흐려지고, 차트 조회는 늘지 않는다.
        delayOn = 2500; seen.length = 0;
        await page.locator('#rankIncludeEtf').check();
        await page.waitForTimeout(600);
        assert.deepEqual(await read(), bodies.map(() => [false, '0.35']), '조회 중 표시');
        await page.waitForTimeout(3500);
        assert.deepEqual(await read(), bodies.map(() => [true, '']), '순위표 세 개에 ETF가 나온다');
        const charts = seen.filter(p => /chart|candles|turnover|breadth|supply|storage/i.test(p));
        assert.deepEqual(charts, [], '차트 카드는 다시 조회하지 않는다');

        // 끄고, 켠 뒤 곧바로 끄기: 늦게 온 '켬' 응답이 화면을 덮지 않는다.
        delayOn = 0; await page.locator('#rankIncludeEtf').uncheck(); await page.waitForTimeout(1500);
        delayOn = 2500;
        await page.locator('#rankIncludeEtf').check(); await page.waitForTimeout(300);
        await page.locator('#rankIncludeEtf').uncheck(); await page.waitForTimeout(4000);
        assert.deepEqual(await read(), bodies.map(() => [false, '']), '마지막 상태(끔)를 유지');
        assert.deepEqual(errors, []);
        console.log('etf toggle browser: ok');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
