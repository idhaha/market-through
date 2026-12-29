'use strict';
// 거래대금 돌파용 '앞선 날의 분봉 최고 거래대금'을 장이 끝난 뒤 채운다(사용자 지시 2026-12-29).
// 전고 돌파 표를 조회할 때 본 종목(watchlist-minutes.js members)마다, 최근 20거래일 가운데 아직 값이 없는 날을 1분봉에서 뽑아 저장한다.
//  - 하루 쌓기를 기다리지 않는다: 처음에는 20거래일을 한 번에 채운다. 이후에는 종목당 하루 한 번(그날 마감 뒤)이다.
//  - 1분봉은 fetchRows(code, day)가 준다. 등록 종목의 지난날은 이미 저장된 1분봉 파일에서 읽어 증권사를 부르지 않고, 없는 날만 키움(ka10080)에서 받는다.
//  - 거래일 20:10 ~ 다음 거래일 07:50(휴장일은 하루 종일)에만 돈다. 최근 날부터 채워 중간에 멈춰도 쓸 수 있고, 서버가 다시 시작돼도 없는 날부터 이어 간다.
//  - 받지 못한 날은 10분 뒤 다시 시도한다. 행이 비어 있는 날은 세 번 확인한 뒤 0으로 남겨 다시 받지 않는다.
const kst = t => new Date(t + 9 * 3600000);
const dayKey = t => kst(t).toISOString().slice(0, 10);
const minuteOfDay = t => kst(t).getUTCHours() * 60 + kst(t).getUTCMinutes();
const weekend = day => [0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay());
const KEEP_DAYS = 20, RETRY_MS = 10 * 60000, AFTER_CLOSE = 20 * 60 + 10, BEFORE_OPEN = 7 * 60 + 50;

// busy(): 등록 종목 수집(체결강도 · 쏠림율 분봉 · 일봉)이 도는 동안 true. 그동안은 호출하지 않고 양보한다(사용자 지시 2026-12-29, 겹치지 않게).
function createAmountMaxCollector({ minutes, fetchRows, openDate, busy = () => false, now = Date.now, log = () => {} }) {
    const retryAt = new Map(), empties = new Map();
    let running = null, yielded = false;
    const isOpen = day => { const open = openDate(day); return open === true || (open !== false && !weekend(day)); };
    const inWindow = () => { const m = minuteOfDay(now()); return m >= AFTER_CLOSE || m < BEFORE_OPEN || openDate(dayKey(now())) === false; };
    // 채울 날(최근 것부터): 오늘은 마감 뒤(20:10~)에만 넣는다.
    function days() {
        const out = [], today = dayKey(now());
        for (let i = 0; i < 60 && out.length < KEEP_DAYS; i++) {
            const day = dayKey(now() - i * 86400000);
            if (!isOpen(day)) continue;
            if (day === today && minuteOfDay(now()) < AFTER_CLOSE) continue;
            out.push(day.replaceAll('-', ''));
        }
        return out;
    }
    // force: 수집 시간 밖에도 한 번 돌린다(배포한 날 한 번에 채울 때). 등록 종목 수집이 돌고 있으면 그때도 양보한다.
    async function pass(force = false) {
        const count = { saved: 0, failed: 0 };
        const codes = minutes.members();
        for (const day of days()) {
            for (const code of codes) {
                if (!force && !inWindow()) return count;
                if (minutes.hasMaxima(day, code)) continue;
                if (busy()) { // 체결강도 · 쏠림율 분봉 수집이 끝난 뒤 다음 1분 주기에 이어 받는다
                    if (!yielded) { yielded = true; log('[거래대금 최고값 수집] 등록 종목 수집(체결강도 · 쏠림율 분봉 · 일봉)이 돌고 있어 양보합니다.'); }
                    return count;
                }
                if (yielded) { yielded = false; log('[거래대금 최고값 수집] 등록 종목 수집이 끝나 이어 받습니다.'); }
                const key = `${code}:${day}`;
                if (retryAt.get(key) > now()) continue;
                try {
                    const rows = await fetchRows(code, day);
                    if (!Array.isArray(rows)) { retryAt.set(key, now() + RETRY_MS); count.failed++; continue; }
                    // 행이 하나도 없으면(거래정지 · 일시적인 빈 응답) 세 번 확인한 뒤에야 0으로 남긴다. 0은 비교에서 빠질 뿐이라 잘못 남아도 값이 낮아지지는 않는다.
                    if (!rows.length && (empties.set(key, (empties.get(key) || 0) + 1).get(key) < 3)) { retryAt.set(key, now() + RETRY_MS); continue; }
                    minutes.setMaxima(day, code, minutes.maximaOf(rows)); count.saved++;
                } catch (error) {
                    retryAt.set(key, now() + RETRY_MS); count.failed++;
                    log(`[거래대금 최고값 수집] ${code} ${day} 실패: ${String(error.message).slice(0, 80)}`);
                }
            }
        }
        return count;
    }
    // 1분마다 불러도 되고, 앞의 한 바퀴가 끝나기 전에는 다시 시작하지 않는다.
    function tick({ force = false } = {}) {
        if (running || (!force && !inWindow())) return running || Promise.resolve(null);
        running = pass(force).then(count => { if (count.saved || count.failed) log(`[거래대금 최고값 수집] 저장 ${count.saved} · 실패 ${count.failed}`); return count; })
            .finally(() => { running = null; });
        return running;
    }
    return { tick, days };
}

module.exports = { createAmountMaxCollector, KEEP_DAYS };
