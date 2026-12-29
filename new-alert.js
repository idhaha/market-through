'use strict';
/**
 * 새로 잡힌 종목 알림(2026-12-29): 전고 돌파 표와 멀티 차트가 "이번에 새로 들어온 종목"을 같이 깜박이게 한다. 서버가 한 곳에서 판정 · 기억하고
 * 두 화면은 서버가 알려 준 종목만 깜박인다(한쪽에서 눌러 확인하면 서버에 알려 다른 쪽도 멈춘다).
 * create(): 한 목록 추적기. 같은 조건(key)으로 처음 받은 목록은 기준으로만 삼아 깜박이지 않고, 그 뒤에 새로 들어온 종목만 켠다.
 * createBoard(onChange): 표 조건(snapshotKey)별 추적기 모음. 날이 바뀌면 새로 시작한다. 켜진 종목이 달라지면 onChange를 부른다(멀티 차트가 다시 읽게).
 */
function create() {
    let key = null, seen = new Set(), on = new Set();
    return {
        update(listKey, codes) {
            if (key !== listKey) { key = listKey; seen = new Set(codes); on = new Set(); return on; }
            const now = new Set(codes);
            for (const code of now) if (!seen.has(code)) { seen.add(code); on.add(code); }
            for (const code of [...on]) if (!now.has(code)) on.delete(code);
            return on;
        },
        has(code) { return on.has(code); },
        clear(code) { return on.delete(code); },
        list() { return [...on]; },
    };
}
function createBoard(onChange = () => {}) {
    const slots = new Map();
    const slotOf = (key, day) => { let slot = slots.get(key); if (!slot || slot.day !== day) { slot = { day, tracker: create() }; slots.set(key, slot); } return slot; };
    return {
        // 오늘 표를 새로 계산할 때마다 부른다. 켜진 종목 코드 배열을 돌려준다.
        update(key, day, codes) {
            const slot = slotOf(key, day), before = slot.tracker.list().sort().join();
            slot.tracker.update('live', codes);
            const list = slot.tracker.list();
            if (list.slice().sort().join() !== before) onChange();
            return list;
        },
        codes(key, day) { const slot = slots.get(key); return slot && slot.day === day ? slot.tracker.list() : []; },
        // 눌러서 확인: 모든 표 조건에서 그 종목의 깜박임을 끈다
        ack(code) { let any = false; for (const slot of slots.values()) if (slot.tracker.clear(code)) any = true; if (any) onChange(); return any; },
    };
}
module.exports = { create, createBoard };
