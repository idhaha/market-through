'use strict';
// 키움 호출 관문(2026-11-21). 앱키마다 관문을 하나씩 두고, 각 관문은 자기 앱키의 호출만 세어 순서를 조절한다.
// 키움은 호출 한도를 앱키 × API(api-id)별로 센다(2026-11-21 로컬 시험: 한 키 ka10001 20건 동시 → 10건 거절
// "[1700] 허용된 API 요청 개수를 초과하였습니다. 유량=5", 두 키에 10건씩 → 거의 모두 성공). 오류 목록에는 앱키 전체 한도(1701)도 있다.
// 그래서 관문마다
//   - API별 칸: 1초에 perApi건(기본 4)까지
//   - 앱키 전체: 1초에 total건(기본 12, 수치를 모르는 1701 대비 여유)까지
//   - 주문(kt로 시작하는 api-id)은 기다리는 조회보다 먼저 보낸다
//   - 429 · 1700 · 1701 · 1702를 받으면 그 칸(1701은 앱키 전체)을 cooldownMs 동안 쉬게 한다(재시도는 하지 않는다: 재시도가 한도를 더 태운다)
// 호출은 axios 기본 인스턴스의 요청 · 응답 가로채기로 지난다(키움 REST는 모두 axios 기본 인스턴스를 쓴다). 어느 앱키인지는 Authorization 토큰으로 안다:
// 앱키마다 토큰을 등록(register)하고, 등록되지 않은 토큰은 기본 앱키(main)로 본다. 웹소켓 실시간은 지나지 않는다.
const WINDOW = 1000;

// 키움이 1초에 3건까지만 받는 API(2026-12-30): 오라클 429 진단 19건이 모두 같은 API 1초 4번째 호출에서 났고 사유가 "유량=3"이었다
// (ka10007 · ka10080 · ka10081). 11/21 시험의 ka10001은 "유량=5"였으므로 API마다 다르다. 여기 없는 API는 perApi를 그대로 쓴다.
const API_LIMITS = { ka10007: 3, ka10080: 3, ka10081: 3 };

function createKiwoomGate({ key, perApi = 4, total = 12, cooldownMs = 1000, apiLimits = API_LIMITS, now = Date.now, setTimer = setTimeout } = {}) {
    const limitOf = api => Math.min(perApi, apiLimits[api] ?? perApi);
    const sent = new Map(), sentAll = [], paused = new Map(); let pausedAll = 0;
    const queue = []; let timer = null;
    const stats = { sent: 0, waited: 0, waitMs: 0, limited: 0, byApi: {} };
    const recent = (list, t) => { while (list.length && list[0] <= t - WINDOW) list.shift(); return list; };
    // 지금 보낼 수 있으면 0, 아니면 기다릴 ms.
    function delay(api, t) {
        const own = recent(sent.get(api) || [], t), all = recent(sentAll, t);
        let wait = 0;
        if (own.length >= limitOf(api)) wait = Math.max(wait, own[0] + WINDOW - t);
        if (all.length >= total) wait = Math.max(wait, all[0] + WINDOW - t);
        wait = Math.max(wait, (paused.get(api) || 0) - t, pausedAll - t);
        return Math.max(0, wait);
    }
    function mark(api, t) {
        if (!sent.has(api)) sent.set(api, []);
        sent.get(api).push(t); sentAll.push(t); stats.sent++;
        (stats.byApi[api] ||= { sent: 0, waited: 0, limited: 0 }).sent++;
    }
    function pump(fromTimer = false) {
        if (fromTimer) timer = null;
        const t = now();
        // 주문 먼저, 그다음 들어온 순서. 칸이 찬 API는 건너뛰고 다른 API를 보낸다.
        queue.sort((a, b) => (b.order - a.order) || (a.at - b.at));
        let soonest = Infinity;
        for (let i = 0; i < queue.length;) {
            const job = queue[i], wait = delay(job.api, t);
            if (wait === 0) { queue.splice(i, 1); mark(job.api, t); const waited = t - job.at; if (waited > 0) { stats.waited++; stats.waitMs += waited; stats.byApi[job.api].waited++; } job.resolve(); continue; }
            soonest = Math.min(soonest, wait); i++;
        }
        if (queue.length && !timer) timer = setTimer(() => pump(true), Math.max(1, Math.min(soonest, WINDOW)));
    }
    // 보낼 차례가 되면 끝나는 Promise.
    function acquire(api) {
        api = String(api || '-');
        const t = now();
        if (!queue.length && delay(api, t) === 0) { mark(api, t); return Promise.resolve(); }
        // 줄이 있어도 자기 칸이 비었으면 바로 나간다(다른 API 때문에 기다리지 않는다).
        return new Promise(resolve => { queue.push({ api, order: /^kt/i.test(api) ? 1 : 0, at: t, resolve }); pump(); });
    }
    // 응답을 보고 한도 초과면 그 칸을 쉬게 한다.
    function report(api, { status, code } = {}) {
        api = String(api || '-');
        const c = String(code ?? '');
        if (!(status === 429 || /^(1700|1701|1702)$/.test(c))) return false;
        stats.limited++; (stats.byApi[api] ||= { sent: 0, waited: 0, limited: 0 }).limited++;
        const until = now() + cooldownMs;
        if (c === '1701') pausedAll = Math.max(pausedAll, until); else paused.set(api, Math.max(paused.get(api) || 0, until));
        return true;
    }
    return { key, acquire, report, stats: () => ({ key, queued: queue.length, ...JSON.parse(JSON.stringify(stats)) }) };
}

// 앱키별 관문 모음 + axios 가로채기.
// keyOptions: 앱키별로 한도를 따로 줄 때(2026-11-30, 예: 로컬 시험에서 기본 앱키만 낮춤 { main: { perApi: 2, total: 4 } }).
function createKiwoomGates({ options = {}, keyOptions = {}, log = () => {}, now = Date.now, retryDelayMs = 1000, diag = null } = {}) {
    const gates = new Map(), tokens = new Map(), rejectedListeners = [];
    const gate = key => { if (!gates.has(key)) gates.set(key, createKiwoomGate({ key, now, ...options, ...(keyOptions[key] || {}) })); return gates.get(key); };
    gate('main');
    const keyOf = authorization => tokens.get(String(authorization || '').replace(/^Bearer\s+/i, '').trim()) || 'main';
    const header = (headers, name) => {
        if (!headers) return '';
        if (typeof headers.get === 'function') { const v = headers.get(name); if (v != null) return String(v); }
        const k = Object.keys(headers).find(x => x.toLowerCase() === name); return k ? String(headers[k] ?? '') : '';
    };
    const isKiwoom = url => /^https:\/\/(api|mockapi)\.kiwoom\.com\//i.test(String(url || ''));
    // 키움 한도 오류 코드: 본문 return_msg의 [1700:…] 또는 return_code.
    const limitCode = data => { const m = /\[(17\d\d)\s*:/.exec(String(data?.return_msg || '')); return m ? m[1] : ''; };
    // 토큰 거부 "[8005:Token이 유효하지 않습니다]"(2026-11-22 오라클: 만료 직전 여러 요청이 동시에 새 토큰을 받아 앞선 토큰이 무효가 됐는데
    // 무효 토큰을 계속 써서 키움 화면이 모두 실패했다). 거부된 토큰을 알려 그 앱키 토큰을 버리고 다시 받게 한다.
    const tokenRejected = data => /\[8005\s*:/.test(String(data?.return_msg || ''));
    function install(axios) {
        if (axios.kiwoomGateInstalled) return api;
        axios.kiwoomGateInstalled = true;
        axios.interceptors.request.use(async config => {
            const url = config.baseURL && !/^https?:/i.test(config.url || '') ? config.baseURL + config.url : config.url;
            if (!isKiwoom(url) || /\/oauth2\//i.test(url)) return config;
            const authorization = header(config.headers, 'authorization'), apiId = header(config.headers, 'api-id'), key = keyOf(authorization);
            const askedAt = now();
            await gate(key).acquire(apiId);
            config.kiwoomGate = { key, api: apiId, token: authorization.replace(/^Bearer\s+/i, '').trim() };
            // 진단 기록(2026-12-30): 조회(ka…)만, 실패해도 호출을 막지 않는다.
            if (diag && /^ka/i.test(apiId)) { try { diag.sent({ key, api: apiId, info: config.kiwoomDiag, waitedMs: now() - askedAt, queued: gate(key).stats().queued }); } catch {} }
            return config;
        });
        const check = (config, status, data) => {
            const g = config?.kiwoomGate; if (!g) return;
            if (gate(g.key).report(g.api, { status, code: limitCode(data) })) {
                log(`[키움 관문] ${g.key} 앱키 ${g.api} 한도 초과(${status}${limitCode(data) ? ' ' + limitCode(data) : ''}) · 그 칸을 잠깐 쉼`);
                if (diag && /^ka/i.test(g.api)) { try { diag.limited({ key: g.key, api: g.api, info: config.kiwoomDiag, status, data }); } catch {} }
            }
            if (tokenRejected(data)) for (const listener of rejectedListeners) { try { listener(g.key, g.token); } catch {} }
        };
        // 502(키움 앞단 Bad Gateway)는 조회만 잠시 뒤 한 번 더 보낸다(2026-12-08 사용자 결정). 주문(kt10000대) · 토큰 발급은 접수됐을 수 있어 다시 보내지 않는다.
        // 다시 보내는 요청도 위의 관문을 지나므로 호출 한도에 함께 센다.
        const retry502 = async (config, status) => {
            if (status !== 502 || !config?.kiwoomGate || config.retried502 || !/^(ka\d+|kt000\d\d)$/.test(config.kiwoomGate.api)) return null;
            await new Promise(resolve => setTimeout(resolve, retryDelayMs));
            log(`[키움 관문] ${config.kiwoomGate.api} 502 응답 · 한 번 더 요청합니다`);
            return axios.request({ ...config, retried502: true });
        };
        axios.interceptors.response.use(async response => { check(response.config, response.status, response.data); return await retry502(response.config, response.status) || response; },
            async error => {
                check(error.config, error.response?.status, error.response?.data);
                const again = await retry502(error.config, error.response?.status);
                if (again) return again;
                throw error;
            });
        return api;
    }
    const api = {
        install, gate, keyOf,
        // 앱키의 토큰을 알려 준다(토큰으로 어느 앱키 관문인지 안다).
        register(key, token) { if (token) tokens.set(String(token), key); gate(key); },
        // 키움이 토큰을 거부(8005)하면 listener(앱키 이름, 거부된 토큰)를 부른다.
        onTokenRejected(listener) { rejectedListeners.push(listener); },
        stats: () => [...gates.values()].map(g => g.stats())
    };
    return api;
}
module.exports = { createKiwoomGate, createKiwoomGates };
