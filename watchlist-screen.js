'use strict';
// 관심종목 카드의 조건 판정(2026-12-23). 선택한 관심그룹의 종목 중
//   1) 5일선 > 10일선 > 20일선(정배열)이고
//   2) 오늘(또는 직전 거래일) 고가가 직전 N거래일의 최고 고가를 넘은(N일 신고가) 종목만 남긴다. N: 2 · 3 · 4 · 5 · 10 · 20 · 60 · 120 · 240(2 · 3 · 4일은 2026-12-29 추가).
// 일봉은 다른 화면(이평 · 멀티 트래킹 · 쏠림율)이 쓰는 키움 일봉 저장소(kiwoom-daily-store)에서 읽는다. 같은 키(종목코드_AL · 수정주가)와
// 어제까지(base_dt)로 불러야 저장 파일에서 답한다. 종목마다 하루 한 번만 키움 ka10081을 부르고, 한 번에 600봉이 와서 N(최대 240)이 달라도 호출 수는 같다.
// 오늘 봉은 이미 관심종목이 받는 ka10095(통합)의 현재가 · 고가로 만든다. 일봉 호출을 더하지 않는다.
const { tradeState } = require('./quote-trade');
const URL = 'https://api.kiwoom.com/api/dostk/chart';
const DAY_OPTIONS = [2, 3, 4, 5, 10, 20, 60, 120, 240];
const DEFAULT_DAYS = 10;
const KEEP_BARS = 300; // 240일 + 20일선 여유. 한 번에 받는 600봉 중 최근 것만 메모리에 둔다.

const parseDays = value => { const days = Number(value); return DAY_OPTIONS.includes(days) ? days : DEFAULT_DAYS; };
const number = value => { const n = Math.abs(Number(String(value ?? '').replace(/[,+\s]/g, ''))); return Number.isFinite(n) ? n : 0; };
const kstDay = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10).replaceAll('-', '');
const shiftDay = (ymd, days) => kstDay(Date.parse(`${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}T00:00:00+09:00`) + days * 86400000);
const average = (bars, count) => bars.slice(-count).reduce((sum, bar) => sum + bar.close, 0) / count;

// bars: 오래된 날 → 최근 날 [{ close, high, vol }]. live: 오늘 시세 { close, high, vol, dt? } | null. today: 'YYYYMMDD'(live.dt가 오늘인지 볼 때).
// liveSession: true = 오늘이 거래일이고 현물 장이 열린 뒤(오늘 봉을 붙인다) · false = 휴장일 또는 장 시작 전(저장된 마지막 날이 가장 최근 봉)
//              · null = 달력을 모름(저장된 마지막 날과 종가 · 거래량이 같으면 같은 날로 보고 붙이지 않는다).
// 일봉 양봉(2026-12-30 사용자 지시): 감시 만족 조건의 하나. 종가가 시가보다 낮지 않아야 한다(양봉 · 보합은 통과, 음봉만 제외).
// 시가를 모르는 봉(0 · 없음)은 판정할 수 없어 막지 않는다(키움 ka10095 · ka10081 응답에는 open_pric가 있다).
const isBullish = (open, close) => open > 0 && close > 0 ? close >= open : true;

function evaluate({ bars, live, days, liveSession, today }) {
    const list = (Array.isArray(bars) ? bars : []).slice();
    const last = list.at(-1);
    const liveOk = live && live.close > 0;
    if (liveSession === true && !liveOk) return { pass: false, reason: 'no-live' };
    // 장이 열렸는데 오늘 거래가 아직 없는 종목(거래량 0 · 어제 날짜, 장 시작 직후 · 거래정지)은 오늘 봉이 없다. 어제 봉을 오늘 값처럼 판정하면 어제 전고 돌파 종목이 표에 남는다(2026-12-28).
    // 거래 여부는 quote-trade.js 한 곳에서 가린다. 거래량 항목이 아예 없는 값('unknown')은 예전처럼 거래된 것으로 본다.
    const trade = liveOk ? tradeState({ volume: live.vol, dt: live.dt, today }) : 'unknown';
    if (liveSession === true && (trade === 'stale' || trade === 'untraded')) return { pass: false, reason: 'no-live' };
    if (liveOk) {
        const same = last && last.close === live.close && live.vol != null && last.vol === live.vol;
        const traded = trade !== 'untraded';
        if ((liveSession === true && traded) || (liveSession === null && !same)) list.push({ close: live.close, high: Math.max(live.high || 0, live.close), vol: live.vol, open: live.open > 0 ? live.open : 0 });
    }
    if (list.length < 20) return { pass: false, reason: 'short', bars: list.length };
    const ma5 = average(list, 5), ma10 = average(list, 10), ma20 = average(list, 20);
    const aligned = ma5 > ma10 && ma10 > ma20;
    const current = list.at(-1), prior = list.slice(Math.max(0, list.length - 1 - days), -1);
    const priorHigh = prior.length ? Math.max(...prior.map(bar => bar.high)) : null;
    const newHigh = priorHigh != null && current.high > priorHigh;
    const bullish = isBullish(current.open, current.close);
    return { pass: aligned && newHigh && bullish, aligned, newHigh, bullish, ma5, ma10, ma20, high: current.high, prior_high: priorHigh, bars: list.length };
}

// 과거 날짜(2026-12-27): 그날 봉(day, YYYYMMDD)과 그 앞 봉들을 나눈다. 그날 봉이 없으면 null(휴장일 · 상장 전 · 저장된 일봉이 모자람).
function atDay(bars, day) {
    const list = Array.isArray(bars) ? bars : [], index = list.findIndex(bar => bar.dt === day);
    return index < 0 ? null : { before: list.slice(0, index), bar: list[index], prev: index > 0 ? list[index - 1] : null };
}

// 종목 일봉(어제까지)을 종목당 하루 한 번만 받아 메모리에 둔다. 그날의 두 번째 조회부터는 호출이 없다.
function createWatchlistScreen({ http, now = Date.now, log = () => {}, concurrency = 3, gapMs = 60, waitMs = 10000, retryMs = 60000 } = {}) {
    const cache = new Map();   // 종목코드 → { day, bars } | { day, failedAt }
    const running = new Map(); // 종목코드 → Promise
    const queue = [];
    let active = 0;
    const stats = { network: 0, stored: 0, failed: 0 };
    const pump = () => { while (active < concurrency && queue.length) { const job = queue.shift(); active++; job().finally(() => { active--; pump(); }); } };

    function fetchOne(code, token) {
        if (running.has(code)) return running.get(code);
        const promise = new Promise(resolve => {
            queue.push(async () => {
                const today = kstDay(now());
                let stored = false;
                try {
                    const response = await http.post(URL, { stk_cd: `${code}_AL`, upd_stkpc_tp: '1', base_dt: shiftDay(today, -1) },
                        { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'api-id': 'ka10081', 'cont-yn': 'N', 'next-key': '' }, timeout: 10000 });
                    stored = response?.stored === true;
                    if (Number(response?.data?.return_code ?? 0) !== 0) throw new Error(response?.data?.return_msg || '일봉 조회 실패');
                    const list = response?.data?.stk_dt_pole_chart_qry;
                    if (!Array.isArray(list)) throw new Error('일봉 응답 형식 오류');
                    const bars = list.map(row => ({ dt: String(row.dt || ''), close: number(row.cur_prc), high: number(row.high_pric), open: number(row.open_pric), vol: number(row.trde_qty), amt: number(row.trde_prica) }))
                        .filter(bar => /^\d{8}$/.test(bar.dt) && bar.dt < today && bar.close > 0)
                        .map(bar => ({ ...bar, high: bar.high > 0 ? Math.max(bar.high, bar.close) : bar.close }))
                        .sort((a, b) => a.dt.localeCompare(b.dt)).slice(-KEEP_BARS);
                    cache.set(code, { day: today, bars });
                    stats[stored ? 'stored' : 'network']++;
                } catch (error) {
                    cache.set(code, { day: today, failedAt: now() });
                    stats.failed++;
                    log(`[Warning] 관심종목 일봉(ka10081) 조회 실패 ${code}: ${error.message}`);
                } finally {
                    running.delete(code);
                    if (!stored && gapMs) await new Promise(done => setTimeout(done, gapMs)); // 키움을 부른 뒤에만 쉰다(저장 파일에서 답한 종목은 기다리지 않는다)
                    resolve();
                }
            });
            pump();
        });
        running.set(code, promise);
        return promise;
    }

    // 반환: { bars: Map(코드 → 일봉), pending: 아직 못 받은 종목 수, network, stored, failed(이번 조회에서 늘어난 호출 수) }
    async function read(codes, token) {
        const today = kstDay(now()), before = { ...stats }, wanted = [...new Set(codes)];
        const jobs = [];
        for (const code of wanted) {
            const entry = cache.get(code);
            if (entry?.day === today && entry.bars) continue;
            if (entry?.day === today && entry.failedAt && now() - entry.failedAt < retryMs) continue;
            jobs.push(fetchOne(code, token));
        }
        if (jobs.length) {
            let timer;
            await Promise.race([Promise.all(jobs), new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
            clearTimeout(timer);
        }
        const bars = new Map();
        for (const code of wanted) { const entry = cache.get(code); if (entry?.day === today && entry.bars) bars.set(code, entry.bars); }
        return { bars, pending: wanted.length - bars.size, network: stats.network - before.network, stored: stats.stored - before.stored, failed: stats.failed - before.failed };
    }
    return { read, evaluate, parseDays, atDay, isBullish };
}

module.exports = { createWatchlistScreen, evaluate, parseDays, atDay, isBullish, DAY_OPTIONS, DEFAULT_DAYS };
