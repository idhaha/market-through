'use strict';
// 전고 돌파 표를 조회하지 않는 동안에도 분 기록을 이어 간다(사용자 지시 2026-12-29).
// 표를 열어 둔 때만 분 기록이 남으면 닫아 둔 시간이 비어, 그 사이 거래대금을 한 분에 몰거나(예전) 버려야 했다. 그래서 그날 표에서 본 종목
// (watchlist-minutes.js membersOn)과 멀티 차트에 직접 넣은 종목을 장중(08:00~20:00) 1분마다 ka10095 한 번(종목 100개까지)으로 받아 같은 분 기록에 남긴다.
//  - 새 분마다 한 번만, 이미 그 분에 기록이 있는 종목(표를 조회해 남겼거나 앞서 받은 것)은 부르지 않는다.
//  - 등록 종목(skipCodes)은 받지 않는다: 체결강도 수집(strength-service.js)이 매분 ka10095로 받는 같은 응답을 분 기록에 넘겨 준다(새 호출 없음).
//  - 숨긴 종목은 받지 않고, 오늘 거래가 없는 종목 · 어제 날짜 값은 기록하지 않는다(tradeState, quote-trade.js).
//  - 증권사 호출이 꺼진 PC(enabled=false)에서는 아무것도 하지 않는다.
const { tradeState } = require('./quote-trade');
const kst = t => new Date(t + 9 * 3600000);
const OPEN = 480, CLOSE = 1200;

function createMinuteRecorder({ minutes, fetchQuotes, extraCodes = () => [], hiddenCodes = () => [], skipCodes = () => [], openDate, enabled = () => true, now = Date.now, log = () => {} }) {
    let running = null, passes = 0, asked = 0, recordedTotal = 0;
    async function pass() {
        const at = kst(now()), day = at.toISOString().slice(0, 10), compact = day.replaceAll('-', '');
        const minute = at.getUTCHours() * 60 + at.getUTCMinutes();
        if (!(minute >= OPEN && minute <= CLOSE) || openDate(day) !== true) return { skipped: true, recorded: 0 };
        const hidden = new Set([...hiddenCodes(), ...skipCodes()]);
        const codes = [...new Set([...minutes.membersOn(compact), ...extraCodes()])].filter(code => /^[0-9A-Za-z]{6}$/.test(code) && !hidden.has(code) && !minutes.hasTick(compact, code, minute));
        let recorded = 0;
        for (let from = 0; from < codes.length; from += 100) {
            const rows = await fetchQuotes(codes.slice(from, from + 100));
            const ticks = (rows || []).filter(row => row.cur > 0 && tradeState({ dt: row.dt, today: compact }) !== 'stale')
                .map(row => ({ code: row.code, price: row.cur, high: row.high || null, low: row.low || null, qty: row.vol, amount: row.amount, strength: Number.isFinite(row.power) ? row.power : null }));
            // 호출이 끝난 시각의 분으로 남긴다(분이 바뀌었으면 그 분).
            const nowMinute = kst(now()).getUTCHours() * 60 + kst(now()).getUTCMinutes();
            recorded += minutes.recordTicks(compact, nowMinute, ticks);
        }
        // 10번(10분)마다 한 줄: 이 수집기가 부른 종목 수와 남긴 기록 수(등록 종목은 체결강도 수집이 넘겨 주므로 여기에 없다).
        passes++; asked += codes.length; recordedTotal += recorded;
        if (passes % 10 === 0) { log(`[분 기록 이어 받기] 최근 ${passes}분 누적: 부른 종목 ${asked} · 남긴 기록 ${recordedTotal}`); }
        return { skipped: false, recorded, asked: codes.length };
    }
    // 1분마다 불러도 되고, 앞의 한 번이 끝나기 전에는 다시 시작하지 않는다.
    function tick() {
        if (!enabled()) return Promise.resolve(null);
        if (running) return running;
        running = pass().catch(error => { log(`[분 기록 이어 받기] 실패: ${String(error.message).slice(0, 100)}`); return null; }).finally(() => { running = null; });
        return running;
    }
    return { tick };
}
module.exports = { createMinuteRecorder };
