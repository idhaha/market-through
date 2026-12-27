'use strict';
// 메인창 '테마' 버튼(2026-12-24): 표에 없는 종목도 목록으로 보고 · 고치고 · 검색해서 새로 지정한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');

test('테마 창: 저장 종목 목록 · 테마 추가/대표 변경 · 다른 종목 검색해 지정 · 표 칸 갱신 알림', async () => {
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        const page = await browser.newPage({ viewport: { width: 1400, height: 900 } }), puts = [], errors = [];
        const server = new Map([['000001', { code: '000001', name: '가나다', theme: 'AI' }], ['000002', { code: '000002', name: '라마바', theme: '반도체, 2차전지' }]]);
        page.on('pageerror', e => errors.push(e.message));
        await page.route('http://market-page.test/**', route => {
            const request = route.request(), url = request.url();
            if (url.includes('/api/stock-themes/list')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, items: [...server.values()] }) });
            if (url.includes('/api/stock-themes')) {
                const body = JSON.parse(request.postData()); puts.push(body);
                const theme = body.theme.split(',').map(v => v.trim()).filter(Boolean).join(', ');
                return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, theme }) });
            }
            if (url.includes('/api/concentration-stocks')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, stocks: [{ code: '000001', name: '가나다' }, { code: '000003', name: '가나라' }] }) });
            route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<body><button id="themeManageBtn">테마</button></body>' });
        });
        await page.goto('http://market-page.test/');
        await page.evaluate(() => { window.__changed = []; document.addEventListener('stock-theme-changed', e => window.__changed.push(e.detail)); });
        await page.addScriptTag({ content: fs.readFileSync('public/theme-manager.js', 'utf8') });
        await page.click('#themeManageBtn');
        await page.waitForSelector('.theme-mgr-row');
        const rows = page.locator('.theme-mgr-row');
        assert.equal(await rows.count(), 2, '표에 없어도 저장된 종목이 모두 보인다');
        // 대표 바꾸기
        await rows.filter({ hasText: '라마바' }).locator('.theme-mgr-head').click();
        await page.locator('.theme-choose', { hasText: '2차전지' }).click();
        assert.deepEqual(puts.at(-1), { code: '000002', theme: '2차전지, 반도체' });
        // 테마 추가(대표로)
        await rows.filter({ hasText: '가나다' }).locator('.theme-mgr-head').click();
        await page.locator('.theme-input').fill('로봇'); await page.keyboard.press('Enter');
        assert.deepEqual(puts.at(-1), { code: '000001', theme: '로봇, AI' });
        // 검색으로 목록에 없는 종목에 새로 지정
        await page.locator('.theme-mgr-modal input[type=search]').fill('가나');
        await page.waitForSelector('.theme-mgr-section:has-text("다른 종목")');
        await page.locator('.theme-mgr-row', { hasText: '가나라' }).locator('.theme-mgr-head').click();
        await page.locator('.theme-input').fill('방산'); await page.keyboard.press('Enter');
        assert.deepEqual(puts.at(-1), { code: '000003', theme: '방산' });
        await page.waitForFunction(() => window.__changed.length === 3);
        const changed = await page.evaluate(() => window.__changed);
        assert.deepEqual(changed.map(c => c.code), ['000002', '000001', '000003'], '표 칸을 갱신하는 알림이 저장마다 나간다');
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
