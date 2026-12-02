// 2026-12-02 오라클 측정(22:14)에서 본 세 가지를 고친 것을 확인한다.
// A) 오늘이 든 구간에서 더 불러오기 쪽마다 같은 지수선물 · ADR 캔들을 다시 받았다(측정 6 · 8 · 9).
// B) 여러 카드가 같은 ADR 캔들(오늘 포함 범위)을 동시에 따로 받았다(측정 6: 451KB를 셋이 각 2.3초).
// C) 과거 구간에서 시장 거래대금 · 시장 수급 · 쏠림율이 날짜 쪽을 하나씩 차례로 받아 처음 13.7초, 다시 10초였다.
// 실행: node --test dev/tests/minute-prime-browser.test.cjs
const { test } = require('node:test');
const fs = require('node:fs'), assert = require('node:assert/strict'), { chromium } = require('playwright');
const iso = t => new Date(t + 9 * 3600000).toISOString();
const weekdays = (from, to) => { const r = []; for (let t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z'); t += 86400000) { const d = new Date(t); if (![0, 6].includes(d.getUTCDay())) r.push(d.toISOString().slice(0, 10)); } return r; };
const DAYS = weekdays('2026-08-03', '2026-10-23'), TODAY = '2026-10-23';
const compact = d => d.replaceAll('-', ''), dashed = c => c.slice(0, 4) + '-' + c.slice(4, 6) + '-' + c.slice(6, 8);
const minutes = (day, n = 692, from = '08:00') => Array.from({ length: n }, (_, i) => Date.parse(`${day}T${from}:00+09:00`) + i * 60000);
const bar = (t, i = 0) => ({ t, date: iso(t).slice(0, 16).replace('T', ' '), open: 100 + i, high: 110 + i, low: 90 + i, close: 105 + i, market_turnover: 1e12 });
const before = day => DAYS.filter(d => d <= day).at(-1);

async function openPage(log, { delay = 0, cache = false } = {}) {
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    const page = await browser.newPage({ viewport: { width: 1900, height: 1100 } }), errors = [], flight = { now: {}, max: {} };
    page.on('pageerror', e => errors.push(e.message));
    await page.clock.install({ time: new Date(TODAY + 'T12:00:00+09:00') });
    await page.clock.resume?.();
    const html = fs.readFileSync('public/index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, '');
    await page.route('http://prime.test/**', async route => {
        const u = new URL(route.request().url()), p = u.pathname, q = Object.fromEntries(u.searchParams), minute = q.mode === 'minute';
        if (!p.startsWith('/api/')) return route.fulfill({ contentType: 'text/html', body: html });
        log.push(p + u.search);
        const dated = () => { const day = before(q.date || (q.cursor ? dashed(q.cursor) : TODAY)), prev = DAYS[DAYS.indexOf(day) - 1]; return { day, cursor: prev ? compact(prev) : null, has_more: !!prev }; };
        flight.now[p] = (flight.now[p] || 0) + 1; flight.max[p] = Math.max(flight.max[p] || 0, flight.now[p]);
        try {
            if (delay && minute) await new Promise(resolve => setTimeout(resolve, delay));
            let data;
            if (p === '/api/supply/watchlist') data = { success: true, stocks: [{ code: '005930', name: '삼성전자' }], archive: [{ code: '005930', name: '삼성전자' }], revision: 1 };
            else if (minute && p === '/api/ls-turnover/chart') { const d = dated(); data = { success: true, mode: 'minute', markets: { kospi: minutes(d.day, 30, '09:00').map(t => ({ t, market_turnover: 1e12 })), kosdaq: minutes(d.day, 30, '09:00').map(t => ({ t, market_turnover: 5e11 })) }, cursor: d.cursor, has_more: d.has_more, warnings: [] }; }
            else if (minute && p === '/api/ls-stock-futures/candles') { const day = q.date || TODAY; data = { success: true, mode: 'minute', date: day, points: minutes(day, 420, '08:45').map(bar), has_more: false }; }
            else if (minute && /\/api\/(ls-stock-futures|kis-supply|kiwoom-market-supply|ls-futures-test)\/chart/.test(p)) { const d = dated(); data = { success: true, mode: 'minute', date: d.day, multiplier: 10, points: minutes(d.day, 60, '09:00').map((t, i) => ({ t, individual: i, foreign: -i, institution: 1 })), cursor: d.cursor, has_more: d.has_more, available_dates: DAYS, warnings: [], status: { error: '' } }; }
            else if (minute && p === '/api/supply/candles') { const d = dated(); data = { success: true, points: minutes(d.day).map(bar), date: d.day, cursor: d.cursor, has_more: d.has_more }; }
            else if (minute && (p === '/api/adr/candles' || p === '/api/ls-futures-test/candles')) { const from = dashed(q.from || compact(TODAY)), to = dashed(q.to || compact(TODAY)); data = { success: true, points: DAYS.filter(d => d >= from && d <= to).flatMap(d => minutes(d, 30, '09:00').map(bar)), has_more: false }; }
            else if (minute) data = { success: true, market: 'K', points: [], series: [], markets: {}, has_more: false, warnings: [] };
            else if (p === '/api/chart-reference' || p === '/api/adr/candles' || p === '/api/supply/candles' || p === '/api/ls-stock-futures/candles') data = { success: true, points: DAYS.map(d => bar(Date.parse(d + 'T00:00:00+09:00'))), has_more: false };
            else if (p.endsWith('/chart') && p.includes('supply') || p === '/api/ls-stock-futures/chart') data = { success: true, points: DAYS.map(d => ({ t: Date.parse(d + 'T00:00:00+09:00'), foreign: 1, institution: -1, individual: 0, program: 0 })), candles: [], has_more: false, warnings: [] };
            else data = { success: true, series: [], points: [], markets: {}, has_more: false, warnings: [] };
            return await route.fulfill({ json: data }).catch(() => {});
        } finally { flight.now[p]--; }
    });
    await page.goto('http://prime.test/');
    await page.addStyleTag({ content: fs.readFileSync('public/style.css', 'utf8') + '#loginOverlay{display:none!important}#tabContents,#tab_rank{display:block!important}' });
    for (const f of [...(cache ? ['rank-chart-cache.js'] : []), 'rank-chart-axis.js', 'concentration-chart.js', 'rank-turnover-chart.js', 'rank-volatility-chart.js', 'rank-supply-chart.js', 'rank-market-supply-chart.js']) await page.addScriptTag({ path: 'public/' + f });
    await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
    await page.evaluate(() => window.selectRankChartStock({ code: '005930', name: '삼성전자' }));
    await page.waitForTimeout(1500);
    return { browser, page, errors, flight };
}
async function openCandles(page) {
    for (const id of ['rankBreadthChartPanel', 'rankTestMarketSupplyChartPanel', 'rankTestMarketSupplySecondaryChartPanel']) {
        const toggle = page.locator(`#${id} .concentration-candle-toggle[aria-expanded="false"]`).first();
        if (await toggle.count()) await toggle.click();
    }
    await page.waitForTimeout(800);
}

test('오늘 포함 구간: 더 불러오기 쪽마다 같은 캔들을 다시 받지 않고, 동시에 같은 캔들을 따로 받지 않는다', async () => {
    const log = [], { browser, page, errors } = await openPage(log, { delay: 250 });
    try {
        await openCandles(page);
        await page.evaluate(() => { const d = window.RankChartAxis.dailyDomain(), n = d.days.length - 1; window.RankChartAxis.selectViewport('futuresSupply', d.days.indexOf('2026-10-12') / n, 1); });
        await page.locator('#rankFuturesSupplyChartPanel [data-mode="minute"]').click();
        await page.waitForTimeout(6000);
        assert.equal(await page.evaluate(() => window.RankChartAxis.minuteWindow()), null, '오늘 포함 구간(live)');
        log.length = 0;
        await page.evaluate(() => window.RankChartAxis.requestHistory('minute'));
        await page.waitForTimeout(1500);
        const candles = log.filter(u => /\/api\/(adr|ls-futures-test)\/candles\?.*mode=minute/.test(u));
        const counts = {}; for (const u of candles) counts[u] = (counts[u] || 0) + 1;
        const repeated = Object.entries(counts).filter(([, n]) => n > 1);        assert.ok(candles.length, '구간이 넓어지면 캔들을 받는다');
        assert.deepEqual(repeated, [], `같은 범위 캔들을 거듭 받지 않는다: ${JSON.stringify(counts)}`);
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});

test('과거 구간: 시장 거래대금 날짜 쪽을 차례로 하나씩이 아니라 몇 개씩 함께 받는다', async () => {
    const log = [], { browser, page, errors, flight } = await openPage(log, { delay: 300, cache: true });
    try {
        await page.evaluate(() => { const d = window.RankChartAxis.dailyDomain(), n = d.days.length - 1; window.RankChartAxis.selectViewport('futuresSupply', d.days.indexOf('2026-08-24') / n, d.days.indexOf('2026-09-25') / n); });
        flight.max = {}; log.length = 0;
        const started = Date.now();
        await page.locator('#rankFuturesSupplyChartPanel [data-mode="minute"]').click();
        assert.deepEqual(await page.evaluate(() => window.RankChartAxis.minuteWindow()), { from: '2026-08-24', to: '2026-09-25' });
        let first = '';
        for (let i = 0; i < 120; i++) { await page.waitForTimeout(250); first = await page.evaluate(() => { const s = window.getRankCombinedTurnoverState?.(); return [...(s?.markets?.kospi || [])].map(p => new Date(p.t + 9 * 3600000).toISOString().slice(0, 10))[0] || ''; }); if (first && first <= '2026-08-24') break; }
        const took = Date.now() - started, turnover = log.filter(u => u.startsWith('/api/ls-turnover/chart') && u.includes('cursor=2026'));
        assert.ok(first && first <= '2026-08-24', `구간 첫날까지 채운다: ${first}`);
        assert.ok(flight.max['/api/ls-turnover/chart'] >= 3, `날짜 쪽을 함께 받는다(동시 최대 ${flight.max['/api/ls-turnover/chart']})`);
        const perDay = {}; for (const u of turnover) { const c = new URL('http://x' + u).searchParams.get('cursor'); perDay[c] = (perDay[c] || 0) + 1; }
        assert.deepEqual(Object.entries(perDay).filter(([, n]) => n > 1), [], `같은 날짜 쪽을 두 번 받지 않는다: ${JSON.stringify(perDay)}`);
        assert.ok(turnover.every(u => new URL('http://x' + u).searchParams.get('cursor') >= '20260820'), `구간 앞으로 멀리 미리 받지 않는다: ${turnover.join(' ')}`);
        console.log(`과거 구간 24거래일 거래대금 채우기 ${took}ms, 요청 ${turnover.length}건, 동시 최대 ${flight.max['/api/ls-turnover/chart']}`);
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});

test('미리 받기: 구간 안 다음 쪽만, 구간이 없거나 오늘 쪽이면 받지 않는다', async () => {
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage(), log = [];
        await page.route('https://prime-unit.test/**', async route => {
            const u = new URL(route.request().url());
            if (!u.pathname.startsWith('/api/')) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>t</title>' });
            const body = route.request().postData();
            log.push(u.pathname + u.search + (body ? ' ' + JSON.parse(body).cursor : ''));
            if (u.pathname === '/api/auth/session') return route.fulfill({ json: { authenticated: false } });
            await new Promise(r => setTimeout(r, 100));
            return route.fulfill({ json: { success: true, markets: { kospi: [{ t: 1, market_turnover: 1 }] }, points: [], cursor: null, has_more: false } });
        });
        await page.goto('https://prime-unit.test/');
        await page.clock.install({ time: new Date('2026-10-23T12:00:00+09:00') });
        await page.evaluate(() => {
            const open = d => ![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay());
            window.win = { from: '2026-09-14', to: '2026-09-25' };
            window.RankChartAxis = { minuteWindow: () => window.win, previousOpenDay: d => { let t = Date.parse(d + 'T00:00:00Z'); for (;;) { t -= 86400000; const x = new Date(t).toISOString().slice(0, 10); if (open(x)) return x; } } };
        });
        await page.addScriptTag({ path: 'public/rank-chart-cache.js' });
        const get = url => page.evaluate(async u => { const r = await window.RankChartCache.fetch(u); return (await r.json()).success; }, url);
        const settle = () => page.waitForTimeout(400);
        const urls = () => log.filter(x => x.startsWith('/api/ls-turnover')).map(x => new URL('http://x' + x).searchParams.get('cursor'));
        await get('/api/ls-turnover/chart?mode=minute&cursor=20260918'); await settle();
        assert.deepEqual(urls().sort(), ['20260915', '20260916', '20260917', '20260918'], '다음 3거래일을 미리 받는다');
        log.length = 0;
        assert.equal(await get('/api/ls-turnover/chart?mode=minute&cursor=20260917'), true); await settle();
        assert.deepEqual(urls(), ['20260914'], '받아 둔 쪽은 다시 받지 않고 다음 쪽만 더 받는다');
        log.length = 0;
        await get('/api/ls-turnover/chart?mode=minute&cursor=20260916'); await get('/api/ls-turnover/chart?mode=minute&cursor=20260915'); await settle();
        assert.deepEqual(urls(), [], '구간 첫날(09/14) 앞은 미리 받지 않는다');
        log.length = 0;
        await page.evaluate(() => window.RankChartCache.fetch('/api/ls-concentration-chart', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: '005930', mode: 'minute', interval: 1, cursor: null, base_dt: '20260925' }) }));
        await settle();
        assert.deepEqual(log.filter(x => x.startsWith('/api/ls-concentration')).map(x => x.split(' ')[1]).sort(), ['day:20260917', 'day:20260921', 'day:20260923', 'null'], '쏠림율은 2거래일씩 앞 쪽을 미리 받는다');
        log.length = 0;
        await page.evaluate(() => { window.win = null; });
        await get('/api/ls-turnover/chart?mode=minute&cursor=20260910'); await settle();
        assert.deepEqual(urls(), ['20260910'], '구간 보기가 아니면 미리 받지 않는다');
        log.length = 0;
        await page.evaluate(() => { window.win = { from: '2026-10-01', to: '2026-10-23' }; });
        await get('/api/ls-turnover/chart?mode=minute&cursor=20261023'); await settle();
        assert.deepEqual(urls(), ['20261023'], '오늘 쪽은 미리 받기의 시작이 되지 않는다');
    } finally { await browser.close(); }
});

test('오늘 포함 범위 캔들: 받는 중인 같은 요청은 함께 기다리고, 끝난 뒤에는 새로 받는다', async () => {
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage(), log = [];
        await page.route('https://shared-live.test/**', async route => {
            const u = new URL(route.request().url());
            if (!u.pathname.startsWith('/api/')) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>t</title>' });
            log.push(u.pathname + u.search);
            await new Promise(r => setTimeout(r, 200));
            return route.fulfill({ json: { success: true, points: [{ t: log.length }] } });
        });
        await page.goto('https://shared-live.test/');
        await page.clock.install({ time: new Date('2026-10-23T12:00:00+09:00') });
        await page.addScriptTag({ path: 'public/rank-chart-axis.js' });
        const url = '/api/adr/candles?market=kospi&mode=minute&from=20261022&to=20261023';
        const together = await page.evaluate(async u => Promise.all([0, 1, 2].map(async () => (await (await window.RankChartAxis.sharedFetch(u, {})).json()).points[0].t)), url);
        assert.equal(log.length, 1, `셋이 동시에 물어도 한 번만 받는다: ${log.length}`);
        assert.deepEqual(together, [1, 1, 1]);
        const later = await page.evaluate(async u => (await (await window.RankChartAxis.sharedFetch(u, {})).json()).points[0].t, url);
        assert.equal(log.length, 2, '끝난 오늘 포함 결과는 다시 쓰지 않는다');
        assert.equal(later, 2);
    } finally { await browser.close(); }
});
