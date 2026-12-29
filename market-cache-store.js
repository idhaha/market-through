'use strict';
// 시장구분 캐시(server.js marketCache) 저장(2026-12-29): 종목 시장구분(ka10100)은 거의 안 바뀌어서 파일에 남겨 두고
// 서버를 다시 켜도 다시 묻지 않는다. 항목마다 처음 본 날짜(at)를 같이 저장하고, 90일이 지난 항목은 읽을 때 버려 한 번 다시 묻는다.
// - 저장 대상: code가 비어 있지 않은 항목. type '?'는 조회 실패가 아니라 ETF 등 제외 대상으로 확인된 종목이라 code와 같이 저장한다.
// - 대입이 여러 곳이라 주기적으로(기본 30초) 변경을 비교해, 달라졌을 때만 임시 파일에 쓰고 이름을 바꿔 저장한다.
const fs = require('node:fs');
const path = require('node:path');

const MAX_AGE_DAYS = 90;
// 종목 코드 모양(6~7자리 영숫자). 'BLANK' 같은 자리 표시는 시장구분을 물어도 소용이 없다.
const isStockCode = code => /^[0-9A-Za-z]{6,7}$/.test(String(code ?? '')) && String(code).toUpperCase() !== 'BLANK';
const kstDay = ms => new Date(ms + 9 * 3600000).toISOString().slice(0, 10).replaceAll('-', '');

function createMarketCacheStore({ file, cache, now = Date.now, log = () => {}, intervalMs = 30000, setTimer = setInterval } = {}) {
    const seenAt = new Map(); // 코드 → 처음 본 날짜 YYYYMMDD
    let lastWritten = '';
    function load() {
        let loaded = 0, dropped = 0;
        try {
            const raw = fs.readFileSync(file, 'utf8'), saved = JSON.parse(raw);
            lastWritten = raw;
            const limit = kstDay(now() - MAX_AGE_DAYS * 86400000);
            for (const [code, item] of Object.entries(saved.items || {})) {
                if (!isStockCode(code) || item?.code == null || String(item.code) === '') { dropped++; continue; }
                if (String(item.at || '') < limit) { dropped++; continue; }
                if (!cache[code]) { cache[code] = { type: item.type, code: String(item.code), ...(item.name ? { name: item.name } : {}) }; loaded++; }
                seenAt.set(code, String(item.at));
            }
            log(`[시장구분 저장] 파일에서 ${loaded}종목 읽음(버린 항목 ${dropped})`);
        } catch (error) {
            if (error.code !== 'ENOENT') log(`[Warning] 시장구분 저장 파일을 읽지 못해 빈 상태로 시작: ${error.message}`);
        }
        return loaded;
    }
    function serialize() {
        const items = {};
        for (const code of Object.keys(cache).sort()) {
            const entry = cache[code];
            if (!isStockCode(code) || entry?.code == null || String(entry.code) === '') continue;
            if (!seenAt.has(code)) seenAt.set(code, kstDay(now()));
            items[code] = { type: entry.type, code: String(entry.code), ...(entry.name ? { name: entry.name } : {}), at: seenAt.get(code) };
        }
        return JSON.stringify({ version: 1, items });
    }
    function save() {
        const text = serialize();
        if (text === lastWritten) return false;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file + '.tmp', text);
            fs.renameSync(file + '.tmp', file);
            lastWritten = text;
            return true;
        } catch (error) { log(`[Warning] 시장구분 저장 실패: ${error.message}`); return false; }
    }
    function start() { const timer = setTimer(save, intervalMs); timer?.unref?.(); return timer; }
    return { load, save, start };
}

module.exports = { createMarketCacheStore, isStockCode };
