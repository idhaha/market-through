'use strict';
// 전고 돌파 표의 날짜별 저장(2026-12-27): 거래일마다 그날 마지막으로 조회한 표를 파일 하나에 남기고, 최근 6개월치(125거래일)를 둔다(사용자 지시 2027-01-01, 이전 7일).
//   data/watchlist-snapshots/<YYYYMMDD>.json = { day, entries: { "<그룹>|<기간>|<ETF>": { savedAt, payload } } }
// 과거 날짜를 고르면 이 파일의 표를 그대로 보여 주고, 파일이 없는 날은 저장된 일봉으로 다시 계산한다(server.js).
const fs = require('node:fs');
const path = require('node:path');

const KEEP_DAYS = 125;
const DAY = /^\d{8}$/;

function createWatchlistSnapshots({ directory, keep = KEEP_DAYS, now = Date.now, log = () => {} }) {
    const fileOf = day => path.join(directory, `${day}.json`);
    function load(day) {
        try { const value = JSON.parse(fs.readFileSync(fileOf(day), 'utf8')); return value && typeof value.entries === 'object' ? value : null; }
        catch (error) { if (error.code !== 'ENOENT') log(`[Warning] 전고 돌파 저장본 읽기 실패 ${day}: ${error.message}`); return null; }
    }
    const days = () => { try { return fs.readdirSync(directory).map(name => /^(\d{8})\.json$/.exec(name)?.[1]).filter(Boolean).sort(); } catch { return []; } };
    function prune() {
        const all = days();
        for (const day of all.slice(0, Math.max(0, all.length - keep))) { try { fs.unlinkSync(fileOf(day)); } catch (error) { log(`[Warning] 전고 돌파 저장본 삭제 실패 ${day}: ${error.message}`); } }
    }
    function save(day, key, payload) {
        if (!DAY.test(day)) return false;
        try {
            const value = load(day) || { day, entries: {} };
            value.entries[key] = { savedAt: new Date(now()).toISOString(), payload };
            fs.mkdirSync(directory, { recursive: true });
            const temporary = `${fileOf(day)}.${process.pid}.tmp`;
            fs.writeFileSync(temporary, JSON.stringify(value)); fs.renameSync(temporary, fileOf(day));
            prune();
            return true;
        } catch (error) { log(`[Warning] 전고 돌파 저장본 쓰기 실패 ${day}: ${error.message}`); return false; }
    }
    function read(day, key) { return DAY.test(day) ? load(day)?.entries?.[key] || null : null; }
    return { save, read, days, prune };
}

module.exports = { createWatchlistSnapshots, KEEP_DAYS };
