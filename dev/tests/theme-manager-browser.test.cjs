'use strict';
// 메인창 '테마' 버튼(2026-12-24): 표에 없는 종목도 목록으로 보고 · 고치고 · 검색해서 새로 지정한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');

test('테마 창: 저장 종목 목록 · 테마 추가/한 줄 입력 · 끌어서 이동 · 다른 종목 검색해 지정 · 표 칸 갱신 알림', async () => {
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
        await page.addScriptTag({ content: fs.readFileSync('public/theme-input.js', 'utf8') });
        await page.addScriptTag({ content: fs.readFileSync('public/theme-manager.js', 'utf8') });
        await page.click('#themeManageBtn');
        await page.waitForSelector('.theme-mgr-row');
        const rows = page.locator('.theme-mgr-row');
        assert.equal(await rows.count(), 2, '표에 없어도 저장된 종목이 모두 보인다');
        // 한 줄 입력: 현재 값이 그대로 들어 있고, 쉼표로 고치면 맨 앞이 대표
        await rows.filter({ hasText: '라마바' }).locator('.theme-mgr-head').click();
        const field = page.locator('.theme-input'), boldText = () => field.locator('b').allTextContents();
        assert.equal(await field.evaluate(node => node.value), '반도체, 2차전지');
        assert.deepEqual(await boldText(), ['반도체'], '맨 앞 테마만 굵게');
        // 맨 앞 테마를 지우면 두 번째 테마가 바로 굵어진다(글자 지우는 도중에도)
        await page.keyboard.press('Home'); for (let i = 0; i < 3; i++) await page.keyboard.press('Delete');
        assert.equal(await field.evaluate(node => node.value), ', 2차전지');
        assert.deepEqual(await boldText(), ['2차전지'], '대표가 바뀌면 굵기도 따라 바뀐다');
        // 입력 중 커서가 흔들리지 않는다: 맨 앞에 새 테마를 치면 새 테마가 굵어지고 이어서 입력된다
        await page.keyboard.press('Home'); await page.keyboard.type('AB');
        assert.equal(await field.evaluate(node => node.value), 'AB, 2차전지');
        assert.deepEqual(await boldText(), ['AB'], '앞에서 입력한 글자가 이어 붙고 굵게 보인다');
        await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace'); // 다음 단계가 새로 입력하도록 비운다
        await page.locator('.theme-input').fill('2차전지, 반도체, 로봇'); await page.keyboard.press('Enter');
        assert.deepEqual(puts.at(-1), { code: '000002', theme: '2차전지, 반도체, 로봇' });
        await page.locator('.theme-mgr-row', { hasText: '가나다' }).locator('.theme-mgr-head').click();
        await page.locator('.theme-input').fill('로봇, AI'); await page.keyboard.press('Enter');
        assert.deepEqual(puts.at(-1), { code: '000001', theme: '로봇, AI' });
        // 끌어서 옮기기: 가나다(로봇, AI)를 '2차전지' 묶음으로 → 2차전지가 대표, 옛 대표(로봇)와 AI는 지워지지 않고 뒤로 간다(카드의 테마 선택과 같다)
        await page.locator('.theme-mgr-row', { hasText: '가나다' }).dragTo(page.locator('.theme-mgr-groupbox[data-theme="2차전지"]'));
        await page.waitForFunction(() => window.__changed.length === 3);
        assert.deepEqual(puts.at(-1), { code: '000001', theme: '2차전지, 로봇, AI' });
        assert.equal(await page.locator('.theme-mgr-groupbox[data-theme="2차전지"] .theme-mgr-row').count(), 2, '묶음 안으로 옮겨졌다');
        // 빈 곳을 누르면 입력칸이 닫힌다: 안 고쳤으면 저장 없이, 고쳤으면 저장하고
        const before = puts.length;
        await page.locator('.theme-mgr-row', { hasText: '라마바' }).locator('.theme-mgr-head').click();
        assert.equal(await page.locator('.theme-input').count(), 1);
        await page.locator('.theme-mgr-section').first().click();
        assert.equal(await page.locator('.theme-input').count(), 0, '빈 곳을 누르면 입력칸이 없어진다');
        assert.equal(puts.length, before, '고치지 않았으면 저장하지 않는다');
        await page.locator('.theme-mgr-row', { hasText: '라마바' }).locator('.theme-mgr-head').click();
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.theme-input').count(), 0, 'Esc는 입력칸만 닫는다');
        assert.equal(await page.locator('.theme-mgr-modal').isVisible(), true, '창은 그대로 열려 있다');
        // 검색으로 목록에 없는 종목에 새로 지정
        await page.locator('.theme-mgr-modal input[type=search]').fill('가나');
        await page.waitForSelector('.theme-mgr-section:has-text("다른 종목")');
        await page.locator('.theme-mgr-row', { hasText: '가나라' }).locator('.theme-mgr-head').click();
        await page.locator('.theme-input').fill('방산, 로봇'); await page.keyboard.press('Enter');
        assert.deepEqual(puts.at(-1), { code: '000003', theme: '방산, 로봇' });
        await page.waitForFunction(() => window.__changed.length === 4);
        const changed = await page.evaluate(() => window.__changed);
        assert.deepEqual(changed.map(c => c.code), ['000002', '000001', '000001', '000003'], '표 칸을 갱신하는 알림이 저장마다 나간다');
        // 고친 글자가 있는 채로 빈 곳을 누르면 저장하고 닫는다
        await page.locator('.theme-mgr-modal input[type=search]').fill('');
        await page.locator('.theme-mgr-row', { hasText: '라마바' }).locator('.theme-mgr-head').click();
        await page.locator('.theme-input').fill('수소, 2차전지'); await page.locator('.theme-mgr-section').first().click();
        await page.waitForFunction(() => window.__changed.length === 5);
        assert.deepEqual(puts.at(-1), { code: '000002', theme: '수소, 2차전지' });
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
