const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const dayKey = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
const validCode = code => /^[0-9A-Za-z]{6}$/.test(code);
const fields = ['individual', 'foreign', 'institution', 'program'];
const failure = (message, status = 400) => Object.assign(new Error(message), { status });
// 등록 상한 100종목 · 계속 저장 5종목(2026-12-07, docs/STOCK_SUPPLY_ROTATION_POLICY.md). 계속 저장은 7거래일 정리에서 빠진다.
const { MAX_STOCKS, MAX_KEEP } = require('./supply-limits'); // 종목수 상한은 supply-limits.js 한 곳
// Where a broken day file found while compressing is reported. server.js points this at fileLog
// (terminal + logs/server_debug.<date>.log); default is the terminal only.
let report = message => console.error(message);
const setReport = fn => { report = typeof fn === 'function' ? fn : (message => console.error(message)); };

// themes: 종목 테마 저장소(stock-themes.js). 있으면 테마는 watchlist.json이 아니라 사용자 설정 파일 한 곳에 두고,
// config()가 테마를 거기서 읽어 채운다. 예전 파일에 남은 테마는 처음 읽을 때 한 번 옮긴다(2026-12-22).
function createSupplyStore({ directory, now = Date.now, fields: valueFields = fields, themes = null }) {
    const configFile = path.join(directory, 'watchlist.json');
    const reported = new Set();
    function atomicBytes(filename, bytes) {
        fs.mkdirSync(path.dirname(filename), { recursive: true });
        const temporary = `${filename}.${process.pid}.tmp`;
        try {
            fs.writeFileSync(temporary, bytes);
            fs.renameSync(temporary, filename);
        } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
    }
    const atomic = (filename, value) => atomicBytes(filename, JSON.stringify(value));
    function read(filename, fallback) {
        try { return JSON.parse(fs.readFileSync(filename, 'utf8')); }
        catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
    }
    let themesMigrated = !themes;
    function migrateThemes(saved) {
        if (themesMigrated) return saved;
        const legacy = [...saved.stocks, ...saved.archive].filter(stock => typeof stock.theme === 'string');
        try {
            if (legacy.length) {
                const current = themes.all(), moves = {};
                for (const stock of legacy) if (stock.theme.trim() && !current[stock.code] && !moves[stock.code]) moves[stock.code] = stock.theme;
                themes.set(moves);
                const strip = stock => { const { theme, ...rest } = stock; return rest; };
                const cleaned = { ...saved, stocks: saved.stocks.map(strip), archive: saved.archive.map(strip) };
                atomic(configFile, cleaned);
                saved = cleaned;
            }
            themesMigrated = true;
        } catch (error) { report('[종목 수급] 테마 이전 실패, 다음에 다시 시도합니다: ' + error.message); }
        return saved;
    }
    function config() {
        let saved = read(configFile, { revision: 0, stocks: [], archive: [] });
        if (!Array.isArray(saved.stocks) || !Array.isArray(saved.archive) || saved.stocks.length > MAX_STOCKS
            || [...saved.stocks, ...saved.archive].some(stock => !validCode(stock.code))) throw failure('수급 종목 설정 파일을 확인해 주세요.', 500);
        if (!themes) return saved;
        saved = migrateThemes(saved);
        const map = themes.all();
        const fill = stock => { const { theme, ...rest } = stock; const text = map[stock.code] || (themesMigrated ? '' : theme || ''); return text ? { ...rest, theme: text } : rest; };
        return { ...saved, stocks: saved.stocks.map(fill), archive: saved.archive.map(fill) };
    }
    function configure(stocks, revision) {
        const previous = config();
        if (revision !== previous.revision) throw failure('다른 창에서 종목이 변경되었습니다. 다시 불러온 뒤 저장하세요.', 409);
        if (!Array.isArray(stocks) || stocks.length > MAX_STOCKS || stocks.some(stock => !validCode(stock.code))
            || new Set(stocks.map(stock => stock.code)).size !== stocks.length) throw failure(`중복 없이 최대 ${MAX_STOCKS}종목까지 지정할 수 있습니다.`);
        // keep(계속 저장)을 안 넘기면 이전 값을 그대로 둔다.
        // theme(사용자가 적은 테마)은 안 넘기면 이전 값(뺐다가 다시 넣어도 보관 목록의 값)을 둔다.
        const themeOf = stock => typeof stock.theme === 'string' ? stock.theme : (previous.stocks.find(item => item.code === stock.code) || previous.archive.find(item => item.code === stock.code))?.theme || '';
        // 테마 저장소가 있으면 새로 적은 테마는 거기에 쓰고, 이 파일에는 남기지 않는다.
        if (themes) themes.set(Object.fromEntries(stocks.filter(stock => typeof stock.theme === 'string').map(stock => [stock.code, stock.theme])));
        // market(K 코스피 · Q 코스닥)은 등록할 때 종목 목록에서 확인해 두고, 안 넘기면 이전 값을 둔다(2026-12-10).
        const marketOf = stock => /^[KQ]$/.test(stock.market) ? stock.market : (previous.stocks.find(item => item.code === stock.code) || previous.archive.find(item => item.code === stock.code))?.market;
        const active = stocks.map(stock => ({ code: stock.code, name: stock.name, ...(marketOf(stock) ? { market: marketOf(stock) } : {}), ...(!themes && themeOf(stock) ? { theme: themeOf(stock) } : {}),
            added_at: previous.stocks.find(item => item.code === stock.code)?.added_at || now(),
            keep: typeof stock.keep === 'boolean' ? stock.keep : Boolean(previous.stocks.find(item => item.code === stock.code)?.keep) }));
        if (active.filter(stock => stock.keep).length > MAX_KEEP) throw failure(`계속 저장은 최대 ${MAX_KEEP}종목까지 지정할 수 있습니다.`);
        const archive = new Map([...previous.archive, ...previous.stocks, ...active].map(stock => [stock.code, stock]));
        const strip = stock => { if (!themes) return stock; const { theme, ...rest } = stock; return rest; };
        const next = { revision: previous.revision + 1, stocks: active.map(strip), archive: [...archive.values()].map(strip) };
        atomic(configFile, next);
        return themes ? config() : next;
    }
    // 시장 구분만 채운다(이미 등록된 종목의 빈칸 보충). 설정 번호는 올리지 않아 열린 창의 저장이 충돌하지 않는다.
    function setMarkets(markets) {
        const saved = config();
        let changed = false;
        const fill = stock => {
            if (/^[KQ]$/.test(stock.market) || !/^[KQ]$/.test(markets[stock.code])) return stock;
            changed = true;
            return { ...stock, market: markets[stock.code] };
        };
        const next = { ...saved, stocks: saved.stocks.map(fill), archive: saved.archive.map(fill) };
        if (changed) atomic(configFile, next);
        return changed;
    }
    function stockDirectory(code) {
        if (!validCode(code)) throw failure('잘못된 종목코드입니다.');
        return path.join(directory, code);
    }
    function dates(code) {
        try { return [...new Set(fs.readdirSync(stockDirectory(code)).filter(name => /^\d{4}-\d{2}-\d{2}\.json(\.gz)?$/.test(name)).map(name => name.slice(0, 10)))].sort(); }
        catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    }
    function points(code, day) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw failure('잘못된 날짜입니다.');
        const filename = path.join(stockDirectory(code), `${day}.json`);
        // A leftover plain file takes precedence after an interrupted archive operation.
        let rows;
        try { rows = JSON.parse(fs.readFileSync(filename, 'utf8')); }
        catch (error) {
            if (error.code !== 'ENOENT') throw error;
            try { rows = JSON.parse(zlib.gunzipSync(fs.readFileSync(`${filename}.gz`)).toString('utf8')); }
            catch (compressedError) { if (compressedError.code === 'ENOENT') return []; throw compressedError; }
        }
        if (!Array.isArray(rows)) throw failure('수급 분봉 파일 형식 오류', 500);
        return rows;
    }
    function merge(code, point) {
        return mergeMany(code, [point]);
    }
    function mergeMany(code, incoming) {
        const groups = new Map();
        for (const point of incoming) {
            const t = Math.floor(point.t / 60000) * 60000;
            if (!Number.isFinite(t) || t <= 0 || t > now()) throw failure('잘못된 수집 시각입니다.');
            const day = dayKey(t);
            if (!groups.has(day)) groups.set(day, []);
            groups.get(day).push({...point,t});
        }
        for (const [day, rowsToMerge] of groups) {
            const rows = points(code, day), byTime = new Map(rows.map(row => [row.t, row]));
            let changed=false;
            for (const point of rowsToMerge) {
                const t = point.t;
                const next = { ...(byTime.get(t) || {}), t };
                for (const field of valueFields) {
                    if (Number.isSafeInteger(point[field])) {
                        next[field] = point[field];
                        next[`${field}_at`] = point[`${field}_at`] ?? point.t;
                    }
                }
                if (!valueFields.some(field => Number.isSafeInteger(next[field]))) continue;
                if(point.source==='LS' && point.session==='N'){next.source='LS';next.session='N';}
                // 같은 값이면 파일을 다시 쓰지 않는다(2026-11-23: 지난날 파일을 같은 내용으로 덮어써도 수정 시각이 바뀌어
                // 차트 변경 번호가 올라가고 브라우저 저장분이 버려졌다).
                const before = byTime.get(t);
                if (before && Object.keys(next).length === Object.keys(before).length && Object.keys(next).every(key => next[key] === before[key])) continue;
                byTime.set(t, next);changed=true;
            }
            if(!changed)continue;
            const filename = path.join(stockDirectory(code), `${day}.json`);
            const data = [...byTime.values()].sort((a, b) => a.t - b.t);
            if (!fs.existsSync(filename) && fs.existsSync(`${filename}.gz`))
                atomicBytes(`${filename}.gz`, zlib.gzipSync(JSON.stringify(data), { level: 9 }));
            else atomic(filename, data);
        }
    }
    function archiveCompleted() {
        const current = now(), today = dayKey(current), korean = new Date(current + 9 * 3600000);
        const closed = korean.getUTCHours() * 60 + korean.getUTCMinutes() >= 1202;
        let folders;
        try { folders = fs.readdirSync(directory, { withFileTypes: true }); }
        catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
        let count = 0;
        for (const folder of folders) {
            if (!folder.isDirectory() || !validCode(folder.name)) continue;
            const target = stockDirectory(folder.name);
            for (const name of fs.readdirSync(target)) {
                if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(name)) continue;
                const day = name.slice(0, 10);
                if (day > today || day === today && !closed) continue;
                const filename = path.join(target, name), bytes = fs.readFileSync(filename);
                // A broken file (e.g. all NUL bytes after a power loss) is left as it is and skipped, so it does not
                // stop the other days from being compressed. Reported once per file state, not every minute.
                let problem = null;
                try { if (!Array.isArray(JSON.parse(bytes.toString('utf8')))) problem = '목록 형식이 아님'; }
                catch (error) { problem = bytes.length && bytes.every(byte => byte === 0) ? '내용이 모두 빈 문자(NUL)' : 'JSON 아님: ' + error.message.slice(0, 80); }
                if (problem) {
                    const key = `${filename}:${bytes.length}:${fs.statSync(filename).mtimeMs}`;
                    if (!reported.has(key)) { reported.add(key); report(`⚠️ [수급 압축] 깨진 파일을 건너뜁니다: ${path.relative(process.cwd(), filename)} (${bytes.length}바이트, ${problem})`); }
                    continue;
                }
                atomicBytes(`${filename}.gz`, zlib.gzipSync(bytes, { level: 9 }));
                // Read back and verify before removing the uncompressed source.
                if (!zlib.gunzipSync(fs.readFileSync(`${filename}.gz`)).equals(bytes)) throw failure('수급 압축 검증 실패', 500);
                fs.unlinkSync(filename); count++;
            }
        }
        return count;
    }
    function marketDay() { return read(path.join(directory, 'market-day.json'), null); }
    function confirmMarketDay(day, confirmedAt) { atomic(path.join(directory, 'market-day.json'), { day, confirmed_at: confirmedAt }); }
    return { config, configure, setMarkets, dates, points, merge, mergeMany, archiveCompleted, marketDay, confirmMarketDay };
}
module.exports = { createSupplyStore, dayKey, validCode, fields, failure, setReport, MAX_STOCKS, MAX_KEEP };
