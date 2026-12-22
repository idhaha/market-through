'use strict';
// 순위 표의 테마 칸(2026-12-22): 입력 · 여러 테마 중 대표 고르기 · 정렬 중 바로 다시 정렬 · 독립창은 메인에 알림.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');

const head = ['순위', '시장', '테마', '종목명', '등락률'];
const stocks = [['1', 'K', '', '가나다', '+1.00%', '000001'], ['2', 'K', '반도체, 2차전지', '라마바', '+3.00%', '000002'], ['3', 'K', 'AI', '사아자', '+2.00%', '000003']];
const cellHtml = ([, , theme, , , code]) => { const main = theme.split(',')[0].trim(); return `<td class="theme-cell${main ? '' : ' theme-empty'}" data-theme-code="${code}" data-sort-value="${main}" data-theme-full="${theme}">${main || '＋'}</td>`; };
async function open(browser, { independent = false } = {}) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } }), puts = [], errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('http://market-page.test/**', route => {
        const request = route.request();
        if (request.url().includes('/api/stock-themes')) { puts.push(JSON.parse(request.postData())); return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, theme: JSON.parse(request.postData()).theme.split(',').map(v => v.trim()).filter(Boolean).join(', ') }) }); }
        if (request.url().includes('/api/table-sort')) return route.fulfill({ contentType: 'application/json', body: '{"success":true,"data":{}}' });
        route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<body class="${independent ? 'rank-independent' : ''}"><table id="transactionTable"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody></tbody></table></body>` });
    });
    await page.goto('http://market-page.test/');
    await page.evaluate(({ stocks, cells }) => {
        document.querySelector('tbody').innerHTML = stocks.map((row, i) => `<tr data-row="${i}"><td>${row[0]}</td><td>${row[1]}</td>${cells[i]}<td>${row[3]}</td><td>${row[4]}</td></tr>`).join('');
        window.__rowClicks = 0; document.querySelectorAll('tbody tr').forEach(tr => tr.addEventListener('click', () => { window.__rowClicks++; }));
    }, { stocks, cells: stocks.map(cellHtml) });
    await page.addScriptTag({ content: fs.readFileSync('public/rank-table-sort.js', 'utf8') });
    await page.addScriptTag({ content: fs.readFileSync('public/stock-theme.js', 'utf8') });
    return { page, puts, errors, names: () => page.locator('tbody tr td:nth-child(4)').allTextContents(), themes: () => page.locator('tbody tr td:nth-child(3)').allTextContents() };
}

test('빈 칸 입력 · 여러 테마 중 대표 선택 · 테마로 정렬 중이면 바로 다시 정렬 · 행 클릭으로 새지 않음', async () => {
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        const t = await open(browser);
        // 대표(맨 앞)만 보인다
        assert.deepEqual(await t.themes(), ['＋', '반도체', 'AI']);
        // 테마로 정렬(내림차순, 한글 < 영문 정렬 규칙): 대표 기준 → AI, 반도체, (빈 칸은 맨 뒤)
        await t.page.locator('thead').getByRole('button', { name: '테마', exact: true }).click();
        const order1 = await t.names();
        assert.equal(order1.at(-1), '가나다', '비어 있는 테마는 맨 뒤');
        assert.deepEqual(order1.slice(0, 2), ['사아자', '라마바'], `여러 테마 종목도 대표(반도체, 2차전지 중 반도체) 하나로 정렬 (${order1})`);
        // 빈 칸에 입력하면 저장되고, 정렬 중이므로 바로 제자리로 옮겨 간다
        await t.page.locator('td.theme-cell[data-theme-code="000001"]').click();
        assert.equal(await t.page.evaluate(() => window.__rowClicks), 0, '테마 칸을 눌러도 행(차트 선택)은 눌리지 않는다');
        await t.page.locator('.theme-popover .theme-input').fill('조선');
        await t.page.keyboard.press('Enter');
        await t.page.waitForFunction(() => document.querySelectorAll('tbody td:nth-child(3)')[1].textContent === '조선' && !document.querySelector('.theme-popover'));
        assert.deepEqual(t.puts, [{ code: '000001', theme: '조선' }]);
        assert.deepEqual(await t.themes(), ['AI', '조선', '반도체'], '내림차순: AI > 조선 > 반도체');
        // 여러 테마 중 하나를 대표로 고른다
        await t.page.locator('td.theme-cell[data-theme-code="000002"]').click();
        const options = await t.page.locator('.theme-popover .theme-choose').allTextContents();
        assert.deepEqual(options, ['★ 반도체', '2차전지']);
        await t.page.locator('.theme-popover .theme-choose', { hasText: '2차전지' }).click();
        assert.deepEqual(t.puts.at(-1), { code: '000002', theme: '2차전지, 반도체' });
        assert.deepEqual(await t.themes(), ['AI', '조선', '2차전지'], '고른 테마가 대표가 되어 정렬 위치도 바뀐다');
        // 지우기와 닫기
        await t.page.locator('td.theme-cell[data-theme-code="000003"]').click();
        await t.page.locator('.theme-popover .theme-remove').click();
        assert.deepEqual(t.puts.at(-1), { code: '000003', theme: '' });
        assert.ok((await t.themes()).includes('＋'));
        await t.page.locator('td.theme-cell[data-theme-code="000002"]').click(); await t.page.keyboard.press('Escape');
        assert.equal(await t.page.locator('.theme-popover').count(), 0);
        // 방금 고친 값이 서버가 미리 받아 둔 옛 응답보다 우선한다
        assert.equal(await t.page.evaluate(() => window.StockTheme.themeFor('000002', '옛값, 반도체')), '2차전지, 반도체');
        assert.equal(await t.page.evaluate(() => window.StockTheme.themeFor('000009', '서버값')), '서버값');
        // 수급 종목 추가 창이 바꾼 값도 같은 칸에 나타난다
        await t.page.evaluate(() => document.dispatchEvent(new CustomEvent('stock-theme-changed', { detail: { code: '000003', theme: '방산, AI' } })));
        assert.ok((await t.themes()).includes('방산'));
        assert.deepEqual(t.errors, []);
    } finally { await browser.close(); }
});

test('독립창: 서버를 직접 부르지 않고 메인 화면에 저장을 알린다', async () => {
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        const t = await open(browser, { independent: true });
        await t.page.evaluate(() => { window.__saves = []; document.addEventListener('stock-theme-save', e => window.__saves.push(e.detail)); });
        await t.page.locator('td.theme-cell[data-theme-code="000001"]').click();
        await t.page.locator('.theme-popover .theme-input').fill('조선');
        await t.page.keyboard.press('Enter');
        assert.deepEqual(await t.page.evaluate(() => window.__saves), [{ code: '000001', theme: '조선' }]);
        assert.deepEqual(t.puts, [], '독립창은 PUT하지 않는다');
        assert.equal((await t.themes())[0], '조선', '화면에는 바로 보인다');
        // 메인 화면이 받아 저장한다
        const main = await open(browser);
        await main.page.evaluate(() => window.StockTheme.saveFromPeer('000001', '조선, 방산'));
        await main.page.waitForFunction(() => document.querySelector('td.theme-cell').textContent === '조선');
        assert.deepEqual(main.puts, [{ code: '000001', theme: '조선, 방산' }]);
    } finally { await browser.close(); }
});
