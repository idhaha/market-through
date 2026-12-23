// 순위 표 3개의 테마 칸(2026-12-22): 눌러서 입력 · 여러 테마 중 대표 고르기. 값은 서버(/api/stock-themes)에 한 곳으로 저장되고
// 수급 종목 추가 창과 같은 값을 쓴다. 독립창은 서버를 직접 부르지 않고 메인 화면을 거쳐 저장한다(rank-independent-client/main).
(() => {
    'use strict';
    const independent = document.body?.classList.contains('rank-independent');
    const TABLES = '#transactionTable, #stockTable, #efriendStockTable, #watchlistTable';
    const FRESH_MS = 120000;
    const local = new Map(); // 종목코드 → { text, at } 이 화면에서 방금 고친 값(서버의 미리 받아 둔 옛 응답보다 우선)
    const list = text => [...new Set(String(text || '').split(/[,，]/).map(part => part.trim().replace(/\s+/g, ' ')).filter(Boolean))];
    const join = items => items.join(', ');
    const themeFor = (code, serverTheme) => { const mine = local.get(code); return mine && Date.now() - mine.at < FRESH_MS ? mine.text : (serverTheme || ''); };

    function cells(code) { return [...document.querySelectorAll(TABLES)].flatMap(table => [...table.querySelectorAll('td.theme-cell')].filter(cell => cell.dataset.themeCode === code)); }
    function paint(cell, text) {
        const main = list(text)[0] || '';
        cell.textContent = main || '＋'; cell.classList.toggle('theme-empty', !main);
        cell.dataset.sortValue = main; cell.dataset.themeFull = join(list(text)); cell.title = main ? text + ' (눌러서 바꾸기)' : '눌러서 테마 입력';
    }
    // 화면에 있는 같은 종목의 칸을 모두 바꾸고, 테마로 정렬 중이면 바로 다시 정렬한다.
    function show(code, text) {
        for (const cell of cells(code)) paint(cell, text);
        window.RankTableSort?.resort?.();
    }
    async function persist(code, text) {
        const response = await fetch('/api/stock-themes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, theme: text }) });
        const body = await response.json();
        if (!response.ok || !body.success) throw new Error(body.error || '테마를 저장하지 못했습니다.');
        return body.theme;
    }
    // 저장: 화면에 먼저 보이고(독립창은 메인에 알림), 서버가 정리한 값으로 한 번 더 맞춘다. 실패하면 되돌린다.
    async function save(code, text, previous) {
        const next = join(list(text));
        local.set(code, { text: next, at: Date.now() }); show(code, next);
        document.dispatchEvent(new CustomEvent('stock-theme-saved', { detail: { code, text: next } }));
        if (independent) { document.dispatchEvent(new CustomEvent('stock-theme-save', { detail: { code, theme: next } })); return; }
        try {
            const confirmed = await persist(code, next);
            local.set(code, { text: confirmed, at: Date.now() }); show(code, confirmed);
        } catch (error) {
            local.set(code, { text: previous, at: Date.now() }); show(code, previous);
            console.error('[테마] 저장 실패:', error.message);
            window.alert?.(error.message);
        }
    }

    let popover = null;
    function close() { if (popover) { popover.remove(); popover = null; } }
    function open(cell) {
        close();
        const code = cell.dataset.themeCode, current = join(list(cell.dataset.themeFull));
        const themes = list(current);
        const box = document.createElement('div');
        box.className = 'theme-popover'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', '테마 선택');
        const name = cell.nextElementSibling?.textContent.trim(); // 테마 칸 바로 오른쪽이 종목명
        if (name) { const title = document.createElement('strong'); title.textContent = name; box.append(title); }
        const commit = items => { const text = join(items); close(); if (text !== current) save(code, text, current); };
        themes.forEach((theme, index) => {
            const line = document.createElement('div'); line.className = 'theme-option';
            const choose = document.createElement('button'); choose.type = 'button'; choose.className = 'theme-choose';
            choose.textContent = (index === 0 ? '★ ' : '') + theme; choose.title = index === 0 ? '대표 테마' : '대표 테마로 선택';
            choose.addEventListener('click', () => commit([theme, ...themes.filter(item => item !== theme)]));
            const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'theme-remove'; remove.textContent = '×'; remove.title = '이 테마 지우기'; remove.setAttribute('aria-label', theme + ' 지우기');
            remove.addEventListener('click', () => commit(themes.filter(item => item !== theme)));
            line.append(choose, remove); box.append(line);
        });
        const input = document.createElement('input');
        input.type = 'text'; input.maxLength = 60; input.autocomplete = 'off'; input.className = 'theme-input';
        input.placeholder = themes.length ? '새 테마(대표로 추가)' : '테마 입력'; input.setAttribute('aria-label', '새 테마');
        input.addEventListener('keydown', event => {
            if (event.isComposing) return;
            if (event.key === 'Enter') { event.preventDefault(); const value = input.value.trim(); value ? commit([value, ...themes.filter(item => item !== value)]) : close(); }
            else if (event.key === 'Escape') { event.preventDefault(); close(); }
        });
        box.append(input); document.body.append(box); popover = box;
        const rect = cell.getBoundingClientRect(), width = box.offsetWidth, height = box.offsetHeight;
        box.style.left = Math.max(4, Math.min(rect.left, window.innerWidth - width - 4)) + 'px';
        box.style.top = Math.max(4, rect.bottom + height + 4 > window.innerHeight ? rect.top - height - 2 : rect.bottom + 2) + 'px';
        input.focus();
        popover.commitTyped = () => { const value = input.value.trim(); if (value) commit([value, ...themes.filter(item => item !== value)]); else close(); };
    }
    // 눌렀을 때: 행을 눌러 차트를 고르는 동작보다 먼저 처리한다.
    document.addEventListener('click', event => {
        const cell = event.target instanceof Element ? event.target.closest(TABLES.split(', ').map(id => id + ' td.theme-cell').join(', ')) : null;
        if (cell) {
            event.stopPropagation(); event.preventDefault();
            const same = popover && popover.dataset.for === cell.dataset.themeCode;
            close(); if (!same) { open(cell); popover.dataset.for = cell.dataset.themeCode; }
            return;
        }
        if (popover && !popover.contains(event.target)) { const typed = popover.commitTyped; typed ? typed() : close(); }
    }, true);
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && popover) close(); });
    // 수급 종목 추가 창 등 다른 곳에서 테마를 바꿨을 때(메인 화면)
    document.addEventListener('stock-theme-changed', event => { const { code, theme } = event.detail || {}; if (!code) return; local.set(code, { text: join(list(theme)), at: Date.now() }); show(code, join(list(theme))); });

    window.StockTheme = { themeFor, save: (code, text) => save(code, text, join(list(local.get(code)?.text || ''))), show,
        // 독립창이 메인 화면에 알려 온 테마를 저장한다(메인 화면에서 호출).
        saveFromPeer: async (code, text) => { if (!/^[0-9A-Za-z]{6}$/.test(code) || typeof text !== 'string') return; const next = join(list(text)); try { const confirmed = await persist(code, next); local.set(code, { text: confirmed, at: Date.now() }); show(code, confirmed); } catch (error) { console.error('[테마] 독립창 저장 실패:', error.message); } } };
})();
