'use strict';
// 종목수급 · 종목선물수급 · 쏠림율 원본 · 체결강도 7거래일 순환 정리 (2026-12-07, docs/STOCK_SUPPLY_ROTATION_POLICY.md).
// 거래일 07:00에 하루 한 번: 오늘(거래일이면 오늘 포함)부터 거꾸로 7거래일 밖의 종목별 분 파일만 지운다.
// - 계속 저장 종목(등록 목록 · 보관 목록의 keep)은 지우지 않는다. 계속 저장 종목을 등록에서 빼도 기록은 그대로 남는다.
// - 달력을 모르는 날(openDate가 null)이 걸리면 아무것도 지우지 않는다.
// - 지우는 곳: data/kis-supply/<종목>/<날짜>.json(.gz), data/ls-stock-futures/<종목>/<날짜>.json,
//   data/ls-stock-futures/candles/<종목>/<날짜>.json.gz, data/kiwoom-strength/<종목>/<날짜>.json.gz(체결강도),
//   data/kiwoom-minute/<종목>_AL/<날짜>.json.gz(쏠림율 · 가격 캔들 원본). data/ls-turnover/<종목>/<날짜>.json(.gz)(쏠림율 LS 거래대금).
//   시장 자료(kiwoom-minute 001 · 101, ls-turnover KOSPI0 · KOSDAQ)와 일봉은 건드리지 않는다. 그래서 종목 폴더는 숫자로 시작하는 코드만 본다.
const fs = require('node:fs');
const path = require('node:path');

// 보관(사용자 지시 2027-01-01): 7일 저장 대신 1년(250거래일). retentionStart의 기본 7거래일은 밤 수집 · 미리 받기가 지난날을 받아 오는 범위로 그대로 쓴다
// (보관만 늘리고 증권사 호출은 늘리지 않는다).
const STORE_DAYS = 250;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.json(\.gz)?$/;
const dayKey = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
const addDays = (day, n) => dayKey(Date.parse(day + 'T00:00:00+09:00') + n * 86400000);

// 오늘부터 거꾸로 거래일 keepDays개를 세어 가장 오래된 날짜를 돌려준다(그 날짜부터 남긴다). 달력을 모르면 null.
function retentionStart({ today, openDate, keepDays = 7, maxLookback = keepDays * 2 + 45 }) {
    let counted = 0, day = today;
    for (let i = 0; i < maxLookback; i++) {
        const open = openDate(day);
        if (open === null || open === undefined) return null;
        if (open === true && ++counted === keepDays) return day;
        day = addDays(day, -1);
    }
    return null;
}

function pruneSupplyFiles({ dataDirectory, stocks = [], openDate, now = Date.now, keepDays = STORE_DAYS, log = () => {}, dryRun = false }) {
    const today = dayKey(now()), start = retentionStart({ today, openDate, keepDays });
    if (!start) { log('[수급 정리] 거래일 달력을 몰라 정리를 건너뜁니다.'); return { skipped: true, removed: [] }; }
    const keep = new Set(stocks.filter(stock => stock.keep).map(stock => stock.code));
    const removed = [];
    const CODE_DIR = /^(\d[0-9A-Za-z]{5})$/; // ls-turnover의 시장 폴더 KOSPI0 · KOSDAQ도 6글자라 숫자 시작으로 가른다
    const targets = [['kis-supply', CODE_DIR], ['ls-stock-futures', CODE_DIR], ['ls-stock-futures/candles', CODE_DIR], ['kiwoom-strength', CODE_DIR], ['kiwoom-minute', /^(\d[0-9A-Za-z]{5})_AL$/], ['ls-turnover', CODE_DIR]];
    for (const [label, pattern] of targets) {
        const root = path.join(dataDirectory, label);
        let names;
        try { names = fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && pattern.test(entry.name)).map(entry => entry.name); }
        catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        for (const folder of names) {
            if (keep.has(pattern.exec(folder)[1])) continue;
            const directory = path.join(root, folder);
            for (const name of fs.readdirSync(directory)) {
                const match = DAY_FILE.exec(name);
                if (!match || match[1] >= start) continue;
                if (!dryRun) fs.unlinkSync(path.join(directory, name));
                removed.push(`${label}/${folder}/${name}`);
            }
        }
    }
    if (removed.length) log(`[수급 정리] ${start} 이전 ${removed.length}개 파일${dryRun ? ' (시험 · 지우지 않음)' : ''}을 정리했습니다.`);
    return { skipped: false, start, removed };
}

// 매일 07:00(한국시간) 이후 처음 도는 점검에서 한 번만 정리한다. 거래일이 아니어도 한 번 돌지만(오늘 포함 7거래일 기준) 지우는 범위는 같다.
function createSupplyPruner({ run, now = Date.now, markerFile, log = () => {} }) {
    let lastDay = '';
    try { lastDay = JSON.parse(fs.readFileSync(markerFile, 'utf8')).day || ''; } catch {}
    return function check() {
        const t = now(), clock = new Date(t + 9 * 3600000), minute = clock.getUTCHours() * 60 + clock.getUTCMinutes(), today = dayKey(t);
        if (minute < 420 || lastDay === today) return null;
        let result;
        try { result = run(); } catch (error) { log('[수급 정리] 실패: ' + error.message); return null; }
        if (result?.skipped) return result; // 달력을 모르면 다음 점검에서 다시 시도한다
        lastDay = today;
        try { fs.mkdirSync(path.dirname(markerFile), { recursive: true }); fs.writeFileSync(markerFile, JSON.stringify({ day: today, removed: result?.removed?.length || 0 })); } catch {}
        return result;
    };
}
module.exports = { STORE_DAYS, pruneSupplyFiles, retentionStart, createSupplyPruner };
