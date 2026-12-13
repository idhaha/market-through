'use strict';
// 새로 등록한 종목의 프로그램 분봉 채우기(2026-12-13 사용자 결정, docs/STOCK_SUPPLY_ROTATION_POLICY.md).
// - 종목 분봉 수급의 원천은 한투(data/kis-supply) 한 곳이 원칙이고, 이것은 '새로 등록하는 시점에만'의 예외다.
//   한투(H0UNPGM0 · FHPPG04650101)는 등록 뒤의 값이나 마지막 30건만 주어 등록 전 분을 채울 수 없다.
// - LS t1637(1분) 한 번이면 가장 최근 거래일의 08:00~20:00이 모두 온다. 날짜를 지정해도 가장 최근 거래일만 주므로
//   그 앞의 날은 채우지 못한다(2026-12-13 시험). 외국인 · 기관은 채우지 않는다.
// - LS의 분 표시는 한투보다 1분 뒤라 1분 당겨 저장한다(삼성전자 12/11 비교: 차이 95%가 하루 폭의 0.34% 이내, 마지막 값 일치).
// - 이미 프로그램 값이 있는 분(한투가 받은 분)은 덮어쓰지 않는다.
const { quantity, timestamp } = require('./supply-service');
const { dayKey } = require('./supply-store');

const URL = 'https://openapi.ls-sec.co.kr:8080/stock/program';
const ATTEMPTS = 3, GAP_MS = 1100; // t1637은 초당 1회
const kstMinute = t => { const d = new Date(t + 9 * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };

function createProgramBackfill({ store, http, getToken, enabled = () => true, now = Date.now,
    pause = ms => new Promise(resolve => setTimeout(resolve, ms)), log = message => console.warn(message) }) {
    let queue = Promise.resolve();
    async function request(code) {
        const response = await http.post(URL, { t1637InBlock: { gubun1: '0', gubun2: '0', shcode: code, date: dayKey(now()).replaceAll('-', ''), time: '', cts_idx: 9999, exchgubun: 'U' } }, {
            headers: { authorization: `Bearer ${await getToken()}`, 'Content-Type': 'application/json; charset=UTF-8', tr_cd: 't1637', tr_cont: 'N', tr_cont_key: '' }, timeout: 10000
        });
        const rows = response.data?.t1637OutBlock1;
        if (!Array.isArray(rows)) throw new Error('LS t1637 응답 형식 오류 ' + String(response.data?.rsp_cd || ''));
        return rows;
    }
    // 빈 분만 채우고 채운 분 수를 돌려준다. 날짜는 요청값이 아니라 응답의 날짜를 쓴다(휴장일 · 장 시작 전에는 직전 거래일이 온다).
    function fill(code, rows) {
        const at = now(), oldest = dayKey(at - 14 * 86400000), newest = dayKey(at), days = new Map(), points = [];
        for (const row of rows) {
            const date = String(row.date || ''), time = String(row.time || ''), value = quantity(row.svolume);
            const source = timestamp(date, time);
            if (!Number.isFinite(source) || value === null) continue;
            const t = Math.floor(source / 60000) * 60000 - 60000, day = dayKey(t), minute = kstMinute(t);
            if (t > at || day < oldest || day > newest || minute < 480 || minute > 1200) continue;
            if (!days.has(day)) days.set(day, new Set(store.points(code, day).filter(point => Number.isSafeInteger(point.program)).map(point => point.t)));
            if (days.get(day).has(t)) continue;
            days.get(day).add(t);
            points.push({ t, program: value, program_at: Math.min(source, at) });
        }
        if (points.length) store.mergeMany(code, points);
        return points.length;
    }
    async function one(code) {
        for (let attempt = 1; ; attempt++) {
            try {
                const filled = fill(code, await request(code));
                log(`[프로그램 채우기] ${code} LS t1637에서 ${filled}분 저장`);
                return;
            } catch (error) {
                if (attempt >= ATTEMPTS) return log(`[프로그램 채우기] ${code} 실패: ${String(error.message).slice(0, 80)}`);
                await pause(1500 * attempt);
            }
        }
    }
    // 새로 등록한 종목들을 차례로 채운다. 돌려주는 Promise는 지금까지 넣은 종목이 끝나면 풀린다.
    function add(codes) {
        if (!enabled()) return queue;
        for (const code of codes) queue = queue.then(() => one(code)).then(() => pause(GAP_MS)).catch(error => log('[프로그램 채우기] ' + error.message));
        return queue;
    }
    return { add };
}
module.exports = { createProgramBackfill };
