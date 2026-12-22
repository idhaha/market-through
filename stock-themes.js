'use strict';
// 종목 테마 저장소(2026-12-22): 종목코드 → 테마 글자("테마A, 테마B", 맨 앞이 대표). 순위 표 · 수급 종목 추가 창이 함께 쓴다.
// 설정은 새 파일을 만들지 않고 기존 사용자 설정 파일(/api/settings가 읽고 쓰는 파일)의 stockThemes 키에 둔다. AGENTS.md 참고.
const fs = require('node:fs');
const path = require('node:path');

const validCode = code => /^[0-9A-Za-z]{6}$/.test(code);
const KEY = 'stockThemes';
const MAX_LENGTH = 60;

// 여러 테마 글자를 정리한다: 쉼표(, ，)로 나누고, 공백 정리, 같은 테마는 한 번만. 대표(맨 앞)는 그대로 둔다.
function normalize(text) {
    const seen = new Set(), list = [];
    for (const part of String(text ?? '').split(/[,，]/)) {
        const theme = part.trim().replace(/\s+/g, ' ');
        if (theme && !seen.has(theme)) { seen.add(theme); list.push(theme); }
    }
    return list.join(', ');
}
const primaryOf = text => normalize(text).split(', ')[0] || '';

function createStockThemes({ file }) {
    function readSettings() {
        try { const value = JSON.parse(fs.readFileSync(file(), 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
        catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
    }
    function writeSettings(settings) {
        const target = file(), temporary = `${target}.${process.pid}.tmp`;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        try { fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), 'utf8'); fs.renameSync(temporary, target); }
        finally { try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } catch { /* 임시 파일 정리 실패는 무시 */ } }
    }
    // 파일이 아직 없거나 읽을 수 없으면 빈 목록(읽기 전용 호출이 서버를 멈추지 않게).
    // 설정 파일에는 메모 · 탭 내용도 있어 크므로, 파일이 바뀌지 않았으면 읽은 값을 다시 쓴다.
    let stamp = null, cached = {};
    function all() {
        try {
            const stat = fs.statSync(file()), next = `${stat.mtimeMs}:${stat.size}`;
            if (next !== stamp) { const map = readSettings()[KEY]; cached = map && typeof map === 'object' && !Array.isArray(map) ? map : {}; stamp = next; }
            return cached;
        } catch { return {}; }
    }
    const get = code => all()[code] || '';
    // 표 항목 목록에 theme(전체 글자)을 붙인다. codeOf: 항목 → 6자리 종목코드.
    function attach(items, codeOf) {
        const map = all();
        for (const item of Array.isArray(items) ? items : []) { const theme = map[codeOf(item)]; if (theme) item.theme = theme; else delete item.theme; }
        return items;
    }
    // changes: { 코드: 글자 } — 빈 글자는 지운다. 반환: 실제로 바뀐 코드 배열.
    function set(changes) {
        const entries = Object.entries(changes || {});
        for (const [code, text] of entries) {
            if (!validCode(code) || typeof text !== 'string' || text.length > MAX_LENGTH * 4) throw Object.assign(new Error('테마 값이 올바르지 않습니다.'), { status: 400 });
            if (normalize(text).length > MAX_LENGTH) throw Object.assign(new Error(`테마는 ${MAX_LENGTH}자까지 적을 수 있습니다.`), { status: 400 });
        }
        const settings = readSettings(), map = { ...(settings[KEY] && typeof settings[KEY] === 'object' && !Array.isArray(settings[KEY]) ? settings[KEY] : {}) };
        const changed = [];
        for (const [code, text] of entries) {
            const next = normalize(text);
            if ((map[code] || '') === next) continue;
            if (next) map[code] = next; else delete map[code];
            changed.push(code);
        }
        if (changed.length) { writeSettings({ ...settings, [KEY]: map }); stamp = null; }
        return changed;
    }
    // 백업 복원용: 저장된 테마 전체를 주어진 목록으로 바꾼다. 형식이 틀린 항목은 버린다. 반환: 저장한 개수.
    function replaceAll(map) {
        const next = {};
        for (const [code, text] of Object.entries(map && typeof map === 'object' && !Array.isArray(map) ? map : {})) {
            const normalized = normalize(text);
            if (validCode(code) && typeof text === 'string' && normalized && normalized.length <= MAX_LENGTH) next[code] = normalized;
        }
        writeSettings({ ...readSettings(), [KEY]: next }); stamp = null;
        return Object.keys(next).length;
    }
    return { all, get, set, attach, replaceAll };
}

module.exports = { createStockThemes, normalize, primaryOf, MAX_LENGTH };
