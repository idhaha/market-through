(() => {
    'use strict';
    // 순위 표 3개(거래대금 상위 · 실시간 조회 순위 · 대주가능)의 머리글 경계를 끌어 열 너비를 바꾼다(2026-12-23).
    // 너비는 표 전체에 대한 %로 저장한다(서버 설정 파일 user_settings_autosaved.json의 tableWidths 키). 드래그하는 열과 오른쪽 열이 합을 나눠 가져 표 폭은 변하지 않는다.
    // 경계를 두 번 누르면 그 표의 너비를 기본값으로 되돌린다. 독립창은 서버를 직접 부르지 않고 메인 화면에 저장을 맡긴다.
    const tableIds = ['transactionTable', 'stockTable', 'efriendStockTable', 'watchlistTable'];
    const MIN = 3;
    const independent = document.body.classList.contains('rank-independent');
    const tables = new Map();
    let saved = {};

    const validWidths = (widths, count) => Array.isArray(widths) && widths.length === count && widths.every(value => Number.isFinite(value) && value >= MIN && value <= 100)
        && Math.abs(widths.reduce((sum, value) => sum + value, 0) - 100) < 1;

    function mount(id) {
        const table = document.getElementById(id);
        if (!table || tables.has(id)) return;
        const headers = () => [...table.querySelectorAll('thead th')];
        const style = document.createElement('style');
        style.dataset.tableWidths = id;
        document.head.append(style);
        let current = null;
        const apply = widths => {
            current = widths ? widths.slice() : null;
            style.textContent = widths ? widths.map((value, index) => `#${id} :is(thead th, tbody td:not([colspan])):nth-child(${index + 1}){width:${value}% !important}`).join('\n') : '';
        };
        const emit = () => document.dispatchEvent(new CustomEvent('table-widths-change', { detail: { id, widths: current ? current.slice() : null } }));
        const persist = () => {
            emit();
            if (independent) return;
            fetch('/api/table-widths', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, widths: current }) })
                .catch(error => console.error('[열 너비] 저장 실패', error));
        };
        const measure = () => {
            const cells = headers(), total = cells.reduce((sum, th) => sum + th.getBoundingClientRect().width, 0) || 1;
            return cells.map(th => th.getBoundingClientRect().width / total * 100);
        };
        const addHandles = () => {
            const cells = headers();
            cells.forEach((th, index) => {
                if (index === cells.length - 1 || th.querySelector(':scope > .col-resize-handle')) return;
                th.style.position = 'relative';
                const handle = document.createElement('span');
                handle.className = 'col-resize-handle';
                handle.title = '끌어서 열 너비 조절 · 두 번 누르면 기본 너비';
                let drag = null;
                handle.addEventListener('click', event => { event.stopPropagation(); event.preventDefault(); });
                handle.addEventListener('dblclick', event => { event.stopPropagation(); apply(null); persist(); });
                handle.addEventListener('pointerdown', event => {
                    if (event.button !== 0) return;
                    event.preventDefault(); event.stopPropagation();
                    const base = measure();
                    drag = { x: event.clientX, base, tableWidth: table.getBoundingClientRect().width || 1 };
                    apply(base);
                    handle.setPointerCapture(event.pointerId);
                    document.body.classList.add('col-resizing');
                });
                handle.addEventListener('pointermove', event => {
                    if (!drag) return;
                    const delta = (event.clientX - drag.x) / drag.tableWidth * 100;
                    const pair = drag.base[index] + drag.base[index + 1];
                    const left = Math.min(pair - MIN, Math.max(MIN, drag.base[index] + delta));
                    const next = drag.base.slice();
                    next[index] = left; next[index + 1] = pair - left;
                    apply(next);
                });
                const finish = event => {
                    if (!drag) return;
                    drag = null;
                    document.body.classList.remove('col-resizing');
                    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
                    if (event.type === 'pointerup' && current) { current = current.map(value => Math.round(value * 100) / 100); apply(current); persist(); }
                };
                handle.addEventListener('pointerup', finish);
                handle.addEventListener('pointercancel', finish);
                th.append(handle);
            });
        };
        const entry = {
            apply: widths => { apply(validWidths(widths, headers().length) ? widths : null); },
            get: () => (current ? current.slice() : null),
        };
        tables.set(id, entry);
        addHandles();
        const head = table.querySelector('thead');
        if (head) new MutationObserver(addHandles).observe(head, { childList: true, subtree: true });
        if (saved[id] !== undefined) entry.apply(saved[id]);
    }

    function seed(id, widths) { saved[id] = widths; tables.get(id)?.apply(widths); }
    function seedAll(map) {
        const source = map && typeof map === 'object' ? map : {};
        for (const id of tableIds) seed(id, source[id] ?? null);
    }
    async function initialize() {
        for (const id of tableIds) mount(id);
        if (independent) return;
        try {
            const response = await fetch('/api/table-widths', { cache: 'no-store' });
            const body = await response.json();
            if (body?.success) for (const id of tableIds) if (body.data?.[id] !== undefined) seed(id, body.data[id]);
        } catch (error) { console.warn('[열 너비] 불러오기 실패', error); }
    }

    window.TableColumnWidths = { initialize, seed, seedAll, remote: seed, get: id => tables.get(id)?.get() ?? null };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize); else initialize();
})();
