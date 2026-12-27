'use strict';
// 전고 돌파 표 조회 때 남기는 분 기록(2026-12-28, 멀티 차트): 분별 거래대금 · 분봉 · 프로그램, 표를 열지 않은 시간 · 다음 거래일 정리.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createWatchlistMinutes } = require('../../watchlist-minutes');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wl-minutes-'));
const tick = (code, price, amount, extra = {}) => ({ code, price, high: price + 50, low: price - 50, qty: amount * 10, amount, strength: 110, ...extra });

test('거래대금은 바로 앞 기록과 2분 안일 때만 차이로 남기고, 첫 기록 · 표를 열지 않은 시간 뒤 첫 기록은 막대로 만들지 않는다', () => {
    const store = createWatchlistMinutes({ directory: tmp() });
    store.recordTicks('20261228', 600, [tick('000001', 1000, 100)]);   // 10:00 첫 기록(앞이 없다)
    store.recordTicks('20261228', 601, [tick('000001', 1010, 130)]);   // +30
    store.recordTicks('20261228', 603, [tick('000001', 1020, 170)]);   // 2분 간격: +40
    store.recordTicks('20261228', 700, [tick('000001', 1100, 900)]);   // 표를 닫아 둔 97분 뒤: 막대 없음
    store.recordTicks('20261228', 701, [tick('000001', 1105, 910)]);   // +10
    const { amount, strength } = store.read('000001', '20261228');
    assert.deepEqual(amount, [[601, 30], [603, 40], [701, 10]]);
    assert.equal(strength.length, 5);
});

test('분봉: 시가는 앞 기록의 현재가, 당일 고가 · 저가가 바뀐 분에는 그 값이 고가 · 저가에 반영된다. 같은 분 기록은 덮어쓴다', () => {
    const store = createWatchlistMinutes({ directory: tmp() });
    store.recordTicks('20261228', 600, [{ code: '000001', price: 1000, high: 1050, low: 990, qty: 1, amount: 1, strength: 100 }]);
    store.recordTicks('20261228', 601, [{ code: '000001', price: 1010, high: 1080, low: 990, qty: 2, amount: 2, strength: 101 }]); // 당일 고가가 1050 → 1080
    store.recordTicks('20261228', 601, [{ code: '000001', price: 1012, high: 1080, low: 990, qty: 3, amount: 3, strength: 102 }]); // 같은 분 다시 조회
    store.recordTicks('20261228', 602, [{ code: '000001', price: 1005, high: 1080, low: 970, qty: 4, amount: 4, strength: 99 }]);  // 당일 저가가 990 → 970
    const { candles } = store.read('000001', '20261228');
    assert.deepEqual(candles, [[600, 1000, 1000, 1000, 1000], [601, 1000, 1080, 1000, 1012], [602, 1012, 1012, 970, 1005]]);
});

test('프로그램: 기록한 종목만 남기고 분마다 가장 늦은 줄을 원 단위로 바꿔 돌려준다. 거래 시간 밖 · 지금보다 뒤의 줄은 버린다', () => {
    const store = createWatchlistMinutes({ directory: tmp() });
    assert.equal(store.recordProgram('20261228', '000001', [{ tm: '100000', prm_netprps_amt: '+5' }], 700), 0, '전고 돌파 표가 기록하지 않은 종목은 남기지 않는다');
    store.recordTicks('20261228', 700, [tick('000001', 1000, 100)]);
    const rows = [{ tm: '100001', prm_netprps_amt: '+5' }, { tm: '100030', prm_netprps_amt: '+7' }, { tm: '101500', prm_netprps_amt: '--20' }, { tm: '235959', prm_netprps_amt: '+9' }, { tm: '075900', prm_netprps_amt: '+1' }];
    assert.equal(store.recordProgram('20261228', '000001', rows, 701), 2);
    assert.deepEqual(store.read('000001', '20261228').program, [[600, 7000000], [615, -20000000]]);
    assert.equal(store.recordProgram('20261228', '000001', rows, 701), 0, '같은 값은 다시 쓰지 않는다');
});

test('범위 밖 분 · 형식이 틀린 코드는 받지 않는다', () => {
    const store = createWatchlistMinutes({ directory: tmp() });
    assert.equal(store.recordTicks('20261228', 479, [tick('000001', 1000, 1)]), 0);
    assert.equal(store.recordTicks('20261228', 1201, [tick('000001', 1000, 1)]), 0);
    assert.equal(store.recordTicks('20261228', 600, [tick('12', 1000, 1), tick('000001', 0, 1)]), 0);
});

test('다시 시작해도 파일에서 읽고, 새 날의 첫 기록이 들어올 때 최근 7일(오늘 포함)보다 오래된 파일만 지운다', () => {
    const directory = tmp();
    const first = createWatchlistMinutes({ directory });
    first.recordTicks('20261224', 600, [tick('000001', 1000, 100)]);
    first.recordTicks('20261224', 601, [tick('000001', 1010, 150)]);
    const again = createWatchlistMinutes({ directory });
    assert.deepEqual(again.read('000001', '20261224').amount, [[601, 50]], '재시작 뒤에도 같은 값');
    // 거래일 파일 8개를 만든다(12/16 ~ 12/28 중 8일). 새 날을 기록하면 오래된 것부터 지워 7개만 남는다.
    for (const day of ['20261216', '20261217', '20261218', '20261221', '20261222', '20261223']) fs.writeFileSync(path.join(directory, day + '.jsonl'), '');
    assert.equal(fs.readdirSync(directory).length, 7);
    again.recordTicks('20261228', 600, [tick('000001', 2000, 10)]);
    assert.equal(fs.readdirSync(directory).length, 7, '오늘 포함 7개');
    assert.equal(fs.existsSync(path.join(directory, '20261216.jsonl')), false, '가장 오래된 날은 지운다');
    assert.equal(fs.existsSync(path.join(directory, '20261217.jsonl')), true, '7일 안의 날은 남긴다');
    assert.deepEqual(again.read('000001', '20261224').amount, [[601, 50]], '지난 날 자료도 그대로 읽힌다(날짜를 골라 볼 수 있다)');
});

test('오늘 거래가 아직 없는 종목(거래량 0)은 어제 종가를 기록하지 않고, 거래가 생기면 그때부터 남긴다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-zero-'));
    const store = createWatchlistMinutes({ directory: dir, keep: 7 });
    assert.equal(store.recordTicks('20261228', 481, [{ code: '100090', price: 9830, high: null, low: null, qty: 0, amount: 0, strength: 0 }]), 0);
    assert.deepEqual(store.read('100090', '20261228').candles, [], '거래 전 값은 봉을 만들지 않는다');
    assert.equal(store.recordTicks('20261228', 483, [{ code: '100090', price: 9900, high: 9950, low: 9880, qty: 120, amount: 11, strength: 90 }]), 1);
    assert.equal(store.read('100090', '20261228').candles.length, 1);
    fs.rmSync(dir, { recursive: true, force: true });
});
