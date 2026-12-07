'use strict';
// 종목수급 상한 (2026-12-07). 아래 두 값이 이 프로젝트의 종목수 상한 전부다. 다른 곳에 숫자를 다시 적지 않는다.
// MAX_STOCKS: 종목수급에 등록할 수 있는 종목 수. 한투 외국인 · 기관 REST 순환, LS 종목선물 수집, 한투 실시간 프로그램 구독이
//   모두 등록 종목을 대상으로 하므로 이 값이 곧 순환 · 수집 · 구독의 최대 종목 수다. 늘릴 때는 이 값만 바꾼다
//   (실시간은 한투 연결 하나에 41건이라 계좌 수 × 41 ≥ MAX_STOCKS여야 한다: kis-accounts.js).
//   서버가 응답의 limits로 화면에 알려 주므로 화면 코드에는 이 숫자가 없다. 문서에 글로 적힌 숫자는 dev/tests/supply-limits.test.cjs가 지킨다.
// MAX_KEEP: 계속 저장(7거래일 정리 제외) 종목 수.
const MAX_STOCKS = 80, MAX_KEEP = 5;
module.exports = { MAX_STOCKS, MAX_KEEP };
