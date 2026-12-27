'use strict';
// 키움 ka10095 한 줄이 "오늘 거래된 값"인지 가리는 기준 하나(2026-12-28).
// 장이 열려도 거래가 아직 없는 종목(장 시작 직후 · 거래정지)은 현재가가 어제 종가이고, 날짜(dt)가 어제이거나 거래량이 0이다.
// 이 값을 오늘 값처럼 쓰면 어제 전고 돌파 종목이 표에 남고, 분 기록 · 체결강도 저장에 어제 값이 섞인다.
// 전고 돌파 판정(watchlist-screen.js) · 멀티 차트 분 기록(watchlist-minutes.js) · 체결강도 수집(strength-service.js)이 모두 이 함수로 가린다.
//
// 반환:
//   'stale'    dt가 있는데 오늘이 아니다(어제 이전 값)
//   'unknown'  거래량 항목이 없거나 숫자가 아니다
//   'untraded' 거래량이 0이다(오늘 거래 없음)
//   'traded'   거래량이 0보다 크다
// 부호가 붙은 거래량('+5000' · '-5000')은 절대값으로 본다. today는 'YYYYMMDD'. 값을 안 주면 그 항목은 확인하지 않는다.
function tradeState({ volume, dt, today } = {}) {
    const day = dt ? String(dt) : '';
    if (day && today && day !== String(today)) return 'stale';
    const n = volume == null || String(volume).trim() === '' || !Number.isFinite(Number(volume)) ? null : Math.abs(Number(volume));
    if (n == null) return 'unknown';
    return n > 0 ? 'traded' : 'untraded';
}

module.exports = { tradeState };
