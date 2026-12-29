// 테마 색(2026-12-29): 멀티 트래킹 · 멀티 차트의 테마 테두리와 순위 표의 테마 칸 배경이 같은 색을 쓰도록 팔레트와 고르는 규칙을 한 곳에 둔다.
// 색 번호는 서버 설정(multiTracking['theme-colors'])에 { 테마: 번호 }로 저장된다. 이 파일은 계산만 하고 저장 · 화면은 부르는 쪽이 맡는다.
(() => {
    'use strict';
    // 색상(hue)이 고르게 떨어진 11색 + 회색. 화면에서 이웃한 테마끼리는 색상이 60도 이상 떨어지게 고른다(separate).
    const PALETTE = ['#dc2626', '#2563eb', '#16a34a', '#ca8a04', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#0d9488', '#a21caf', '#475569'];
    const HUES = [0, 221, 142, 45, 263, 190, 330, 84, 25, 173, 295, null]; // PALETTE와 같은 순서, 회색은 색상 없음
    const NONE = '#94a3b8';
    const hueGap = (x, y) => x == null || y == null ? (x === y ? 0 : 90) : Math.min(Math.abs(x - y), 360 - Math.abs(x - y));
    const indexOf = (colors, theme) => colors && Number.isInteger(colors[theme]) ? colors[theme] % PALETTE.length : null;
    const hexOf = (colors, theme) => theme ? (indexOf(colors, theme) == null ? NONE : PALETTE[indexOf(colors, theme)]) : NONE;
    // 새 테마의 색 번호: 가장 적게 쓰인 색(같으면 앞 번호)
    function assign(colors, theme) {
        const used = PALETTE.map((_, i) => Object.values(colors || {}).filter(value => value === i).length);
        return used.indexOf(Math.min(...used));
    }
    // 화면에 같이 보이는 테마들(themes, 보이는 순서)의 색: 저장된 색을 우선하되, 없거나 이미 쓴 색이거나 앞 테마와 색상이 60도 미만으로 비슷하면
    // 안 쓴 색 중 앞 · 뒤 테마와 가장 멀리 떨어진 색으로 옮긴다. 돌려주는 것은 { colors: 새 사본, changed }.
    function separate(stored, themes) {
        const colors = { ...(stored || {}) }, order = themes.filter(Boolean), chosen = new Map();
        let changed = false, previous = null;
        const keep = theme => indexOf(colors, theme);
        order.forEach((theme, position) => {
            let index = keep(theme);
            const used = new Set(chosen.values()), after = position + 1 < order.length ? keep(order[position + 1]) : null;
            const bad = index == null || used.has(index) || (previous != null && hueGap(HUES[index], HUES[previous]) < 60);
            if (bad) {
                const score = i => Math.min(previous == null ? 180 : hueGap(HUES[i], HUES[previous]), after == null ? 180 : hueGap(HUES[i], HUES[after]) * 1.01);
                const pool = PALETTE.map((_, i) => i).filter(i => !used.has(i));
                const best = (pool.length ? pool : PALETTE.map((_, i) => i)).sort((x, y) => score(y) - score(x) || x - y)[0];
                if (best !== index) { index = best; colors[theme] = best; changed = true; }
            }
            chosen.set(theme, index); previous = index;
        });
        return { colors, changed };
    }
    window.ThemePalette = { PALETTE, HUES, NONE, hueGap, hexOf, assign, separate };
})();
