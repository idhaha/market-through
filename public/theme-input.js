// 테마 입력칸(2026-12-27): 쉼표로 여러 테마를 적는 한 줄 칸에서 맨 앞 테마(= 대표)를 굵게 보인다.
// 글자 일부만 굵게 하려면 <input>으로는 안 되므로 한 줄짜리 contenteditable 칸을 쓰고, input처럼 쓰도록 value · disabled · change를 맞춘다.
// 쓰는 곳: 종목 수급 종목 추가 창(rank-supply-chart.js), 메인창 테마 편집 창(theme-manager.js). 이 파일이 없으면 둘 다 보통 input으로 동작한다.
(() => {
    'use strict';
    const SEPARATOR = /[,，]/;
    function create({ value = '', placeholder = '', maxLength = 60, label = '', className = '' } = {}) {
        const box = document.createElement('div');
        box.className = ('theme-edit ' + className).trim();
        let mode = 'plaintext-only'; try { box.contentEditable = mode; } catch { mode = 'true'; }
        if (box.contentEditable !== mode) { mode = 'true'; box.contentEditable = mode; }
        box.setAttribute('role', 'textbox'); box.setAttribute('aria-multiline', 'false'); box.spellcheck = false;
        if (label) box.setAttribute('aria-label', label);
        box.dataset.placeholder = placeholder; box.title = '맨 앞에 적은 테마(굵은 글씨)가 대표 테마입니다';
        let composing = false, focusValue = '';
        const textOf = () => box.textContent.replace(/[\r\n]+/g, ' ');
        // 대표 = 비어 있지 않은 맨 앞 테마(앞쪽 쉼표 · 공백은 건너뜀)만 <b>로 감싼다. 맨 앞 테마를 지우면 두 번째 테마가 바로 굵어진다. 글자는 그대로이고 모양만 바뀐다.
        const HEAD = /^([\s,，]*)([^\s,，](?:[^,，]*[^\s,，])?)/;
        function parts(text) { const match = HEAD.exec(text); return match ? [match[1], match[2], text.slice(match[0].length)] : [text, '', '']; }
        function render(text) {
            const [before, head, after] = parts(text);
            box.textContent = '';
            if (before) box.append(document.createTextNode(before));
            if (head) { const bold = document.createElement('b'); bold.textContent = head; box.append(bold); }
            if (after) box.append(document.createTextNode(after));
        }
        // 지금 모양이 이미 맞는지(맞으면 다시 그리지 않아 입력 중 커서가 흔들리지 않는다)
        function shapeOk(text) {
            const [before, head, after] = parts(text), kids = [...box.childNodes];
            const expected = [before && ['#text', before], head && ['B', head], after && ['#text', after]].filter(Boolean);
            return kids.length === expected.length && kids.every((node, i) => (node.nodeType === 3 ? '#text' : node.tagName) === expected[i][0] && node.textContent === expected[i][1]);
        }
        function caretOffset() {
            const selection = getSelection();
            if (!selection.rangeCount || !box.contains(selection.anchorNode)) return null;
            const range = document.createRange(); range.selectNodeContents(box); range.setEnd(selection.anchorNode, selection.anchorOffset);
            return range.toString().length;
        }
        function setCaret(offset) {
            const selection = getSelection(), range = document.createRange(), walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
            let left = offset, node;
            while ((node = walker.nextNode())) { if (left <= node.data.length) { range.setStart(node, left); range.collapse(true); selection.removeAllRanges(); selection.addRange(range); return; } left -= node.data.length; }
            range.selectNodeContents(box); range.collapse(false); selection.removeAllRanges(); selection.addRange(range);
        }
        function refresh() {
            let text = textOf(), caret = box.contains(getSelection().anchorNode) ? caretOffset() : null;
            if (text.length > maxLength) { text = text.slice(0, maxLength); if (caret != null) caret = Math.min(caret, maxLength); }
            if (shapeOk(text)) return;
            render(text); if (caret != null) setCaret(caret);
        }
        box.addEventListener('compositionstart', () => { composing = true; });
        box.addEventListener('compositionend', () => { composing = false; refresh(); });
        box.addEventListener('input', () => { if (!composing) refresh(); });
        box.addEventListener('beforeinput', event => { if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') event.preventDefault(); });
        box.addEventListener('paste', event => {
            event.preventDefault();
            const text = (event.clipboardData?.getData('text/plain') || '').replace(/[\r\n]+/g, ' ');
            document.execCommand('insertText', false, text);
        });
        box.addEventListener('focus', () => { focusValue = textOf().trim(); });
        box.addEventListener('blur', () => { const next = textOf().trim(); render(textOf()); if (next !== focusValue) box.dispatchEvent(new Event('change', { bubbles: true })); focusValue = next; });
        Object.defineProperty(box, 'value', { get: () => textOf(), set: next => { render(String(next ?? '').replace(/[\r\n]+/g, ' ').slice(0, maxLength)); focusValue = textOf().trim(); } });
        Object.defineProperty(box, 'disabled', { get: () => box.getAttribute('aria-disabled') === 'true', set: off => { box.setAttribute('aria-disabled', String(!!off)); box.contentEditable = off ? 'false' : mode; box.classList.toggle('disabled', !!off); } });
        box.value = value;
        return box;
    }
    window.ThemeInput = { create };
})();
