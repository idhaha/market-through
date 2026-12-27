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

    function editor(item) {
        const box = el('div', 'theme-mgr-edit'), themes = list(item.theme);
        themes.forEach((theme, index) => {
            const line = el('div', 'theme-option');
            const choose = el('button', 'theme-choose', (index === 0 ? '★ ' : '') + theme); choose.type = 'button'; choose.title = index === 0 ? '대표 테마' : '대표 테마로 선택';
            choose.addEventListener('click', () => { if (index) void save(item, join([theme, ...themes.filter(other => other !== theme)])); });
            const remove = el('button', 'theme-remove', '×'); remove.type = 'button'; remove.title = '이 테마 지우기'; remove.setAttribute('aria-label', theme + ' 지우기');
            remove.addEventListener('click', () => void save(item, join(themes.filter(other => other !== theme))));
            line.append(choose, remove); box.append(line);
        });
        const field = el('input', 'theme-input'); field.type = 'text'; field.maxLength = 60; field.autocomplete = 'off';
        field.placeholder = themes.length ? '새 테마(대표로 추가) 입력 후 Enter' : '테마 입력 후 Enter'; field.setAttribute('aria-label', '새 테마');
        field.addEventListener('keydown', event => {
            if (event.isComposing || event.key !== 'Enter') return;
            event.preventDefault(); const value = field.value.trim();
            if (value) void save(item, join([value, ...themes.filter(other => other !== value)]));
        });
        box.append(field); setTimeout(() => field.focus(), 0);
        return box;
    }

    function row(item) {
        const wrap = el('div', 'theme-mgr-row' + (openCode === item.code ? ' open' : ''));
        const head = el('button', 'theme-mgr-head'); head.type = 'button';
        head.append(el('span', 'theme-mgr-theme' + (item.theme ? '' : ' empty'), mainOf(item.theme) || '＋ 테마 없음'), el('span', 'theme-mgr-name', label(item)));
        if (list(item.theme).length > 1) head.append(el('span', 'theme-mgr-more', '+' + (list(item.theme).length - 1)));
        head.title = item.theme || '눌러서 테마 입력';
        head.addEventListener('click', () => { openCode = openCode === item.code ? '' : item.code; paint(); });
        wrap.append(head);
        if (openCode === item.code) wrap.append(editor(item));
        return wrap;
    }

    function paint() {
        if (!listBox) return;
        const word = input.value.trim().toLowerCase().replace(/\s+/g, '');
        const match = item => !word || (item.name || '').toLowerCase().replace(/\s+/g, '').includes(word) || item.code.toLowerCase().includes(word) || (item.theme || '').toLowerCase().replace(/\s+/g, '').includes(word);
        const saved = [...items.values()].filter(match).sort((a, b) => (mainOf(a.theme) || '힣').localeCompare(mainOf(b.theme) || '힣', 'ko') || (a.name || a.code).localeCompare(b.name || b.code, 'ko'));
        const extra = found.filter(stock => !items.has(stock.code)).map(stock => ({ code: stock.code, name: stock.name, theme: '' }));
        const nodes = [];
        nodes.push(el('div', 'theme-mgr-section', '테마가 있는 종목 ' + saved.length + (word ? ' / 전체 ' + items.size : '') + '개'));
        if (!saved.length) nodes.push(el('div', 'theme-mgr-empty', word ? '일치하는 저장 종목이 없습니다.' : '저장된 테마가 없습니다.'));
        let lastTheme = null;
        for (const item of saved) {
            const theme = mainOf(item.theme);
            if (theme !== lastTheme) { nodes.push(el('div', 'theme-mgr-group', theme || '테마 없음')); lastTheme = theme; }
            nodes.push(row(item));
        }
        if (word) {
            nodes.push(el('div', 'theme-mgr-section', '다른 종목(테마 지정하려면 눌러서 입력)'));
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
        document.addEventListener('keydown', event => { if (event.key === 'Escape' && modal.style.display !== 'none') { event.stopPropagation(); close(); } }, true);
        document.body.append(modal);
    }

    button.addEventListener('click', () => void open());
})();
