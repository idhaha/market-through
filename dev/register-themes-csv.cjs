'use strict';
// 테마 CSV의 종목명을 종목코드로 바꿔 종목수급 등록 목록(data/supply/watchlist.json)에 일괄 등록하는 일회성 스크립트(2026-12-07).
// 사용: node dev/register-themes-csv.cjs <csv 경로>            → 시험 실행(파일을 바꾸지 않고 결과만 출력)
//       node dev/register-themes-csv.cjs <csv 경로> --apply   → watchlist.json에 합쳐 저장(서버는 파일을 매번 읽으므로 켜 둔 채 실행할 수 있다. 같은 때 화면에서 저장하지 않는다)
// CSV: 첫 줄은 "테마,종목명"이고, 테마 칸이 따옴표로 묶인 쉼표 목록이어도 된다. 빈 줄(",")은 건너뛴다.
// 이름 → 코드는 한투 공개 종목 마스터(kospi_code.mst · kosdaq_code.mst, 서버가 받는 것과 같은 파일)의 종목명과 정확히 한 종목이 맞을 때만 정한다.
// 못 찾았거나 이름이 겹치면 목록으로 보여 줄 뿐 등록하지 않는다. 등록은 계속 저장 없이 한다. 이 스크립트는 증권사 API를 부르지 않는다.
const fs = require('node:fs'), path = require('node:path'), axios = require('axios');
const { readMasterZip } = require('../lendable-stocks');
const { MAX_STOCKS } = require('../supply-limits');
const normalize = text => String(text).replace(/\s+/g, '').toUpperCase();
const file = process.argv[2], apply = process.argv.includes('--apply');
if (!file || !fs.existsSync(file)) { console.error('사용: node dev/register-themes-csv.cjs <csv 경로> [--apply]'); process.exit(2); }

// "a,b,c",이름 형태를 처리하는 한 줄 분해(따옴표 안의 쉼표는 구분자가 아니다).
function splitLine(line) {
    const cells = []; let cell = '', quoted = false;
    for (const ch of line) {
        if (ch === '"') quoted = !quoted;
        else if (ch === ',' && !quoted) { cells.push(cell); cell = ''; }
        else cell += ch;
    }
    cells.push(cell); return cells;
}
function namesOf(csv) {
    const found = new Map();
    csv.replace(/^﻿/, '').split(/\r?\n/).slice(1).forEach(line => {
        const [theme = '', name = ''] = splitLine(line).map(cell => cell.trim());
        if (!name) return;
        const key = normalize(name), item = found.get(key) || { name, themes: new Set() };
        theme.split(',').map(part => part.trim()).filter(Boolean).forEach(part => item.themes.add(part));
        found.set(key, item);
    });
    return [...found.values()].map(item => ({ name: item.name, theme: [...item.themes].join(', ').slice(0, 60) }));
}
async function loadDirectory() {
    const decoder = new TextDecoder('euc-kr'), directory = [];
    for (const market of ['kospi', 'kosdaq']) {
        const name = `${market}_code.mst`, tail = market === 'kospi' ? 228 : 222;
        const response = await axios.get(`https://new.real.download.dws.co.kr/common/master/${name}.zip`, { responseType: 'arraybuffer', timeout: 20000, params: { _t: Date.now() } });
        for (const line of readMasterZip(response.data, name).toString('latin1').split('\n')) {
            const code = line.slice(0, 9).trim();
            if (!/^[0-9A-Z]{6}$/.test(code) || line.length <= 21 + tail) continue;
            const stockName = decoder.decode(Buffer.from(line.slice(21, line.length - tail), 'latin1')).trim();
            if (stockName) directory.push({ code, name: stockName });
        }
    }
    return directory;
}
(async () => {
    const wanted = namesOf(fs.readFileSync(file, 'utf8'));
    const directory = await loadDirectory();
    const resolved = [], missing = [], ambiguous = [];
    for (const { name, theme } of wanted) {
        const matches = directory.filter(row => normalize(row.name) === normalize(name));
        if (matches.length === 1) resolved.push({ ...matches[0], theme });
        else (matches.length ? ambiguous : missing).push(matches.length ? `${name} → ${matches.map(m => m.code).join('/')}` : name);
    }
    console.log(`CSV 종목 ${wanted.length}개 중 코드를 정한 것 ${resolved.length}개`);
    if (missing.length) console.log('찾지 못함: ' + missing.join(', '));
    if (ambiguous.length) console.log('이름이 겹쳐 정하지 못함: ' + ambiguous.join(', '));
    if (!apply) { console.log('시험 실행입니다. 저장하려면 --apply를 붙이세요.'); return; }
    const target = path.join(__dirname, '..', 'data', 'supply', 'watchlist.json');
    const saved = fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, 'utf8')) : { revision: 0, stocks: [], archive: [] };
    const stocks = new Map(saved.stocks.map(stock => [stock.code, stock]));
    // 순서는 CSV 순서다. CSV에 없는 기존 등록 종목은 지우지 않고 뒤에 둔다. 기존 항목의 등록 시각 · 계속 저장 · 이미 적은 테마는 그대로 둔다.
    const ordered = new Map();
    for (const row of resolved) {
        const old = stocks.get(row.code), theme = old?.theme || row.theme;
        ordered.set(row.code, { code: row.code, name: old?.name || row.name, added_at: old?.added_at || Date.now(), keep: Boolean(old?.keep), ...(theme ? { theme } : {}) });
    }
    for (const [code, stock] of stocks) if (!ordered.has(code)) ordered.set(code, stock);
    if (ordered.size > MAX_STOCKS) { console.error(`합치면 ${ordered.size}종목이라 등록 상한 ${MAX_STOCKS}을 넘습니다. 저장하지 않았습니다.`); process.exit(1); }
    const archive = new Map([...saved.archive, ...saved.stocks, ...ordered.values()].map(stock => [stock.code, stock]));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target + '.tmp', JSON.stringify({ revision: saved.revision + 1, stocks: [...ordered.values()], archive: [...archive.values()] }));
    fs.renameSync(target + '.tmp', target);
    console.log(`저장했습니다: 등록 ${ordered.size}종목 (revision ${saved.revision + 1})`);
})().catch(error => { console.error('실패: ' + error.message); process.exit(1); });
