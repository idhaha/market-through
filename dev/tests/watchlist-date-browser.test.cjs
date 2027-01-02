'use strict';
// 전고 돌파 카드의 달력 · 멀티 차트 버튼(2026-12-27): 날짜를 고르면 서버 상태를 바꾸고 표를 다시 읽으며, 멀티 차트 쪽 변경(날짜 · 숨김)을 3초 안에 따라온다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');

test('달력 선택 → PUT + 표 다시 읽기, 서버 쪽 변경 → 날짜 · 숨김 따라오기, 오늘 단추로 복귀, 멀티 차트 창 열기 요청', async () => {
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120' });
        const puts = [], loads = [], opened = [], errors = [];
        let view = { success: true, date: '', rev: 1, grp: '074', days: 10, etf: false, custom: { hidden: [], order: [] } };
        page.on('pageerror', e => errors.push(e.message));
        await page.route('http://wl.test/**', route => {
            const request = route.request(), url = new URL(request.url());
            if (url.pathname === '/api/breakout-view') {
                if (request.method() === 'PUT') { const body = JSON.parse(request.postData()); puts.push(body); if (body.date !== view.date) view = { ...view, date: body.date, rev: view.rev + 1 }; }
                return route.fulfill({ contentType: 'application/json', body: JSON.stringify(view) });
            }
            if (url.pathname === '/api/multi-tracking/window') { opened.push('window'); return route.fulfill({ contentType: 'application/json', body: '{"token":"' + 'a'.repeat(64) + '"}' }); }
            if (url.pathname === '/api/multi-tracking/window-status') return route.fulfill({ contentType: 'application/json', body: '{"connected":true}' });
            route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<body><span id="watchlistScreenStatus"></span><button id="watchlistCalendarBtn">📅</button><input type="date" id="watchlistDate"><button id="watchlistMultiChart">멀티 차트</button><span id="watchlistChartStatus"></span></body>' });
        });
        await page.goto('http://wl.test/');
        await page.evaluate(() => {
            window.hiddenApplied = [];
            window.watchlistCustom = { hidden: [], marked: [], order: [] };
            window.loadWatchlistRank = () => { window.__loads = (window.__loads || 0) + 1; };
            window.applyWatchlistCustom = (value) => { window.hiddenApplied.push(value.hidden); };
        });
        // 이 페이지는 전역 let이 아닌 window 값을 쓰므로 스크립트가 보는 이름을 맞춘다
        await page.addScriptTag({ content: 'var watchlistCustom = window.watchlistCustom; var applyWatchlistCustom = window.applyWatchlistCustom;' });
        await page.addScriptTag({ content: fs.readFileSync('public/watchlist-date.js', 'utf8') });
        assert.equal(await page.textContent('#watchlistCalendarBtn'), '📅');
        // 날짜 고르기
        await page.fill('#watchlistDate', '2026-12-21');
        await page.waitForFunction(() => document.getElementById('watchlistCalendarBtn').textContent.includes('12/21'));
        assert.deepEqual(puts.at(-1), { date: '2026-12-21' });
        assert.equal(await page.evaluate(() => window.__loads), 1, '표를 다시 읽는다');
        assert.equal(await page.evaluate(() => window.WatchlistDate.get()), '2026-12-21');
        assert.deepEqual(await page.$eval('#watchlistCalendarBtn', el => [el.textContent, el.querySelector('span').style.fontSize]), ['📅12/21', '10px'], '그림은 남고 날짜는 작게');
        // 멀티 차트 쪽에서 날짜 · 숨김이 바뀐 경우
        view = { ...view, date: '2026-12-18', rev: view.rev + 1, custom: { hidden: ['000001'], order: [] } };
        await page.waitForFunction(() => window.WatchlistDate.get() === '2026-12-18', null, { timeout: 8000 });
        assert.deepEqual(await page.evaluate(() => window.hiddenApplied.at(-1)), ['000001'], '멀티 차트에서 숨긴 종목이 표에도 적용된다');
        assert.equal(await page.evaluate(() => window.__loads), 2);
        // 오늘로: 바깥 버튼 없이 달력의 '오늘'(오늘 날짜를 고름)로 돌아간다
        assert.equal(await page.$('#watchlistDateReset'), null);
        await page.fill('#watchlistDate', new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10));
        await page.waitForFunction(() => window.WatchlistDate.get() === '' && document.getElementById('watchlistCalendarBtn').textContent === '📅');
        assert.deepEqual(puts.at(-1), { date: '' });
        assert.equal(await page.$('#watchlistCalendarBtn span'), null);
        // 멀티 차트 열기: 여는 토큰 요청을 보낸다(앱 실행은 marketthrough:// 이동)
        await page.evaluate(() => { window.__nav = []; });
        await page.click('#watchlistMultiChart');
        await page.waitForFunction(() => document.getElementById('watchlistMultiChart').disabled === false);
        assert.deepEqual(opened, ['window']);
        assert.deepEqual(errors.filter(message => !/marketthrough|Failed to load|ERR_/i.test(message)), []);
    } finally { await browser.close(); }
});

test('분봉 목록(2026-12-29): 서버 값을 따라오고, 바꾸면 PUT하며, 표는 거래대금 돌파가 켜져 있을 때만 다시 읽는다', async () => {
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120' });
        const puts = [], errors = [];
        let view = { success: true, date: '', rev: 1, grp: '074', days: 10, etf: false, amount: false, candle: '5', custom: { hidden: [], order: [] } };
        page.on('pageerror', e => errors.push(e.message));
        await page.route('http://wl.test/**', route => {
            const request = route.request(), url = new URL(request.url());
            if (url.pathname === '/api/breakout-view') {
                if (request.method() === 'PUT') { const body = JSON.parse(request.postData()); puts.push(body); if (body.candle && body.candle !== view.candle) view = { ...view, candle: body.candle, rev: view.rev + 1 }; }
                return route.fulfill({ contentType: 'application/json', body: JSON.stringify(view) });
            }
            route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<body><span id="watchlistScreenStatus"></span><button id="watchlistCalendarBtn">📅</button><input type="date" id="watchlistDate">'
                + '<select id="watchlistCandle"><option value="1">1분</option><option value="2">2분</option><option value="3" selected>3분</option><option value="5">5분</option><option value="10">10분</option></select>'
                + '<input type="checkbox" id="watchlistAmountBreak"></body>' });
        });
        await page.goto('http://wl.test/');
        await page.evaluate(() => { window.__loads = 0; window.loadWatchlistRank = () => { window.__loads++; }; });
        await page.addScriptTag({ content: fs.readFileSync('public/watchlist-date.js', 'utf8') });
        // 처음 읽을 때 서버 값(5분)으로 맞춘다. 멀티 차트가 저장해 둔 값이다.
        await page.waitForFunction(() => document.getElementById('watchlistCandle').value === '5');
        assert.equal(await page.evaluate(() => window.WatchlistDate.candle()), '5');
        assert.equal(await page.evaluate(() => window.__loads), 0, '처음 읽을 때는 표를 다시 읽지 않는다');
        // 이 카드에서 바꾸기: 거래대금 돌파가 꺼져 있으면 표 결과가 같아 다시 읽지 않는다
        await page.selectOption('#watchlistCandle', '2');
        await page.waitForFunction(() => window.WatchlistDate.candle() === '2');
        assert.deepEqual(puts.at(-1), { candle: '2' });
        assert.equal(await page.evaluate(() => window.__loads), 0, '거래대금 돌파가 꺼져 있으면 표를 다시 읽지 않는다');
        // 켜 두면 분봉 크기가 판정에 쓰이므로 다시 읽는다
        await page.check('#watchlistAmountBreak');
        await page.selectOption('#watchlistCandle', '10');
        await page.waitForFunction(() => window.__loads === 1);
        assert.deepEqual(puts.at(-1), { candle: '10' });
        // 멀티 차트 쪽에서 바꾼 분봉이 3초 안에 따라온다(켜 둔 때는 표도 다시 읽는다)
        view = { ...view, candle: '1', rev: view.rev + 1 };
        await page.waitForFunction(() => document.getElementById('watchlistCandle').value === '1', null, { timeout: 8000 });
        assert.equal(await page.evaluate(() => window.__loads), 2);
        await page.uncheck('#watchlistAmountBreak');
        view = { ...view, candle: '3', rev: view.rev + 1 };
        await page.waitForFunction(() => document.getElementById('watchlistCandle').value === '3', null, { timeout: 8000 });
        assert.equal(await page.evaluate(() => window.__loads), 2, '거래대금 돌파가 꺼져 있을 때 분봉만 바뀐 것은 표를 다시 읽지 않는다');
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
