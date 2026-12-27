// 종목 이름 · 코드 자동완성 상자 하나(2026-12-28). 수급 "종목 추가"(rank-supply-chart.js)와 멀티 차트의 종목 직접 입력이 같은 동작을 쓴다.
//   - 한글을 치는 중인 글자(조합 중인 자모)는 검색어에서 뺀다. 안 빼면 '시험종ㅁ' 같은 글자로 찾아 글자를 칠 때마다 목록이 비고 깜박인다.
//   - 검색어가 그대로면 목록 · 고른 항목을 그대로 둔다(한글 입력기가 화살표 뒤에 input을 한 번 더 보낸다).
//   - 한글 조합 중에는 Enter · Esc를 건드리지 않고 ↑ ↓ 만 받는다. 답이 늦게 와도 그사이 더 친 글자의 결과만 보여 준다.
(function () {
    'use strict';
    const INCOMPLETE = /[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\ud7b0-\ud7ff]/g;
    const query = value => String(value ?? '').replace(INCOMPLETE, '').trim();

    // input: 입력칸, list: 목록 상자(hidden 속성으로 여닫는다), load(text): Promise<[{ code, name }]>, pick(stock): 항목을 고른 것
    // 선택: submit(text) 고르지 않고 Enter, busy() 저장 중이면 true, isActive() 상자를 쓸 수 있는 상태인지, onError(error), id 접두어,
    //       delay 검색 지연(ms), closeOnBlur 입력칸을 벗어나면 닫기, render(button, stock) 항목 모양
    function attach({ input, list, load, pick, submit = null, busy = () => false, isActive = () => true, onError = () => {}, id = 'stock', delay = 200, closeOnBlur = false, render = null }) {
        let timer = 0, revision = 0, rows = [], active = -1, last = '';
        function clear() {
            rows = []; active = -1; list.replaceChildren(); list.hidden = true;
            input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
        }
        function highlight(index) {
            active = index;
            [...list.children].forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
            const option = list.children[index];
            if (option) { input.setAttribute('aria-activedescendant', option.id); option.scrollIntoView({ block: 'nearest' }); }
        }
        // 창을 열고 닫을 때 · 저장한 뒤: 진행 중인 검색을 버리고 상자를 비운다
        function reset() { last = ''; clearTimeout(timer); ++revision; clear(); }
        input.addEventListener('input', () => {
            const text = query(input.value);
            if (text === last) return;
            last = text;
            clearTimeout(timer); const mine = ++revision; clear();
            if (!text) return;
            timer = setTimeout(async () => {
                try {
                    const stocks = await load(text);
                    if (mine !== revision || !isActive()) return;
                    rows = stocks;
                    list.replaceChildren(...rows.map((stock, index) => {
                        const button = document.createElement('button'); button.type = 'button'; button.disabled = busy();
                        if (render) render(button, stock); else button.textContent = stock.name + ' (' + stock.code + ')';
                        button.id = id + '-stock-option-' + index; button.setAttribute('role', 'option'); button.setAttribute('aria-selected', 'false'); button.tabIndex = -1;
                        button.addEventListener('mousedown', event => event.preventDefault()); // 입력칸이 포커스를 잃어 상자가 닫히기 전에 누른다
                        button.addEventListener('click', () => pick(stock)); return button;
                    }));
                    list.hidden = !rows.length; input.setAttribute('aria-expanded', String(rows.length > 0));
                } catch (error) { if (mine === revision) { last = ''; onError(error); } }
            }, delay);
        });
        // 한글 입력기: 조합 중에도 입력이 바뀐 것으로 본다
        input.addEventListener('compositionupdate', () => requestAnimationFrame(() => { if (document.activeElement === input) input.dispatchEvent(new Event('input')); }));
        input.addEventListener('compositionend', () => input.dispatchEvent(new Event('input')));
        input.addEventListener('keydown', event => {
            if (busy() || event.isComposing && !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
            const shown = !list.hidden && rows.length > 0;
            if (event.key === 'Enter' && shown && active >= 0) { event.preventDefault(); pick(rows[active]); return; }
            if (event.key === 'Enter' && submit) { event.preventDefault(); submit(input.value.trim()); return; }
            if (!shown) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                highlight(active < 0 ? (event.key === 'ArrowDown' ? 0 : rows.length - 1) : (active + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
            } else if (event.key === 'Escape') {
                event.preventDefault(); event.stopPropagation(); last = ''; clear(); ++revision;
            }
        });
        if (closeOnBlur) input.addEventListener('blur', () => setTimeout(reset, 120));
        // begin(): 지금 이후에 온 검색 답을 버리고 번호를 받는다 · valid(번호): 그사이 다른 일이 없었는지(Enter로 직접 찾을 때 쓴다)
        return { clear, reset, begin: () => ++revision, valid: number => number === revision };
    }

    window.StockSuggest = { attach, query };
})();
