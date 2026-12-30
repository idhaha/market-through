// 2026-12-30 오라클 측정(3번 시나리오): 사이트가 HTTP/1.1이라 브라우저가 한 주소에 6건만 동시에 보낸다. 과거 차트 카드가 날짜마다 요청을
// 수십 건 내면 6칸이 차서 3초마다 도는 전고 돌파 갱신(/api/breakout-view)이 줄 뒤로 밀려 최대 6.6초 늦게 그려졌다.
// fetch-lanes.js가 있으면 무거운 과거 조회는 동시에 4건만 · 낮은 우선순위로 나가 갱신 요청이 바로 나가야 한다.
// 이 시험은 HTTP/1.1 서버(node http)에 무거운 요청 14건(각 700ms)을 먼저 보낸 뒤 갱신 요청 지연을 잰다.
const { test } = require('node:test');
const http = require('node:http'), fs = require('node:fs'), assert = require('node:assert/strict'), { chromium } = require('playwright');

const lanesSource = fs.readFileSync('public/fetch-lanes.js', 'utf8');

function startServer(state) {
    return new Promise(resolve => {
        const server = http.createServer((req, res) => {
            const url = new URL(req.url, 'http://x');
            if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><html><body>ok</body></html>'); return; }
            if (url.pathname === '/api/ls-stock-futures/candles') {
                state.heavy++; state.peak = Math.max(state.peak, state.heavy);
                setTimeout(() => { state.heavy--; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":1}'); }, 700);
                return;
            }
            res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":1}');
        });
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

async function measure(withLanes) {
    const state = { heavy: 0, peak: 0 };
    const server = await startServer(state);
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage();
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        if (withLanes) await page.addScriptTag({ content: lanesSource });
        return await page.evaluate(async () => {
            const heavy = Array.from({ length: 14 }, (_, i) => fetch(`/api/ls-stock-futures/candles?code=A&mode=day&i=${i}`).then(r => r.status));
            await new Promise(r => setTimeout(r, 50));
            const t = performance.now();
            const fast = await fetch('/api/breakout-view', { cache: 'no-store' }).then(r => r.status);
            const fastMs = Math.round(performance.now() - t);
            const done = await Promise.all(heavy);
            return { fastMs, fast, heavyDone: done.filter(s => s === 200).length, lanes: !!window.fetch.__lanes };
        }).then(r => ({ ...r, peak: state.peak }));
    } finally { await browser.close(); server.close(); }
}

test('무거운 과거 조회가 14건 밀려 있어도 전고 돌파 갱신 요청이 바로 나간다', async () => {
    const without = await measure(false), withLanes = await measure(true);
    assert.equal(without.lanes, false);
    assert.equal(withLanes.lanes, true);
    // 대조: 길 나누기가 없으면 갱신 요청이 무거운 요청 두 바퀴 뒤(1초 넘게)에 나간다 — 이 시험이 증상을 잡는다는 근거.
    assert.ok(without.fastMs > 1000, `대조군이 느리지 않음: ${without.fastMs}ms`);
    assert.ok(withLanes.fastMs < 300, `갱신 요청이 줄 뒤로 밀림: ${withLanes.fastMs}ms`);
    console.log("측정값 대조군 "+without.fastMs+"ms / 길 나누기 "+withLanes.fastMs+"ms, 동시 무거운 요청 최대 "+without.peak+" → "+withLanes.peak);
    assert.equal(withLanes.heavyDone, 14, '무거운 요청 14건이 모두 끝나야 한다(굶기지 않음)');
    assert.ok(withLanes.peak <= 4, `무거운 요청 동시 수 ${withLanes.peak}`);
});

test('길 나누기: 대기 중 취소는 AbortError, 무거운 요청이 아닌 주소는 그대로 통과', async () => {
    const state = { heavy: 0, peak: 0 };
    const server = await startServer(state);
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage();
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        await page.addScriptTag({ content: lanesSource });
        const out = await page.evaluate(async () => {
            const slow = Array.from({ length: 4 }, (_, i) => fetch(`/api/ls-stock-futures/candles?i=${i}`));
            const ac = new AbortController();
            const queued = fetch('/api/ls-stock-futures/candles?queued=1', { signal: ac.signal }).then(() => 'done', e => e.name);
            const stats1 = window.fetch.__stats();
            ac.abort();
            const queuedResult = await queued;
            const plain = await fetch('/api/settings').then(r => r.status);
            await Promise.all(slow);
            const aborted = ac.signal.aborted;
            const pre = new AbortController(); pre.abort();
            const preResult = await fetch('/api/ls-stock-futures/candles?pre=1', { signal: pre.signal }).then(() => 'done', e => e.name);
            return { queuedResult, plain, stats1, aborted, preResult, after: window.fetch.__stats() };
        });
        assert.equal(out.queuedResult, 'AbortError');
        assert.equal(out.preResult, 'AbortError');
        assert.equal(out.plain, 200);
        assert.equal(out.stats1.running, 4);
        assert.deepEqual(out.after, { running: 0, waiting: 0 });
        assert.equal(state.peak, 4);
    } finally { await browser.close(); server.close(); }
});

test('index.html과 rank-independent.html이 길 나누기 파일을 다른 스크립트보다 먼저 불러온다', () => {
    for (const file of ['public/index.html', 'public/rank-independent.html']) {
        const html = fs.readFileSync(file, 'utf8');
        const lanes = html.indexOf('fetch-lanes.js'), status = html.indexOf('rank-connection-status.js');
        assert.ok(lanes > 0 && lanes < status, `${file}: fetch-lanes.js가 rank-connection-status.js보다 앞에 없다`);
        assert.ok(!/fetch-lanes\.js[^>]*defer/.test(html), `${file}: fetch-lanes.js는 defer 없이 먼저 실행돼야 한다`);
    }
});
