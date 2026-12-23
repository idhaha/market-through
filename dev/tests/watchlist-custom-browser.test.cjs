'use strict';
// 전고 돌파 카드(2026-12-23): 순위 칸 메뉴로 ★ 표시 · 삭제(숨김) · 순서 이동, 숨김 복원, 헤더 컨트롤 순서.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { chromium } = require('playwright');
test('전고 돌파 카드: 표시 · 삭제 · 순서 · 복원, 기간 목록은 그룹 목록 왼쪽', async () => {
    const source = fs.readFileSync('public/app.js', 'utf8').replace(/\r\n/g, '\n');
    const slice = (a, b) => { const i = source.indexOf(a); assert.ok(i >= 0, a); return source.slice(i, source.indexOf(b, i + a.length)); };
    const html = fs.readFileSync('public/index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, '');
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        const page = await browser.newPage({ viewport: { width: 2100, height: 1000 } }), errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.route('http://t.test/**', r => r.fulfill({ contentType: 'text/html', body: html }));
        await page.goto('http://t.test/');
        await page.addStyleTag({ content: fs.readFileSync('public/style.css', 'utf8') + '#loginOverlay{display:none!important}#tabContents,#tab_rank{display:block!important}' });
        const items = ['000001', '000002', '000003'].map((code, i) => ({ stk_cd: code, stk_nm: '종목' + (i + 1), mkt_type: 'K', fluc_rt: '1.0', trde_amt: 100 }));
        await page.addScriptTag({ content: `window.rankChartRowAttributes=()=>'';const watchlistBody=document.getElementById('watchlistBody');window.__saves=0;const saveAppData=()=>{window.__saves++;};
            ${slice('function formatNumber(', '/**\n * 테이블 렌더링')}
            ${slice('let watchlistCustom =', '// --- State Variables ---')}
            ${slice('function renderWatchlistTable(', '/**\n * 관심종목 그룹 목록 로드')}
            ${slice('// 순위 칸을 누르면', 'if (watchlistHighDaysSelect) {')}
            lastWatchlistItems=${JSON.stringify(items)};renderWatchlistTable(lastWatchlistItems);window.applyWatchlistCustom=applyWatchlistCustom;window.getCustom=()=>watchlistCustom;` });
        const names = () => page.locator('#watchlistBody tr td:nth-child(4)').allTextContents();
        const menu = async (row, label) => { await page.locator('#watchlistBody tr').nth(row).locator('.watchlist-rank-cell').click(); await page.locator('.theme-popover').getByRole('button', { name: label }).click(); };
        assert.deepEqual(await names(), ['종목1', '종목2', '종목3']);
        await menu(0, '▼ 아래로');
        assert.deepEqual(await names(), ['종목2', '종목1', '종목3']);
        await menu(1, '★ 표시');
        assert.equal(await page.locator('#watchlistBody tr.watchlist-marked td:nth-child(4)').textContent(), '종목1');
        assert.match(await page.locator('#watchlistBody tr').nth(1).locator('td').first().textContent(), /★2/);
        await menu(0, '삭제(숨김)');
        assert.deepEqual(await names(), ['종목1', '종목3']);
        assert.equal(await page.locator('#watchlistRestoreHidden').textContent(), '숨김 1');
        assert.equal(await page.locator('#watchlistRestoreHidden').isVisible(), true);
        assert.equal(await page.evaluate(() => window.__saves), 3, '바뀔 때마다 설정 저장(표시 해제처럼 안 바뀐 동작 제외)');
        // 끌어서 순서 바꾸기: 종목3을 맨 위로, 다시 종목1 아래로
        await page.locator('#watchlistBody tr').nth(1).dragTo(page.locator('#watchlistBody tr').nth(0), { targetPosition: { x: 20, y: 2 } });
        assert.deepEqual(await names(), ['종목3', '종목1'], '위쪽 절반에 놓으면 그 행 위로');
        await page.locator('#watchlistBody tr').nth(0).dragTo(page.locator('#watchlistBody tr').nth(1), { targetPosition: { x: 20, y: 25 } });
        assert.deepEqual(await names(), ['종목1', '종목3'], '아래쪽 절반에 놓으면 그 행 아래로');
        assert.ok(await page.evaluate(() => window.__saves) >= 5, '끌어 놓으면 저장');
        // 갱신(서버가 같은 목록을 다시 보냄)해도 숨김 · 순서 · 표시가 유지된다
        await page.evaluate(items => renderWatchlistTable(items), items);
        assert.deepEqual(await names(), ['종목1', '종목3']);
        // 저장 → 복원
        const saved = await page.evaluate(() => JSON.parse(JSON.stringify(window.getCustom())));
        await page.evaluate(() => applyWatchlistCustom({ hidden: [], marked: [], order: [] }));
        assert.deepEqual(await names(), ['종목1', '종목2', '종목3']);
        await page.evaluate(v => applyWatchlistCustom(v), saved);
        assert.deepEqual(await names(), ['종목1', '종목3']);
        await page.locator('#watchlistRestoreHidden').click();
        assert.deepEqual(await names(), ['종목1', '종목3', '종목2'], '숨길 때 그 종목의 직접 정한 자리는 버려 복원하면 맨 뒤(나머지 순서는 유지)');
        assert.equal(await page.locator('#watchlistRestoreHidden').isVisible(), false);
        // 헤더: 기간 목록이 그룹 목록 왼쪽
        assert.ok(await page.evaluate(() => document.getElementById('watchlistHighDays').compareDocumentPosition(document.getElementById('watchlistGroupSelect')) & Node.DOCUMENT_POSITION_FOLLOWING));
        assert.equal(await page.locator('#watchlistRankPanel h2').textContent().then(t => t.replace(/\s*\(.*\)\s*$/, '').trim()), '전고 돌파');
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
