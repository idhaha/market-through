'use strict';
// 순위 목록(거래대금 상위 · 실시간 조회 · 관심종목)의 'ETF 포함' 판정(2026-12-08). 시장 코드는 키움 ka10100의 marketCode다.
const isEtf = code => String(code) === '8';
const allowed = (code, includeEtf) => ['0', '10'].includes(String(code)) || (includeEtf && isEtf(code));
// 시장 코드를 알기 전에 이름으로 먼저 거르던 것(KODEX · TIGER). ETF를 포함할 때는 거르지 않는다.
const nameExcluded = (name, includeEtf) => !includeEtf && /^(KODEX|TIGER)/.test(String(name || ''));
module.exports = { isEtf, allowed, nameExcluded };
