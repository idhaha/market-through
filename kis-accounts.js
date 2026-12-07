'use strict';
// 한투 계좌(앱키) 나누기 (2026-12-07). 한투 호출 한도 · 실시간 구독 한도는 계좌(앱키) 단위라서
// 종목수급(1초 순환 REST · 프로그램 실시간)은 새 계좌(_46)로, 나머지(차트 · 대주 · 시장수급 등)는 기존 계좌(_98)로 나눈다.
// 변수 이름: EFRIEND_APPKEY_98 · EFRIEND_SECRETKEY_98(기존. _98이 없으면 예전 이름 EFRIEND_APPKEY · EFRIEND_SECRETKEY를 같은 계좌로 본다: 아직 이름을 안 바꾼 서버용),
// EFRIEND_APPKEY_46 · EFRIEND_SECRETKEY_46(종목수급 전용). 도메인은 EFRIEND_DOMAIN 하나를 함께 쓴다.
// _46이 없으면 종목수급도 기존 계좌를 그대로 쓴다(이전과 같은 동작).
const text = value => String(value || '').trim();
// 실시간 프로그램 구독의 종목 수 상한은 종목수급 등록 상한(supply-limits.js MAX_STOCKS)과 같은 값이다(2026-12-07).
// 계좌(연결)마다 나눠 맡기므로(올림 나눗셈) 필요한 계좌 수는 MAX_STOCKS / KIS_CONNECTION_LIMIT를 올림한 만큼이다.
const { MAX_STOCKS } = require('./supply-limits');
const KIS_CONNECTION_LIMIT = 41; // 한투가 연결(앱키) 하나에 허용하는 실시간 구독 건수(증권사 규정)

function mainAccount(env) {
    return {
        domain: text(env.EFRIEND_DOMAIN),
        appKey: text(env.EFRIEND_APPKEY_98) || text(env.EFRIEND_APPKEY),
        secretKey: text(env.EFRIEND_SECRETKEY_98) || text(env.EFRIEND_SECRETKEY)
    };
}
function supplyAccount(env) {
    const main = mainAccount(env), appKey = text(env.EFRIEND_APPKEY_46), secretKey = text(env.EFRIEND_SECRETKEY_46);
    // 앱키 · 시크릿 둘 다 있고 기존 계좌와 다를 때만 따로 쓴다(같은 키를 두 번 넣어 큐만 둘로 나뉘는 일을 막는다).
    if (appKey && secretKey && appKey !== main.appKey) return { ...main, appKey, secretKey, separate: true };
    return { ...main, separate: false };
}
// 실시간(프로그램 수급) 연결에 쓸 계좌 목록. 앱키마다 연결 하나 · 연결마다 41종목이라 계좌가 많을수록 구독을 더 받되, 모두 합쳐 MAX_STOCKS까지만 쓴다.
// 순서: 종목수급 전용(_46) → 기존(_98) → 그 밖의 EFRIEND_APPKEY_<숫자> · EFRIEND_SECRETKEY_<숫자> 계좌(숫자 순). 같은 앱키는 한 번만 넣는다.
// 종목이 41개 이하면 첫 계좌 연결 하나만 열린다.
function realtimeAccounts(env) {
    const main = mainAccount(env), supply = supplyAccount(env), seen = new Set(), list = [];
    const add = account => { if (account.appKey && account.secretKey && !seen.has(account.appKey)) { seen.add(account.appKey); list.push({ domain: account.domain, appKey: account.appKey, secretKey: account.secretKey }); } };
    add(supply); add(main);
    const suffixes = Object.keys(env).map(name => /^EFRIEND_APPKEY_(\d+)$/.exec(name)?.[1]).filter(Boolean).sort((x, y) => Number(x) - Number(y));
    for (const suffix of suffixes) add({ domain: main.domain, appKey: text(env['EFRIEND_APPKEY_' + suffix]), secretKey: text(env['EFRIEND_SECRETKEY_' + suffix]) });
    return list;
}
// 서버 시작 때 남기는 계좌 점검 줄(키 값은 쓰지 않고 있고 없음만 적는다). 빠지거나 반쪽인 계좌를 바로 알아보게 한다.
function accountLines(env) {
    const lines = [], main = mainAccount(env), supply = supplyAccount(env), has = (a, b) => !!text(env[a]) || !!text(env[b]);
    if (!main.domain) lines.push('[한투 계좌] 경고: EFRIEND_DOMAIN이 없어 한투 호출이 모두 실패합니다.');
    if (!main.appKey || !main.secretKey) lines.push('[한투 계좌] 경고: 기존 계좌(EFRIEND_APPKEY_98 · EFRIEND_SECRETKEY_98 또는 EFRIEND_APPKEY · EFRIEND_SECRETKEY)가 없거나 반쪽이라 차트 · 대주 · 시장수급 호출이 실패합니다.');
    const half = has('EFRIEND_APPKEY_46', 'EFRIEND_SECRETKEY_46') && !(text(env.EFRIEND_APPKEY_46) && text(env.EFRIEND_SECRETKEY_46));
    if (half) lines.push('[한투 계좌] 경고: EFRIEND_APPKEY_46 · EFRIEND_SECRETKEY_46 중 하나만 있어 종목수급 전용 계좌를 쓰지 않습니다.');
    const accounts = realtimeAccounts(env);
    const tail = `실시간 연결 ${accounts.length}개(${Math.min(MAX_STOCKS, accounts.length * KIS_CONNECTION_LIMIT)}종목까지).`;
    lines.push(supply.separate
        ? `[한투 계좌] 종목수급은 전용 계좌(_46)와 별도 호출 큐를 쓰고, 나머지는 기존 계좌를 씁니다. ${tail}`
        : `[한투 계좌] 종목수급 전용 계좌(_46)가 없어 모든 한투 호출이 계좌 하나와 큐 하나를 씁니다. ${tail}`);
    return lines;
}
module.exports = { mainAccount, supplyAccount, realtimeAccounts, accountLines, KIS_CONNECTION_LIMIT };
