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
            route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<body><span id="watchlistScreenStatus"></span><button id="watchlistCalendarBtn">달력</button><input type="date" id="watchlistDate"><button id="watchlistDateReset" hidden>오늘</button><button id="watchlistMultiChart">멀티 차트</button><span id="watchlistChartStatus"></span></body>' });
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
        assert.equal(await page.textContent('#watchlistCalendarBtn'), '달력');
        // 날짜 고르기
        await page.fill('#watchlistDate', '2026-12-21');
        await page.waitForFunction(() => document.getElementById('watchlistCalendarBtn').textContent.includes('12/21'));
        assert.deepEqual(puts.at(-1), { date: '2026-12-21' });
        assert.equal(await page.evaluate(() => window.__loads), 1, '표를 다시 읽는다');
        assert.equal(await page.evaluate(() => window.WatchlistDate.get()), '2026-12-21');
        assert.equal(await page.isVisible('#watchlistDateReset'), true);
        // 멀티 차트 쪽에서 날짜 · 숨김이 바뀐 경우
        view = { ...view, date: '2026-12-18', rev: view.rev + 1, custom: { hidden: ['000001'], order: [] } };
        await page.waitForFunction(() => window.WatchlistDate.get() === '2026-12-18', null, { timeout: 8000 });
        assert.deepEqual(await page.evaluate(() => window.hiddenApplied.at(-1)), ['000001'], '멀티 차트에서 숨긴 종목이 표에도 적용된다');
        assert.equal(await page.evaluate(() => window.__loads), 2);
        // 오늘로
        await page.click('#watchlistDateReset');
        await page.waitForFunction(() => window.WatchlistDate.get() === '' && document.getElementById('watchlistCalendarBtn').textContent === '달력');
        assert.deepEqual(puts.at(-1), { date: '' });
        // 멀티 차트 열기: 여는 토큰 요청을 보낸다(앱 실행은 marketthrough:// 이동)
        await page.evaluate(() => { window.__nav = []; });
        await page.click('#watchlistMultiChart');
        await page.waitForFunction(() => document.getElementById('watchlistMultiChart').disabled === false);
        assert.deepEqual(opened, ['window']);
        assert.deepEqual(errors.filter(message => !/marketthrough|Failed to load|ERR_/i.test(message)), []);
    } finally { await browser.close(); }
});
