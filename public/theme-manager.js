// 메인창 '테마' 버튼(2026-12-24): 순위 표에 떠 있지 않은 종목도 테마를 보고 · 고치고 · 새로 지정한다.
// 값은 순위 표 · 수급 종목 추가 창과 같은 서버 저장소(/api/stock-themes)를 쓴다. 저장하면 화면의 표 칸도 바로 바뀐다(stock-theme-changed).
(() => {
    'use strict';
    const button = document.getElementById('themeManageBtn');
    if (!button) return;
    const list = text => [...new Set(String(text || '').split(/[,，]/).map(part => part.trim().replace(/\s+/g, ' ')).filter(Boolean))];
    const join = items => items.join(', ');
    const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; };
    async function request(url, options) {
        const response = await fetch(url, options), body = await response.json().catch(() => ({}));
        if (!response.ok || body.success === false) throw new Error(body.error || '요청에 실패했습니다.');
        return body;
    }

    let modal = null, items = new Map(), found = [], openCode = '', searchTimer = 0, searchRevision = 0, statusBox, listBox, input;

    const mainOf = text => list(text)[0] || '';
    const label = item => (item.name || '이름 없음') + ' (' + item.code + ')';

    async function save(item, next) {
        const text = join(list(next)), previous = item.theme;
        item.theme = text; if (text) items.set(item.code, item); else items.delete(item.code);
        paint(); say('저장 중…');
        try {
            const body = await request('/api/stock-themes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: item.code, theme: text }) });
            item.theme = body.theme || '';
            if (!item.theme) items.delete(item.code); else items.set(item.code, item);
            document.dispatchEvent(new CustomEvent('stock-theme-changed', { detail: { code: item.code, theme: item.theme } }));
            say(item.theme ? item.name + ' → ' + item.theme : item.name + ' 테마를 지웠습니다.');
        } catch (error) {
            item.theme = previous; if (previous) items.set(item.code, item); else items.delete(item.code);
            say('저장 실패: ' + error.message);
        }
        paint();
    }
    function say(text) { if (statusBox) statusBox.textContent = text; }

    // 한 줄에 쉼표로 적는다(2026-12-27): 맨 앞이 대표 테마. 순서를 바꾸려면 글자 순서를 바꾸면 된다.
    let activeEdit = null; // 열려 있는 입력칸 { item, field }
    // 빈 곳을 누르면 입력칸이 닫힌다(2026-12-27). 고친 글자가 있으면 저장하고 닫는다(Esc는 저장 없이 닫기).
    function closeEditor() {
        if (!openCode) return;
        const edit = activeEdit; openCode = ''; activeEdit = null;
        const next = edit ? join(list(edit.field.value)) : '';
        if (edit && next !== edit.item.theme) void save(edit.item, next); else paint();
    }
    function editor(item) {
        const box = el('div', 'theme-mgr-edit');
        const field = window.ThemeInput ? window.ThemeInput.create({ value: item.theme, placeholder: '테마를 쉼표(,)로 구분해 입력 · 맨 앞이 대표', maxLength: 60, label: '테마(쉼표로 구분, 맨 앞이 대표)', className: 'theme-input' }) : el('input', 'theme-input');
        if (!window.ThemeInput) { field.type = 'text'; field.maxLength = 60; field.autocomplete = 'off'; field.value = item.theme; field.placeholder = '테마를 쉼표(,)로 구분해 입력 · 맨 앞이 대표'; }
        field.addEventListener('keydown', event => {
            if (event.isComposing) return;
            if (event.key === 'Enter') { event.preventDefault(); const next = join(list(field.value)); openCode = ''; if (next !== item.theme) void save(item, next); else paint(); }
            else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); openCode = ''; paint(); }
        });
        activeEdit = { item, field };
        box.append(field, el('div', 'theme-mgr-hint', '쉼표(,)로 여러 테마 · 맨 앞(굵은 글씨)이 대표 · Enter로 저장 · 비우면 테마 삭제'));
        setTimeout(() => { field.focus(); if (field.select) field.select(); else getSelection().selectAllChildren(field); }, 0);
        return box;
    }

    // 끌어서 옮기기(2026-12-27): 종목을 다른 테마 묶음에 놓으면 그 테마가 대표(맨 앞)가 된다. 옛 대표를 포함한 나머지 테마는 지우지 않고 순서만 뒤로 간다(2026-12-28 사용자 지시: 멀티 트래킹 · 멀티 차트 카드의 테마 선택과 같은 방식).
    let dragging = null;
    function moveTo(item, theme) {
        const themes = list(item.theme), old = themes[0] || '';
        if (old === theme) return;
        void save(item, join([theme, ...themes.filter(other => other !== theme)]));
    }

    function row(item) {
        const wrap = el('div', 'theme-mgr-row' + (openCode === item.code ? ' open' : '')); wrap.draggable = openCode !== item.code;
        wrap.addEventListener('dragstart', event => { dragging = item; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', item.code); wrap.classList.add('dragging'); });
        wrap.addEventListener('dragend', () => { dragging = null; wrap.classList.remove('dragging'); listBox.querySelectorAll('.drop-over').forEach(node => node.classList.remove('drop-over')); });
        const head = el('button', 'theme-mgr-head'); head.type = 'button';
        head.append(el('span', 'theme-mgr-theme' + (item.theme ? '' : ' empty'), mainOf(item.theme) || '＋ 테마 없음'), el('span', 'theme-mgr-name', label(item)));
        if (list(item.theme).length > 1) head.append(el('span', 'theme-mgr-more', '+' + (list(item.theme).length - 1)));
        head.title = (item.theme ? item.theme + ' · ' : '') + '눌러서 고치기 · 끌어서 다른 테마로 옮기기';
        head.addEventListener('click', () => { openCode = openCode === item.code ? '' : item.code; paint(); });
        wrap.append(head);
        if (openCode === item.code) wrap.append(editor(item));
        return wrap;
    }

    function groupBox(theme) {
        const box = el('div', 'theme-mgr-groupbox'); box.dataset.theme = theme;
        box.addEventListener('dragover', event => { if (!dragging) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; box.classList.add('drop-over'); });
        box.addEventListener('dragleave', event => { if (!box.contains(event.relatedTarget)) box.classList.remove('drop-over'); });
        box.addEventListener('drop', event => { event.preventDefault(); box.classList.remove('drop-over'); const item = dragging; dragging = null; if (item) moveTo(item, theme); });
        box.append(el('div', 'theme-mgr-group', theme));
        return box;
    }

    function paint() {
        if (!listBox) return;
        const word = input.value.trim().toLowerCase().replace(/\s+/g, '');
        const match = item => !word || (item.name || '').toLowerCase().replace(/\s+/g, '').includes(word) || item.code.toLowerCase().includes(word) || (item.theme || '').toLowerCase().replace(/\s+/g, '').includes(word);
        const saved = [...items.values()].filter(match).sort((a, b) => (mainOf(a.theme) || '힣').localeCompare(mainOf(b.theme) || '힣', 'ko') || (a.name || a.code).localeCompare(b.name || b.code, 'ko'));
        const extra = found.filter(stock => !items.has(stock.code)).map(stock => ({ code: stock.code, name: stock.name, theme: '' }));
        const nodes = [];
        nodes.push(el('div', 'theme-mgr-section', '테마가 있는 종목 ' + saved.length + (word ? ' / 전체 ' + items.size : '') + '개 · 끌어서 다른 테마로 옮길 수 있습니다'));
        if (!saved.length) nodes.push(el('div', 'theme-mgr-empty', word ? '일치하는 저장 종목이 없습니다.' : '저장된 테마가 없습니다.'));
        let box = null;
        for (const item of saved) {
            const theme = mainOf(item.theme);
            if (!box || box.dataset.theme !== theme) { box = groupBox(theme); nodes.push(box); }
            box.append(row(item));
        }
        if (word) {
            nodes.push(el('div', 'theme-mgr-section', '다른 종목(눌러서 테마 입력 · 위 테마 묶음으로 끌어놓아도 됩니다)'));
            if (!extra.length) nodes.push(el('div', 'theme-mgr-empty', '검색 결과가 없습니다.'));
            for (const item of extra) nodes.push(row(item));
        }
        const top = listBox.scrollTop;
        listBox.replaceChildren(...nodes); listBox.scrollTop = top;
    }

    function search() {
        clearTimeout(searchTimer);
        const text = input.value.replace(/[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\ud7b0-\ud7ff]/g, '').trim(), id = ++searchRevision;
        paint();
        if (!text) { found = []; return; }
        searchTimer = setTimeout(async () => {
            try {
                const body = await request('/api/concentration-stocks?q=' + encodeURIComponent(text));
                if (id !== searchRevision) return;
                found = body.stocks || []; paint();
            } catch (error) { if (id === searchRevision) { found = []; say('종목 검색 실패: ' + error.message); paint(); } }
        }, 200);
    }

    function close() { if (modal) modal.style.display = 'none'; }
    async function open() {
        if (!modal) build();
        modal.style.display = 'flex'; input.value = ''; found = []; openCode = ''; say('불러오는 중…');
        try {
            const body = await request('/api/stock-themes/list', { cache: 'no-store' });
            items = new Map(body.items.map(item => [item.code, item])); say('종목을 눌러 테마를 고칩니다. 위 입력칸에서 다른 종목을 찾아 새로 지정할 수도 있습니다.');
        } catch (error) { items = new Map(); say('불러오지 못했습니다: ' + error.message); }
        paint(); input.focus();
    }

    function build() {
        modal = el('div', 'modal theme-mgr-modal'); modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', '테마 편집');
        const content = el('div', 'modal-content theme-mgr-content');
        const header = el('div', 'modal-header'), title = el('h2', '', '테마 편집'), x = el('button', 'btn-icon backup-picker-close', '×');
        x.type = 'button'; x.setAttribute('aria-label', '닫기'); x.addEventListener('click', close); header.append(title, x);
        const body = el('div', 'modal-body theme-mgr-body');
        input = el('input', 'backup-picker-search'); input.type = 'search'; input.autocomplete = 'off'; input.placeholder = '종목명 · 종목코드 · 테마로 찾기'; input.setAttribute('aria-label', '종목 또는 테마 찾기');
        input.addEventListener('input', search);
        input.addEventListener('compositionend', search);
        statusBox = el('div', 'backup-picker-summary'); statusBox.setAttribute('role', 'status');
        listBox = el('div', 'theme-mgr-list');
        body.append(input, statusBox, listBox); content.append(header, body); modal.append(content);
        modal.addEventListener('mousedown', event => { if (event.target === modal) close(); });
        content.addEventListener('click', event => { // 종목 줄 · 입력칸 · 단추를 뺀 빈 곳(제목 · 묶음 이름 · 여백)을 누르면 입력칸을 닫는다
            if (!openCode || !(event.target instanceof Element) || event.target.closest('.theme-mgr-row, input, button, .theme-edit')) return;
            closeEditor();
        });
        document.addEventListener('keydown', event => { if (event.key === 'Escape' && modal.style.display !== 'none') { event.stopPropagation(); if (openCode) { openCode = ''; activeEdit = null; paint(); } else close(); } }, true); // 입력칸이 열려 있으면 Esc는 그 칸만 닫는다
        document.body.append(modal);
    }

    button.addEventListener('click', () => void open());
})();
