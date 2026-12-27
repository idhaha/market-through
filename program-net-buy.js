'use strict';
// 순위표의 종목별 프로그램 순매수 금액(2026-12-22). 키움 ka90008(종목시간별프로그램매매추이)을 종목마다 한 번씩 부르고,
// 값은 ttlMs 동안 재사용한다(표 20줄을 갱신할 때마다 20번 부르지 않게). 단위는 키움 그대로 백만원이다.
// 응답이 늦거나 실패해도 표는 먼저 내보내고(waitMs), 늦게 온 값은 다음 갱신에 쓴다.

// 키움 부호 표기('--40', '+12', '1,234')를 숫자로 바꾼다. 읽을 수 없으면 null.
function parseSigned(value) {
    const text = String(value ?? '').replace(/[,\s+]/g, '').replace(/^-+/, '-');
    return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : null;
}

// 하루 시계열에서 가장 늦은 시각 줄의 순매수 금액(당일 누적). 목록 순서에 기대지 않는다.
function latestNetBuy(rows) {
    let best = null;
    for (const row of Array.isArray(rows) ? rows : []) {
        const amount = parseSigned(row?.prm_netprps_amt);
        if (amount == null) continue;
        const time = String(row.tm || '');
        if (!best || time > best.time) best = { time, amount };
    }
    return best ? best.amount : null;
}

function kstDate(now) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date(now)).map(part => [part.type, part.value]));
    return `${parts.year}${parts.month}${parts.day}`;
}

function createProgramNetBuyReader({ http, ttlMs = 30000, retryMs = 10000, concurrency = 4, now = Date.now, log = () => {}, onRows = null } = {}) {
    const cache = new Map(); // 키(종목코드+거래소 꼬리) → { value, at, retryAt }
    const running = new Map();
    let samples = 0;
    const queue = [];
    let active = 0;
    function pump() {
        while (active < concurrency && queue.length) {
            const job = queue.shift();
            active++;
            job().finally(() => { active--; pump(); });
        }
    }
    function fetchOne(key, accessToken) {
        if (running.has(key)) return running.get(key);
        const promise = new Promise(resolve => {
            queue.push(async () => {
                try {
                    const response = await http.post('https://api.kiwoom.com/api/dostk/mrkcond', { amt_qty_tp: '1', stk_cd: key, date: kstDate(now()) },
                        { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`, 'api-id': 'ka90008' }, timeout: 5000 });
                    const value = latestNetBuy(response.data?.stk_tm_prm_trde_trnsn);
                    // 응답 줄을 그대로 넘겨 멀티 차트의 프로그램 선으로 남긴다(2026-12-28, 새 호출 없음). 실패해도 표 값에는 영향이 없다.
                    try { onRows?.(key, response.data?.stk_tm_prm_trde_trnsn); } catch (error) { log(`[Warning] 프로그램 순매수 분 기록 실패 ${key}: ${error.message}`); }
                    cache.set(key, { value, at: now(), retryAt: 0 });
                    // 처음 몇 건은 응답 모양을 기록한다(실제 값이 당일 누적인지 장중에 로그로 확인하려고, 2026-12-22).
                    if (samples < 6) { samples++; const rows = response.data?.stk_tm_prm_trde_trnsn || []; log(`[프로그램 순매수 표본] ${key} 줄 ${rows.length} · 첫줄 ${rows[0]?.tm}=${rows[0]?.prm_netprps_amt} · 끝줄 ${rows.at(-1)?.tm}=${rows.at(-1)?.prm_netprps_amt} · 채택 ${value}`); }
                } catch (error) {
                    const previous = cache.get(key);
                    cache.set(key, { value: previous?.value ?? null, at: previous?.at ?? 0, retryAt: now() + retryMs });
                    log(`[Warning] 프로그램 순매수(ka90008) 조회 실패 ${key}: ${error.message}`);
                } finally { running.delete(key); resolve(); }
            });
            pump();
        });
        running.set(key, promise);
        return promise;
    }
    // codes: 종목코드(6자리) 목록, suffix: '' | '_NX' | '_AL'. 반환: Map(코드 → 백만원 | null)
    async function read(codes, accessToken, suffix = '_AL', waitMs = 3000) {
        const pending = [];
        for (const code of new Set(codes)) {
            const key = code + suffix, entry = cache.get(key);
            const fresh = entry && (entry.retryAt ? now() < entry.retryAt : now() - entry.at < ttlMs);
            if (!fresh) pending.push(fetchOne(key, accessToken));
        }
        if (pending.length) {
            let timer;
            await Promise.race([Promise.all(pending), new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
            clearTimeout(timer);
        }
        return new Map([...new Set(codes)].map(code => [code, cache.get(code + suffix)?.value ?? null]));
    }
    return { read };
}

module.exports = { createProgramNetBuyReader, parseSigned, latestNetBuy };
