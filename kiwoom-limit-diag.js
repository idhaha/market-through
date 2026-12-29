'use strict';
// 키움 호출 한도(429) 진단(2026-12-30). 장 마감 뒤에도 ka10080(분봉)이 429로 거절되고(12/29 21:25~21:48 측정) 장중에는 ka90008 · kt00018이
// 거절되는데, 로그에는 TR과 횟수만 남아 "누가 · 어떤 종목으로 · 몇 건이 몰렸을 때" 거절되는지 알 수 없었다. 호출 동작은 바꾸지 않고 기록만 한다.
//  - 조회(ka…) 호출마다 호출한 곳(파일:줄) · 화면 요청 주소 · 종목 · 연속조회 여부 · 관문에서 기다린 시간을 최근 것만 메모리에 둔다.
//  - 429를 받으면 그 순간의 같은 TR 전송 건수(1초 · 5초) · 앱키 전체 1초 전송 건수 · 대기 줄 · 호출자별 건수 · 응답 사유를 한 줄로 남긴다.
//  - 10분마다 TR별 전송 · 거절 건수와 1초 최대 몰림 건수를 한 줄로 남긴다(관문 한도 초당 4건이 키움 실제 한도보다 높은지 가른다).
// 주문(kt…) · 토큰 발급은 기록하지 않고 건드리지 않는다. 기록 중 오류는 모두 삼켜 호출을 막지 않는다.
const { AsyncLocalStorage } = require('node:async_hooks');

const routeStore = new AsyncLocalStorage();
// 호출을 대신 전달하는 껍데기 · 진단 파일은 호출한 곳으로 치지 않는다.
const SKIP = new Set(['kiwoom-limit-diag.js', 'ka10100-diag.js', 'kiwoom-gate.js', 'shared-index-http.js', 'kiwoom-daily-store.js']);

// 호출한 곳: 스택에서 껍데기와 라이브러리를 빼고 처음 나오는 프로젝트 코드 두 줄('파일:줄 ← 파일:줄').
function callersOf(stack, depth = 2) {
    const found = [];
    for (const line of String(stack || '').split('\n').slice(1)) {
        const match = line.match(/[(\s]([^()\s]+[\\/]([^\\/()\s]+\.(?:js|cjs)):(\d+):\d+)\)?\s*$/);
        if (!match || match[1].includes('node_modules') || SKIP.has(match[2])) continue;
        const place = `${match[2]}:${match[3]}`;
        if (!found.includes(place)) found.push(place);
        if (found.length >= depth) break;
    }
    return found.length ? found.join(' ← ') : '알 수 없음';
}
function bodyOf(data) {
    let body = data;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return {}; } }
    return body && typeof body === 'object' ? body : {};
}
const headerOf = (headers, name) => {
    if (!headers) return '';
    if (typeof headers.get === 'function') { const v = headers.get(name); if (v != null) return String(v); }
    const k = Object.keys(headers).find(x => x.toLowerCase() === name); return k ? String(headers[k] ?? '') : '';
};
const isQuery = api => /^ka/i.test(String(api || ''));

function createKiwoomLimitDiag({ log = () => {}, now = Date.now, intervalMs = 10 * 60000, setTimer = setInterval, keep = 400, minGapMs = 2000 } = {}) {
    const recs = new Map();           // 앱키 → 최근 조회 전송 기록
    let window = new Map();           // `앱키|TR` → 10분 요약
    const lastLimited = new Map(), lastLogged = new Map(), muted = new Map();
    const top = map => [...map.entries()].sort((a, b) => b[1] - a[1]);
    const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);
    const cell = (key, api) => { const id = `${key}|${api}`; if (!window.has(id)) window.set(id, { key, api, sent: 0, limited: 0, peak: 0, keyPeak: 0, waited: 0, waitMs: 0 }); return window.get(id); };

    // axios 호출 앞에서 호출 정보를 만든다(요청 가로채기는 비동기 사슬이라 호출한 곳이 사라진다).
    function info(url, data, config) {
        const api = headerOf(config?.headers, 'api-id');
        if (!isQuery(api)) return null;
        const body = bodyOf(data);
        return { caller: callersOf(new Error().stack), route: routeStore.getStore()?.route || '배경 작업', stk: String(body.stk_cd ?? body.mrkt_tp ?? '').trim(), cont: /^y$/i.test(headerOf(config?.headers, 'cont-yn')) };
    }
    // 관문을 지나 전송이 허락됐을 때.
    function sent({ key, api, info: meta, waitedMs = 0, queued = 0 } = {}) {
        if (!isQuery(api)) return;
        const t = now(), list = recs.get(key) || []; recs.set(key, list);
        list.push({ t, api, caller: meta?.caller || '알 수 없음', route: meta?.route || '알 수 없음', stk: meta?.stk || '', cont: !!meta?.cont, waitedMs, queued });
        while (list.length > keep || (list.length && list[0].t < t - 10000)) list.shift();
        const own = list.filter(r => r.api === api && r.t > t - 1000).length, all = list.filter(r => r.t > t - 1000).length;
        const c = cell(key, api); c.sent++; c.peak = Math.max(c.peak, own); c.keyPeak = Math.max(c.keyPeak, all);
        if (waitedMs > 0) { c.waited++; c.waitMs += waitedMs; }
    }
    // 429(1700 · 1701 · 1702)를 받았을 때.
    function limited({ key, api, info: meta, status, data } = {}) {
        if (!isQuery(api)) return null;
        const t = now(), list = recs.get(key) || [];
        cell(key, api).limited++;
        const id = `${key}|${api}`, gap = lastLimited.has(id) ? t - lastLimited.get(id) : null; lastLimited.set(id, t);
        // 거절이 몰리면 한 줄씩 다 남기지 않는다(TR당 minGapMs마다 한 줄 + 건너뛴 건수).
        if (lastLogged.has(id) && t - lastLogged.get(id) < minGapMs) { bump(muted, id); return null; }
        lastLogged.set(id, t);
        const skipped = muted.get(id) || 0; muted.delete(id);
        const own1 = list.filter(r => r.api === api && r.t > t - 1000), own5 = list.filter(r => r.api === api && r.t > t - 5000), all1 = list.filter(r => r.t > t - 1000);
        const byCaller = new Map(); for (const r of own5) bump(byCaller, `${r.route} · ${r.caller}`);
        const stocks = new Set(own5.map(r => r.stk).filter(Boolean)), cont = own5.filter(r => r.cont).length;
        const msg = String(bodyOf(data).return_msg ?? '').replace(/\s+/g, ' ').slice(0, 80);
        const line = `[키움 한도 진단] ${key} 앱키 ${api} 거절(${status ?? '-'}) · 같은 TR 최근 1초 ${own1.length}건 · 5초 ${own5.length}건 · 앱키 전체 최근 1초 ${all1.length}건`
            + ` · 대기 줄 ${list.length ? list[list.length - 1].queued : 0} · 직전 거절 ${gap === null ? '없음' : `${(gap / 1000).toFixed(1)}초 전`}${skipped ? ` · 그 사이 거절 ${skipped}건 생략` : ''}`
            + ` · 거절된 호출 ${meta ? `${meta.route} · ${meta.caller} · 종목 ${meta.stk || '-'}${meta.cont ? ' · 연속조회' : ''}` : '정보 없음'}`
            + ` · 최근 5초 호출자 ${top(byCaller).slice(0, 4).map(([name, n]) => `${name} ${n}`).join(' | ') || '-'} · 서로 다른 종목 ${stocks.size} · 연속조회 ${cont}건`
            + (msg ? ` · 사유 "${msg}"` : '');
        log(line);
        return line;
    }
    function flush() {
        const current = window; window = new Map();
        const byKey = new Map();
        for (const c of current.values()) { if (!byKey.has(c.key)) byKey.set(c.key, []); byKey.get(c.key).push(c); }
        const lines = [];
        for (const [key, cells] of byKey) {
            cells.sort((a, b) => (b.limited - a.limited) || (b.peak - a.peak) || (b.sent - a.sent));
            const shown = cells.filter((c, i) => c.limited > 0 || i < 3);
            const line = `[키움 한도 진단] ${key} 앱키 최근 10분 · 앱키 전체 1초 최대 ${Math.max(...cells.map(c => c.keyPeak))}건 · ` + shown.map(c => `${c.api} 보냄 ${c.sent} · 거절 ${c.limited} · 1초 최대 ${c.peak}건${c.waited ? ` · 기다림 ${c.waited}(평균 ${Math.round(c.waitMs / c.waited)}ms)` : ''}`).join(' / ');
            log(line); lines.push(line);
        }
        return lines;
    }
    // http.post를 감싼다: 조회(ka…)만 호출 정보를 config에 실어 보내고 나머지(주문 · 토큰)는 그대로 지나간다.
    function install(http) {
        const original = http.post;
        http.post = function post(url, data, config, ...rest) {
            try { const meta = info(url, data, config); if (meta) config = { ...config, kiwoomDiag: meta }; } catch {}
            return original.call(this, url, data, config, ...rest);
        };
        const timer = setTimer(flush, intervalMs);
        timer?.unref?.();
        return api;
    }
    // 화면(HTTP) 요청 안에서 나가는 호출은 그 요청 주소를 단다(백그라운드 작업은 '배경 작업').
    const middleware = (req, res, next) => routeStore.run({ route: `${req.method} ${String(req.path || '').slice(0, 60)}` }, next);
    const api = { info, sent, limited, flush, install, middleware };
    return api;
}

module.exports = { createKiwoomLimitDiag, callersOf, routeStore };
