'use strict';
// ka10100(종목 시장구분) 호출 진단(2026-12-29). 시장구분은 안 바뀌는 값인데 장중 내내 10분에 130~250건이 나가서,
// 어디서 · 어떤 종목 코드로 · 캐시가 어떤 상태일 때 부르는지 10분마다 한 줄로 모은다. 호출 동작은 바꾸지 않는다.
// axios 요청 단계에서 api-id가 ka10100인 요청만 센다(호출처가 여섯 곳이라 한 곳에서 모은다).
// 호출한 곳으로 치지 않는 파일(호출을 대신 전달하는 껍데기).
const SKIP = new Set(['ka10100-diag.js', 'kiwoom-gate.js', 'shared-index-http.js', 'kiwoom-daily-store.js']);

function bodyCode(data) {
    let body = data;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return ''; } }
    return String(body?.stk_cd ?? '').trim();
}

// 호출한 곳: 스택에서 이 파일과 라이브러리를 빼고 처음 나오는 프로젝트 코드 줄('파일:줄').
function callerOf(stack) {
    for (const line of String(stack || '').split('\n').slice(1)) {
        const match = line.match(/[(\s]([^()\s]+[\\/]([^\\/()\s]+\.(?:js|cjs)):(\d+):\d+)\)?\s*$/);
        if (!match || match[1].includes('node_modules') || SKIP.has(match[2])) continue;
        return `${match[2]}:${match[3]}`;
    }
    return '알 수 없음';
}

function createKa10100Diag({ lookup = () => null, log = () => {}, intervalMs = 10 * 60000, setTimer = setInterval } = {}) {
    let window = null;
    const fresh = () => ({ total: 0, blank: 0, byCaller: new Map(), byState: new Map(), byCode: new Map() });
    window = fresh();
    const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);
    function stateOf(code) {
        if (!code) return '빈 코드';
        const bare = code.replace(/_(AL|NX)$/i, '');
        const entry = lookup(bare) || lookup(`${bare}_AL`);
        if (!entry) return '캐시 없음';
        if (entry.code == null || String(entry.code) === '') return '이름만 있음';
        return `code ${entry.code}`;
    }
    function note(code, caller) {
        window.total++;
        if (!code) window.blank++;
        bump(window.byCaller, caller);
        bump(window.byState, stateOf(code));
        if (code) bump(window.byCode, code.replace(/_(AL|NX)$/i, ''));
    }
    function flush() {
        const current = window; window = fresh();
        if (!current.total) return null;
        const top = map => [...map.entries()].sort((a, b) => b[1] - a[1]);
        const repeated = top(current.byCode).filter(([, count]) => count >= 2);
        const line = `[ka10100 진단] 최근 10분 ${current.total}건 · 빈 코드 ${current.blank} · 호출한 곳 ${top(current.byCaller).map(([name, count]) => `${name} ${count}`).join(', ')}`
            + ` · 캐시 상태 ${top(current.byState).map(([name, count]) => `${name} ${count}`).join(', ')}`
            + ` · 서로 다른 종목 ${current.byCode.size} · 2회 이상 부른 종목 ${repeated.length}${repeated.length ? `(${repeated.slice(0, 5).map(([code, count]) => `${code} ${count}`).join(', ')})` : ''}`;
        log(line);
        return line;
    }
    // http.post를 감싸 호출한 쪽의 스택을 그 자리에서 읽는다(요청 가로채기는 비동기 사슬이라 호출한 곳이 사라진다).
    function install(http) {
        const original = http.post;
        http.post = function post(url, data, config, ...rest) {
            try {
                const api = config?.headers?.['api-id'];
                if (api === 'ka10100') note(bodyCode(data), callerOf(new Error().stack));
            } catch {}
            return original.call(this, url, data, config, ...rest);
        };
        const timer = setTimer(flush, intervalMs);
        timer?.unref?.();
        return api;
    }
    const api = { note, flush, install };
    return api;
}

module.exports = { createKa10100Diag, callerOf, bodyCode };
