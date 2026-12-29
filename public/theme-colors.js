// 순위 표의 테마 칸 배경색(2026-12-29): 멀티 트래킹 · 멀티 차트의 테마 테두리와 같은 색(theme-palette.js + 서버에 저장된 { 테마: 색 번호 })으로 칠한다.
// 표 안의 칸은 다시 그려질 때마다 새로 만들어지므로, 표가 바뀌면(MutationObserver) 그 칸들을 다시 칠한다. 아직 색이 없는 테마는 번호를 정해 서버에 더한다.
(() => {
    'use strict';
    const TABLES = '#transactionTable, #stockTable, #efriendStockTable, #watchlistTable';
    const RELOAD_MS = 60000; // 멀티 트래킹 창이 이웃 색을 맞추며 바꾼 값을 따라간다
    let colors = {}, loaded = false, failed = false, queued = false, saving = false;

    const cells = () => [...document.querySelectorAll(TABLES)].flatMap(table => [...table.querySelectorAll('td.theme-cell')]);
    const mainOf = cell => (cell.dataset.sortValue || '').trim();
    function paint(cell) {
        const main = mainOf(cell), hex = main && colors[main] != null ? window.ThemePalette.hexOf(colors, main) : '';
        const row = cell.parentElement; // 깜박이는 행(.alert-new)이 같은 색을 쓰도록 행에도 둔다
        if (hex) { if (cell.style.getPropertyValue('--tc') !== hex) cell.style.setProperty('--tc', hex); if (row && row.style.getPropertyValue('--tc') !== hex) row.style.setProperty('--tc', hex); cell.classList.add('themed'); }
        else { if (cell.style.getPropertyValue('--tc')) cell.style.removeProperty('--tc'); if (row?.style.getPropertyValue('--tc')) row.style.removeProperty('--tc'); cell.classList.remove('themed'); }
    }
    async function ensure() {
        if (!loaded || failed || saving) return;
        const missing = [...new Set(cells().map(mainOf).filter(theme => theme && colors[theme] == null))];
        if (!missing.length) return;
        const next = { ...colors }, added = {};
        for (const theme of missing.slice(0, 100)) { next[theme] = window.ThemePalette.assign(next, theme); added[theme] = next[theme]; }
        saving = true;
        try {
            const response = await fetch('/api/theme-colors', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ colors: added }) });
            const body = await response.json();
            if (!response.ok || !body.success) throw new Error(body.error || response.status);
            colors = body.colors || colors;
        } catch (error) { failed = true; console.error('[테마 색] 저장 실패:', error.message || error); }
        finally { saving = false; }
        refresh();
    }
    function refresh() { for (const cell of cells()) paint(cell); void ensure(); }
    function schedule() { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; refresh(); }); }
    async function load() {
        try {
            const response = await fetch('/api/theme-colors', { cache: 'no-store' });
            const body = await response.json();
            if (!response.ok || !body.success) throw new Error(response.status);
            colors = body.colors || {}; loaded = true; failed = false;
        } catch (error) { if (!loaded) failed = true; return; }
        refresh();
    }
    function start() {
        void load();
        new MutationObserver(mutations => { if (mutations.some(item => item.type === 'childList')) schedule(); }).observe(document.body, { childList: true, subtree: true });
        setInterval(() => { if (!document.hidden) void load(); }, RELOAD_MS);
    }
    window.ThemeColors = { refresh, load, colors: () => ({ ...colors }) };
    // 독립창은 서버를 직접 부르지 못하고 메인 화면을 거치므로(rank-independent-client) 이 파일을 넣지 않는다. 혹시 들어와도 아무것도 하지 않는다.
    if (document.body?.classList.contains('rank-independent')) return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
