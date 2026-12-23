'use strict';
// 키움 ka10095(관심종목정보요청) 시세 공유(2026-12-23): 거래대금 상위 · 실시간 조회 순위 표가 같은 종목의
// 체결강도 · 거래대금 · 시가총액(mac)을 각자 따로 받아 값이 서로 어긋나고 호출이 겹치던 것을 한 곳에서 받아 나눠 쓴다.
// 같은 종목 · 같은 거래소(꼬리 '' · _NX · _AL)의 값은 ttlMs 동안 다시 부르지 않고, 동시에 들어온 요청은 하나로 합친다.
const URL = 'https://api.kiwoom.com/api/dostk/stkinfo';
const bare = value => String(value || '').replace(/_(AL|NX)$/i, '');

function createKiwoomQuotes({ http, ttlMs = 10000, now = Date.now, chunk = 100, timeoutMs = 5000, log = () => {} } = {}) {
    const cache = new Map(), inflight = new Map();
    // codes: 종목코드 배열(꼬리 없음), suffix: '' | '_NX' | '_AL'. 반환: Map(종목코드 → ka10095 행). 조회가 실패하면 던진다.
    async function read(codes, suffix, accessToken) {
        const wanted = [...new Set((codes || []).map(bare).filter(Boolean))], result = new Map(), waits = [], missing = [];
        for (const code of wanted) {
            const key = code + suffix, hit = cache.get(key);
            if (hit && now() - hit.at < ttlMs) { result.set(code, hit.row); continue; }
            if (inflight.has(key)) { waits.push(inflight.get(key).then(row => { if (row) result.set(code, row); })); continue; }
            missing.push(code);
        }
        for (let from = 0; from < missing.length; from += chunk) {
            const part = missing.slice(from, from + chunk);
            const promise = http.post(URL, { stk_cd: part.map(code => code + suffix).join('|') },
                { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`, 'api-id': 'ka10095' }, timeout: timeoutMs })
                .then(response => { const rows = new Map(); for (const row of response.data?.atn_stk_infr || []) rows.set(bare(row.stk_cd), row); return rows; });
            for (const code of part) {
                const key = code + suffix;
                const one = promise.then(rows => rows.get(code) || null);
                inflight.set(key, one);
                one.then(row => { if (row) cache.set(key, { row, at: now() }); }, () => {}).finally(() => { if (inflight.get(key) === one) inflight.delete(key); });
                waits.push(one.then(row => { if (row) result.set(code, row); }));
            }
        }
        await Promise.all(waits);
        return result;
    }
    return { read, clear: () => cache.clear() };
}

module.exports = { createKiwoomQuotes };
