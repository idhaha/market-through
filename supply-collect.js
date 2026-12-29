'use strict';
// 등록 종목(최대 80)의 쏠림율 원본(키움 1분봉)과 체결강도 분봉을 화면을 열지 않아도 날마다 저장한다
// (2026-12-07 사용자 요청, docs/STOCK_SUPPLY_ROTATION_POLICY.md). 저장 기한은 supply-prune.js가 종목수급과 같게 정리한다.
// - 쏠림율: 계산값은 저장하지 않고 원본만 둔다. 00:10~07:50에 보관 기간(7거래일) 안의 지난날 종목(<code>_AL) · 업종 지수 1분봉을
//   새 날부터 받는다(키움 저장소는 끝난 날만 저장한다). 2026-12-08 전에는 직전 거래일만 받아 새로 등록한 종목의 지난날이 비었다.
// - 체결강도: 키움 ka10046이 가장 최근 거래일의 분 자료만 주므로 그날 밤 20:05~다음 거래일 08:00에 채운다.
//   휴장일에는 낮에도 이어 받는다. 80종목 × 약 12건(ka10046 연속조회 + ka10047 날짜 확인) = 약 1,000건, 1초 간격이다.
// - 일봉(2026-12-09): 멀티 트래킹 이평선용 직전 거래일까지의 일봉을 공용 일봉 저장소에 채운다. 저장소에 있으면 부르지 않고,
//   없을 때만 받는다(등록 1분 안, 새 거래일이 된 밤 00:10 뒤). 위 두 작업이 도는 동안은 기다렸다가 부른다.
// - 이미 있는 파일은 건너뛰므로 서버가 다시 시작해도 남은 종목부터 이어 받는다. 계속 저장 종목을 먼저 받는다.
const kst = t => new Date(t + 9 * 3600000);
const dayKey = t => kst(t).toISOString().slice(0, 10);
const minuteOfDay = t => kst(t).getUTCHours() * 60 + kst(t).getUTCMinutes();
const weekend = day => [0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay());
const { retentionStart } = require('./supply-prune');
const MAX_ATTEMPTS = 3;                 // 키움 분봉: 지난날을 다시 받을 수 있어 그날 밤은 세 번까지만
const STRENGTH_RETRY_MS = 10 * 60000;   // 체결강도: 그날 밤을 놓치면 못 받으므로 횟수 제한 없이 10분 뒤 다시

function createSupplyCollector({ stocks, strength, candles, daily = null, openDate, now = Date.now, log = () => {} }) {
    const done = new Set(), attempts = new Map(), retryAt = new Map();
    const running = { candles: null, strength: null, daily: null };

    const candleWindow = () => { const m = minuteOfDay(now()); return m >= 10 && m < 470; };
    const strengthWindow = () => { const m = minuteOfDay(now()); return m < 480 || m >= 1205 || openDate(dayKey(now())) === false; };
    // 일봉(멀티 트래킹 이평선, 2026-12-09): 종목을 등록하면 1분 안에, 그 뒤에는 날마다 한 번. 장 시작 무렵(07:50~09:10)은 피한다. 새 거래일이 된 직후(00:01)부터 받아 자정 뒤 빈 구간을 줄인다(2026-12-09).
    const dailyWindow = () => { const m = minuteOfDay(now()); return m >= 1 && !(m >= 470 && m < 550); };
    function previousTradingDay() {
        for (let i = 1; i <= 14; i++) {
            const day = dayKey(now() - i * 86400000), open = openDate(day);
            if (open === true || open !== false && !weekend(day)) return day;
        }
        return null;
    }
    // 받을 지난날(새 날부터): 정리(supply-prune.js)가 남기는 범위와 같다. 달력을 몰라 범위를 못 정하면 직전 거래일만.
    function candleDays() {
        const today = dayKey(now()), start = retentionStart({ today, openDate }), previous = previousTradingDay();
        const out = previous ? [previous] : [];
        if (!start) return out;
        for (let i = 1; i <= 30; i++) {
            const day = dayKey(now() - i * 86400000);
            if (day < start) break;
            if (openDate(day) === true && !out.includes(day)) out.push(day);
        }
        return out;
    }
    const ordered = () => [...stocks()].sort((a, b) => Number(!!b.keep) - Number(!!a.keep));

    // 한 종류를 종목 차례로 한 바퀴 돈다. 시간대를 벗어나면 멈추고 다음 점검에서 이어 간다.
    async function pass(kind, label, day, open, one) {
        const count = { saved: 0, failed: 0 };
        for (const stock of ordered()) {
            if (!open()) break;
            const key = `${kind}:${stock.code}:${day}`;
            if (done.has(key) || retryAt.get(key) > now()) continue;
            let result;
            try { result = await one(stock.code, day); }
            catch (error) { result = 'failed'; log(`[${label} 수집] ${stock.code} ${day} 실패: ${String(error.message).slice(0, 80)}`); }
            if (result === 'aborted') break;
            if (result === 'saved') count.saved++;
            if (result === 'failed') {
                count.failed++;
                if (kind === 'strength') { retryAt.set(key, now() + STRENGTH_RETRY_MS); continue; }
                attempts.set(key, (attempts.get(key) || 0) + 1);
                if (attempts.get(key) < MAX_ATTEMPTS) continue;
            }
            done.add(key); // 저장함 · 이미 있음 · 그날 자료 없음(거래정지 등) · 키움 3번 실패
        }
        if (count.saved || count.failed) log(`[${label} 수집] ${day} 저장 ${count.saved}종목 · 실패 ${count.failed}건`);
        if (done.size > 2000) done.clear();
        if (attempts.size > 2000) attempts.clear();
        if (retryAt.size > 2000) retryAt.clear();
        return count;
    }
    function once(kind, job) {
        if (!running[kind]) running[kind] = job().finally(() => { running[kind] = null; });
        return running[kind];
    }
    // 1분마다 부른다. 돌려주는 Promise는 이번에 시작했거나 돌고 있는 작업이 끝나면 풀린다.
    function tick() {
        const jobs = [];
        if (candleWindow()) {
            const days = candleDays();
            if (days.length) jobs.push(once('candles', async () => {
                for (const day of days) { if (!candleWindow()) break; await pass('candles', '쏠림율 분봉', day.replaceAll('-', ''), candleWindow, candles); }
            }));
        }
        if (strengthWindow()) {
            const day = strength.sessionDay();
            // 거래일로 확인된 날만 받는다(달력을 모르면 휴장일 날짜로 직전 값을 저장할 수 있다).
            if (openDate(day) === true) {
                const open = () => strengthWindow() && strength.sessionDay() === day;
                jobs.push(once('strength', () => pass('strength', '체결강도', day, open, (code, d) => strength.collect(code, d, () => !open()))));
            }
        }
        if (daily && dailyWindow()) {
            const previous = previousTradingDay();
            const open = () => dailyWindow() && previousTradingDay() === previous;
            // 분봉 · 체결강도 수집과 겹치지 않게, 그쪽이 도는 동안에는 기다렸다가 한 종목씩 받는다.
            const one = async (code, day) => {
                while (running.candles || running.strength) await Promise.allSettled([running.candles, running.strength]);
                return open() ? daily(code, day) : 'aborted';
            };
            if (previous) jobs.push(once('daily', () => pass('daily', '일봉', previous.replaceAll('-', ''), open, one)));
        }
        return Promise.all(jobs);
    }
    // 어느 수집이든 돌고 있으면 true(거래대금 최고값 수집이 이 동안 양보한다).
    return { tick, busy: () => Object.values(running).some(Boolean) };
}
module.exports = { createSupplyCollector };
