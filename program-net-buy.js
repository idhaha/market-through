'use strict';
// 순위표의 종목별 프로그램 순매수 금액(2026-12-22). 키움 ka90008(종목시간별프로그램매매추이)을 종목마다 한 번씩 부르고,
// 값은 ttlMs 동안 재사용한다(표 20줄을 갱신할 때마다 20번 부르지 않게). 단위는 키움 그대로 백만원이다.
// 응답이 늦거나 실패해도 표는 먼저 내보내고(waitMs), 늦게 온 값은 다음 갱신에 쓴다. waitMs가 0이면 아예 기다리지 않는다(2026-12-29).
// 원천(2026-12-29, docs/BROKER_LOAD_OFFLOAD_DESIGN.md): source()가 'ls'이면 통합(_AL) 종목은 LS t1637(키 50)에서 받는다.
//   LS는 키마다 TR당 초당 1건이라 한 줄 대기열로 1.3초 간격으로 보내고(오라클 시험: 1.1초는 27건 중 1건이 IGW00201, 1.3초는 0건), 종목당 60초에 한 번만 부른다.
//   LS가 실패하거나 오늘 줄이 없으면 키움 ka90008을 분당 상한 안에서 예비로 쓴다(예비 응답은 표 칸에만 쓰고 분 기록에는 넘기지 않는다).
//   값에는 거래일을 붙여, 오늘 값이 아니면 null로 돌려준다.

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

// LS t1637 줄 → { value(백만원), rows }. LS는 천원 단위 누적이고 분 표기가 키움보다 1분 늦어 기록용 줄은 1분 당긴다(supply-backfill.js와 같은 규칙).
// 오늘 날짜 줄이 없으면(장 시작 전 · 휴장일에는 직전 거래일이 온다) value는 null이다.
function parseLsRows(lsRows, today) {
    let latest = null;
    const rows = [];
    for (const row of Array.isArray(lsRows) ? lsRows : []) {
        const date = String(row?.date || ''), time = String(row?.time || '');
        const amount = parseSigned(row?.svalue);
        if (date !== today || !/^\d{6}$/.test(time) || amount == null) continue;
        const million = Math.round(amount / 1000);
        if (!latest || time > latest.time) latest = { time, million };
        const minute = Number(time.slice(0, 2)) * 60 + Number(time.slice(2, 4)) - 1;
        if (minute < 0) continue;
        rows.push({ tm: String(Math.floor(minute / 60)).padStart(2, '0') + String(minute % 60).padStart(2, '0') + '00', prm_netprps_amt: String(million) });
    }
    return { value: latest ? latest.million : null, rows };
}

function createProgramNetBuyReader({ http, ttlMs = 30000, retryMs = 10000, concurrency = 4, now = Date.now, log = () => {}, onRows = null,
    source = () => 'kiwoom', ls = null, lsTtlMs = 60000, lsGapMs = 1300, closedTtlMs = 600000, isTrading = () => true, fallbackPerMinute = 10,
    pause = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
    const cache = new Map(); // 키(종목코드+거래소 꼬리) → { value, at, retryAt, day }
    const running = new Map();
    const lsQueue = [];
    let lsBusy = false, lsNextAt = 0, fallbackMinute = -1, fallbackUsed = 0, lsPrevSent = 0, lsPrevDone = 0;
    const stats = { ls: 0, lsFail: 0, kiwoom: 0, fallback: 0, noToday: 0 };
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
    function fetchOne(key, accessToken, { record = true, track = true } = {}) {
        if (track && running.has(key)) return running.get(key);
        const promise = new Promise(resolve => {
            queue.push(async () => {
                try {
                    const response = await http.post('https://api.kiwoom.com/api/dostk/mrkcond', { amt_qty_tp: '1', stk_cd: key, date: kstDate(now()) },
                        { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`, 'api-id': 'ka90008' }, timeout: 5000 });
                    const value = latestNetBuy(response.data?.stk_tm_prm_trde_trnsn);
                    // 응답 줄을 그대로 넘겨 멀티 차트의 프로그램 선으로 남긴다(2026-12-28, 새 호출 없음). 실패해도 표 값에는 영향이 없다.
                    if (record) try { onRows?.(key, response.data?.stk_tm_prm_trde_trnsn); } catch (error) { log(`[Warning] 프로그램 순매수 분 기록 실패 ${key}: ${error.message}`); }
                    cache.set(key, { value, at: now(), retryAt: 0, day: kstDate(now()) });
                    stats.kiwoom++;
                    // 처음 몇 건은 응답 모양을 기록한다(실제 값이 당일 누적인지 장중에 로그로 확인하려고, 2026-12-22).
                    if (samples < 6) { samples++; const rows = response.data?.stk_tm_prm_trde_trnsn || []; log(`[프로그램 순매수 표본] ${key} 줄 ${rows.length} · 첫줄 ${rows[0]?.tm}=${rows[0]?.prm_netprps_amt} · 끝줄 ${rows.at(-1)?.tm}=${rows.at(-1)?.prm_netprps_amt} · 채택 ${value}`); }
                } catch (error) {
                    const previous = cache.get(key);
                    cache.set(key, { value: previous?.value ?? null, at: previous?.at ?? 0, retryAt: now() + retryMs, day: previous?.day ?? kstDate(now()) });
                    log(`[Warning] 프로그램 순매수(ka90008) 조회 실패 ${key}: ${error.message}`);
                } finally { if (track) running.delete(key); resolve(); }
            });
            pump();
        });
        if (track) running.set(key, promise);
        return promise;
    }
    // 키움 예비: 분당 상한 안에서만(한도 초과를 다시 만들지 않게).
    function fallbackAllowed() {
        const minute = Math.floor(now() / 60000);
        if (minute !== fallbackMinute) { fallbackMinute = minute; fallbackUsed = 0; }
        if (fallbackUsed >= fallbackPerMinute) return false;
        fallbackUsed++;
        return true;
    }
    async function lsPump() {
        if (lsBusy) return;
        lsBusy = true;
        try {
            while (lsQueue.length) {
                lsQueue.sort((x, y) => x.priority - y.priority || x.queuedAt - y.queuedAt);
                const job = lsQueue.shift();
                const wait = lsNextAt - now();
                const waitStart = now();
                if (wait > 0) await pause(wait);
                const wakeLate = wait > 0 ? now() - waitStart - wait : 0; // 쉬었다 깨는 데 늦은 시간(이벤트 루프 지연)
                lsNextAt = now() + lsGapMs;
                const trace = { stamped: now(), sentAt: 0 };
                let ok = false;
                try {
                    const day = kstDate(now()), parsed = parseLsRows(await ls.fetch(job.code, trace), day);
                    cache.set(job.key, { value: parsed.value, at: now(), retryAt: 0, day });
                    stats.ls++;
                    if (parsed.value == null) stats.noToday++; else ok = true;
                    if (parsed.rows.length) try { onRows?.(job.key, parsed.rows); } catch (error) { log(`[Warning] 프로그램 순매수 분 기록 실패 ${job.key}: ${error.message}`); }
                } catch (error) {
                    stats.lsFail++;
                    const previous = cache.get(job.key);
                    cache.set(job.key, { value: previous?.value ?? null, at: previous?.at ?? 0, retryAt: now() + retryMs, day: previous?.day ?? kstDate(now()) });
                    if (/IGW00201/.test(String(error?.message))) {
                        lsNextAt = now() + lsGapMs * 2; // LS 초과 응답이면 한 박자 더 쉰다
                        // 2026-12-30: 직전 요청과의 실제 간격을 남겨 LS가 1초 안에 두 건을 받은 것인지 가린다. 보냄=요청을 내보낸 시각.
                        const sent = trace.sentAt || trace.stamped;
                        log(`[프로그램 LS 초과] ${job.code} 직전 보냄과 간격 ${lsPrevSent ? sent - lsPrevSent : '-'}ms · 직전 응답 끝과 간격 ${lsPrevDone ? sent - lsPrevDone : '-'}ms · 표시 뒤 보냄까지 ${sent - trace.stamped}ms · 깨어남 지연 ${wakeLate}ms · 이번 소요 ${now() - sent}ms${error.lsDetail ? ' · ' + error.lsDetail : ''}`);
                    }
                    log(`[Warning] 프로그램 순매수(LS t1637) 조회 실패 ${job.code}: ${String(error?.message).slice(0, 80)}`);
                }
                lsPrevSent = trace.sentAt || trace.stamped; lsPrevDone = now();
                if (!ok && job.accessToken && !(cache.get(job.key)?.value != null && cache.get(job.key)?.day === kstDate(now())) && fallbackAllowed()) {
                    stats.fallback++;
                    await fetchOne(job.key, job.accessToken, { record: false, track: false });
                }
                running.delete(job.key);
                job.resolve();
            }
        } finally { lsBusy = false; }
    }
    function lsRequest(key, code, accessToken, priority) {
        if (running.has(key)) return running.get(key);
        const promise = new Promise(resolve => { lsQueue.push({ key, code, accessToken, priority, queuedAt: now(), resolve }); });
        running.set(key, promise);
        lsPump();
        return promise;
    }
    const useLs = suffix => source() === 'ls' && ls && suffix === '_AL';
    // codes: 종목코드(6자리) 목록, suffix: '' | '_NX' | '_AL'. 반환: Map(코드 → 백만원 | null)
    // waitMs: 값이 올 때까지 기다리는 최대 시간(0이면 기다리지 않고 저장된 값만 돌려주고 뒤에서 채운다).
    // priority: 숫자가 작을수록 LS 대기열에서 먼저 처리한다(전고 돌파 표 0, 그 밖 1).
    async function read(codes, accessToken, suffix = '_AL', waitMs = 3000, priority = 1) {
        const pending = [], day = kstDate(now());
        const lsMode = useLs(suffix);
        for (const code of new Set(codes)) {
            if (!String(code ?? '').trim()) continue; // 빈 코드는 부르지 않는다
            const key = code + suffix, entry = cache.get(key);
            const base = lsMode ? lsTtlMs : ttlMs, limit = isTrading() ? base : Math.max(base, closedTtlMs);
            const fresh = entry && (entry.retryAt ? now() < entry.retryAt : entry.day === day && now() - entry.at < limit);
            if (!fresh) pending.push(lsMode ? lsRequest(key, code, accessToken, priority) : fetchOne(key, accessToken));
        }
        if (pending.length && waitMs > 0) {
            let timer;
            await Promise.race([Promise.all(pending), new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
            clearTimeout(timer);
        }
        return new Map([...new Set(codes)].map(code => { const entry = cache.get(code + suffix); return [code, entry && entry.day === day ? entry.value : null]; }));
    }
    // 10분마다 서버 로그에 남길 한 줄용 집계(원천별 건수 · 대기열). 읽으면 비운다.
    function takeStats() {
        const snapshot = { ...stats, queue: lsQueue.length };
        for (const key of Object.keys(stats)) stats[key] = 0;
        return snapshot;
    }
    return { read, takeStats };
}

module.exports = { createProgramNetBuyReader, parseSigned, latestNetBuy, parseLsRows };
