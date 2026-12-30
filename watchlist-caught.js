'use strict';
// 전고 돌파 표에서 오늘 한 번이라도 잡힌 종목의 기억(2026-12-30, 사용자 지시): 서버를 껐다 켜도 그날 잡힌 종목을 표에 계속 보여 주기 위한 저장이다.
//   data/watchlist-caught/<YYYYMMDD>.json = { day, entries: { "<표 조건 키>": { "<종목코드>": { at: 처음 잡힌 시각(ms), item: 마지막으로 통과했을 때의 표 한 줄 } } } }
// 그날 하루치만 둔다(다음 거래일 첫 기록 때 이전 날 파일을 지운다). 증권사 호출은 없다.
const fs = require('node:fs');
const path = require('node:path');

const DAY = /^\d{8}$/;
const REWRITE_MS = 60000; // 새 종목이 없을 때 최신 표 줄을 파일에 다시 쓰는 간격(조회마다 쓰지 않는다)

function createWatchlistCaught({ directory, now = Date.now, log = () => {} }) {
    const fileOf = day => path.join(directory, `${day}.json`);
    let cache = null; // { day, value, dirty, wroteAt }
    function load(day) {
        if (cache?.day === day) return cache;
        let value = null;
        try { const parsed = JSON.parse(fs.readFileSync(fileOf(day), 'utf8')); if (parsed && typeof parsed.entries === 'object') value = parsed; }
        catch (error) { if (error.code !== 'ENOENT') log(`[Warning] 전고 돌파 오늘 잡힌 종목 읽기 실패 ${day}: ${error.message}`); }
        cache = { day, value: value || { day, entries: {} }, dirty: false, wroteAt: 0 };
        return cache;
    }
    function write(state) {
        try {
            fs.mkdirSync(directory, { recursive: true });
            const temporary = `${fileOf(state.day)}.${process.pid}.tmp`;
            fs.writeFileSync(temporary, JSON.stringify(state.value)); fs.renameSync(temporary, fileOf(state.day));
            state.dirty = false; state.wroteAt = now();
            for (const name of fs.readdirSync(directory)) { const old = /^(\d{8})\.json$/.exec(name)?.[1]; if (old && old < state.day) { try { fs.unlinkSync(path.join(directory, name)); } catch { /* 지우지 못해도 다음에 다시 */ } } }
        } catch (error) { log(`[Warning] 전고 돌파 오늘 잡힌 종목 쓰기 실패 ${state.day}: ${error.message}`); }
    }
    // entries: [{ code, at(ms, 없으면 지금), item }] — 지금 조건을 통과한 종목. 처음 보는 종목은 파일에 바로 쓰고, 이미 있는 종목은 시각을 그대로 두고 줄만 갈아 끼운다.
    function record(day, key, entries) {
        if (!DAY.test(day) || !Array.isArray(entries) || !entries.length) return false;
        const state = load(day), bucket = state.value.entries[key] || (state.value.entries[key] = {});
        let added = false;
        for (const { code, at, item } of entries) {
            if (!code || !item) continue;
            if (!bucket[code]) { bucket[code] = { at: Number.isFinite(at) ? at : now(), item }; added = true; }
            else { bucket[code].item = item; state.dirty = true; }
        }
        if (added || (state.dirty && now() - state.wroteAt >= REWRITE_MS)) write(state);
        return added;
    }
    function read(day, key) { return DAY.test(day) ? { ...(load(day).value.entries[key] || {}) } : {}; }
    return { record, read };
}

module.exports = { createWatchlistCaught };
