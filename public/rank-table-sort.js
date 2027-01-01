(() => {
    'use strict';
    // Trading tab tables (거래대금 상위 · 실시간 조회 순위 · 대주가능 종목): every column but 순위 sorts.
    // Same icons and cycle as the VI window: descending → ascending → original (server) order.
    // The app rewrites a tbody on every refresh, so the chosen sort is applied again to the new rows.
    const ARROWS = '<svg viewBox="0 0 10 14"><path class="v" d="M5 2V12"/><path class="u" d="M3.2 3.6L5 1.6L6.8 3.6"/><path class="d" d="M3.2 10.4L5 12.4L6.8 10.4"/></svg>';
    const DOT = '<svg viewBox="0 0 10 14"><circle cx="5" cy="7" r="1.2"/></svg>';
    const tableIds = ['transactionTable', 'stockTable', 'efriendStockTable', 'watchlistTable'];
    // Numbers such as "+2.35%", "-1.20%", "1,234" and "38%" sort as numbers; '-' and empty cells go last.
    function cellValue(row, index) {
        const cell = row.cells[index], text = (cell?.dataset.sortValue ?? cell?.textContent ?? '').trim();
        if (!text || text === '-' || text === '—') return null;
        const compact = text.replace(/[\s,%원개배]/g, '');
        return /^[-+]?\d+(\.\d+)?$/.test(compact) ? Number(compact) : text;
    }
    // 정렬 저장(2026-12-22): 표마다 {key(머리글 글자), direction}을 서버(/api/table-sort)에 저장하고 화면을 열 때 불러온다.
    // 칸 순서가 바뀌어도 맞도록 번호가 아니라 머리글 글자로 저장하며, 그 칸이 없어졌으면 버린다.
    // 독립창은 서버를 직접 부르지 않고 메인 화면을 거친다(rank-independent-client/main): 열 때 받고, 바꾸면 메인에 알린다.
    const independent = document.body?.classList.contains('rank-independent');
    const tables = new Map(); // id → { applyState, current }
    const saved = {};
    let loaded = false;
    function emit(id, state) { document.dispatchEvent(new CustomEvent('rank-table-sort-change', { detail: { id, state } })); }
    function persist(id, state) {
        saved[id] = state;
        if (independent) return;
        fetch('/api/table-sort', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, state }) }).catch(() => {});
    }
    function setup(table) {
        const head = table.tHead?.rows[0], body = table.tBodies[0];
        if (!head || !body || head.dataset.sortReady) return;
        head.dataset.sortReady = '1';
        let sort = null, applying = false, touched = false;
        const buttons = [];
        [...head.cells].forEach((th, index) => {
            if (index === 0 || th.dataset.noSort !== undefined) return;
            const key = (th.dataset.sortKey || th.textContent).replace(/\s+/g, '');
            const button = document.createElement('button');
            button.type = 'button'; button.className = 'rank-sort-button';
            button.append(...th.childNodes);
            const icon = document.createElement('em'); icon.className = 'sort-icon'; icon.setAttribute('aria-hidden', 'true');
            button.append(icon); th.append(button); th.setAttribute('aria-sort', 'none');
            button.addEventListener('click', () => {
                sort = !sort || sort.index !== index ? { index, direction: -1 } : sort.direction === -1 ? { index, direction: 1 } : null;
                touched = true; apply(); paint();
                const state = sort ? { key, direction: sort.direction } : null;
                persist(table.id, state); emit(table.id, state);
            });
            buttons.push({ button, icon, th, index, key });
        });
        function paint() {
            for (const { icon, th, index } of buttons) {
                const on = sort?.index === index;
                // Like the VI window: arrows everywhere until a column is chosen, then dots on the others.
                icon.innerHTML = on || !sort ? ARROWS : DOT;
                th.setAttribute('aria-sort', on ? (sort.direction < 0 ? 'descending' : 'ascending') : 'none');
            }
        }
        function apply() {
            const rows = [...body.rows];
            // Message rows ("데이터가 없습니다", 조회 실패) span the table and are left alone.
            if (!rows.length || rows.some(row => [...row.cells].some(cell => cell.colSpan > 1))) return;
            // New rows remember their server position, which is the original order.
            rows.forEach((row, position) => { if (row.dataset.sortOrder === undefined) row.dataset.sortOrder = String(position); });
            const order = row => Number(row.dataset.sortOrder);
            const sorted = rows.slice().sort((a, b) => {
                if (!sort) return order(a) - order(b);
                const x = cellValue(a, sort.index), y = cellValue(b, sort.index);
                if (x == null && y != null) return 1;
                if (y == null && x != null) return -1;
                const compared = x == null ? 0 : typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ko');
                return compared * sort.direction || order(a) - order(b);
            });
            if (sorted.every((row, position) => row === rows[position])) return;
            applying = true; body.append(...sorted);
        }
        new MutationObserver(() => { if (applying) { applying = false; return; } apply(); }).observe(body, { childList: true });
        paint(); apply();
        // state: { key, direction } | null. 저장하지 않고 화면에만 적용한다(서버에서 받은 값 · 메인 화면이 알려 준 값).
        function applyState(state, force) {
            if (touched && !force) return;
            const target = state && buttons.find(item => item.key === state.key);
            sort = target && (state.direction === 1 || state.direction === -1) ? { index: target.index, direction: state.direction } : null;
            apply(); paint();
        }
        const current = () => { const item = sort && buttons.find(entry => entry.index === sort.index); return item ? { key: item.key, direction: sort.direction } : null; };
        tables.set(table.id, { applyState, current, reapply: apply });
        if (loaded && saved[table.id]) applyState(saved[table.id]);
    }
    async function load() {
        if (independent) return;
        try {
            const body = await (await fetch('/api/table-sort?_t=' + Date.now())).json();
            Object.assign(saved, body?.data || {}); loaded = true;
            for (const [id, entry] of tables) if (saved[id]) entry.applyState(saved[id]);
        } catch { /* 저장된 정렬을 못 불러오면 원래 순서로 둔다 */ }
    }
    // 메인 화면이 독립창의 변경을 받았을 때: 화면에 적용하고 저장한다.
    function remote(id, state) {
        const entry = tables.get(id); if (!entry) return;
        entry.applyState(state, true); persist(id, state); emit(id, state);
    }
    // 백업 복원: 표 3개의 저장된 정렬을 한꺼번에 바꾼다(없는 표는 원래 순서).
    function seedAll(map) { for (const [id, entry] of tables) { saved[id] = map?.[id] || null; entry.applyState(saved[id], true); } }
    function seed(id, state) { saved[id] = state; loaded = true; tables.get(id)?.applyState(state); }
    function initialize() { for (const id of tableIds) { const table = document.getElementById(id); if (table) setup(table); } load(); }
    // resort: 칸 글자만 바뀌었을 때(테마 입력 등) 지금 정렬대로 다시 줄을 세운다.
    window.RankTableSort = { initialize, setup, remote, seed, seedAll, resort: () => { for (const entry of tables.values()) entry.reapply(); }, get: id => tables.get(id)?.current() ?? null };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true }); else initialize();
})();
