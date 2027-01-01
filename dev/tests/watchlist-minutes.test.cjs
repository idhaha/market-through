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
    assert.deepEqual(amount, [[601, 30], [602, 20], [603, 20], [701, 10]], '비어 있던 602분의 거래대금을 603분에 몰지 않고 두 분에 반씩 나눈다(2026-12-29)');
    assert.deepEqual(store.read('000001', '20261228').estimated, [602, 603]);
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

test('다시 시작해도 파일에서 읽고, 새 날의 첫 기록이 들어올 때 보관 일수(오늘 포함)보다 오래된 파일만 지운다', () => {
    const directory = tmp();
    const first = createWatchlistMinutes({ directory, keep: 7 });
    first.recordTicks('20261224', 600, [tick('000001', 1000, 100)]);
    first.recordTicks('20261224', 601, [tick('000001', 1010, 150)]);
    const again = createWatchlistMinutes({ directory, keep: 7 });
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

test('기본 보관은 6개월(125거래일 파일)이라 지난 몇 달의 기록이 새 날 기록에도 남고, 읽은 날은 4일치까지만 메모리에 둔다', () => {
    const directory = tmp(), store = createWatchlistMinutes({ directory });
    const old = [];
    for (let i = 0; i < 126; i++) old.push(new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10).replaceAll('-', ''));
    for (const day of old) fs.writeFileSync(path.join(directory, day + '.jsonl'), JSON.stringify(['t', 600, '000001', 1000, 1000, 1000, 1, 1, null]) + '\n');
    store.recordTicks('20261228', 600, [tick('000001', 2000, 10)]);
    assert.equal(fs.readdirSync(directory).length, 125);
    assert.equal(fs.existsSync(path.join(directory, old[1] + '.jsonl')), false);
    assert.equal(fs.existsSync(path.join(directory, old[2] + '.jsonl')), true);
    for (const day of old.slice(-10)) assert.equal(store.read('000001', day).candles.length, 1);
    assert.equal(store._stores.size, 4);
    assert.equal(store.read('000001', '20261228').candles.length, 1, '버린 날은 파일에서 다시 읽는다');
});

test('08:00 앞의 기준 줄은 봉으로 그리지 않고 첫 분의 시가 · 거래대금 계산에만 쓴다(과거 자료 채우기)', () => {
    const directory = tmp();
    fs.writeFileSync(path.join(directory, '20261201.jsonl'), [['t', 479, '000001', 1000, 1000, 1000, 0, 0, null], ['t', 480, '000001', 1100, 1100, 1000, 10, 11, null]].map(row => JSON.stringify(row)).join('\n') + '\n');
    const read = createWatchlistMinutes({ directory }).read('000001', '20261201');
    assert.deepEqual(read.candles, [[480, 1000, 1100, 1000, 1100]]);
    assert.deepEqual(read.amount, [[480, 11]]);
});

test('과거 채우기 줄에 실제 시가 · 고가 · 저가가 있으면 그 값으로 봉을 만들어, 갭 상승 뒤 밀린 봉을 양봉으로 보지 않는다', () => {
    const directory = tmp();
    fs.writeFileSync(path.join(directory, '20261201.jsonl'), [['t', 539, '000001', 1000, 1000, 1000, 10, 10, null, 1000, 1000, 1000], ['t', 540, '000001', 1100, 1200, 1000, 20, 30, null, 1150, 1200, 1090]].map(row => JSON.stringify(row)).join('\n') + '\n');
    const read = createWatchlistMinutes({ directory }).read('000001', '20261201');
    assert.deepEqual(read.candles[1], [540, 1150, 1200, 1090, 1100]);
    assert.deepEqual(read.amount, [[540, 20]]);
});

test('과거 채우기의 거래 없던 분 줄(시가 0)은 봉을 만들지 않아, 분봉 묶음의 시가가 앞 종가가 되지 않는다', () => {
    const directory = tmp();
    fs.writeFileSync(path.join(directory, '20261201.jsonl'), [['t', 539, '000001', 1000, 1000, 1000, 10, 10, null, 0, 0, 0], ['t', 540, '000001', 1100, 1200, 1000, 20, 30, null, 1150, 1200, 1090]].map(row => JSON.stringify(row)).join('\n') + '\n');
    const read = createWatchlistMinutes({ directory }).read('000001', '20261201');
    assert.deepEqual(read.candles, [[540, 1150, 1200, 1090, 1100]]);
    assert.deepEqual(read.amount, [[540, 20]]);
});

test('과거 1분봉으로 채운 종목은 다른 저장 자료로 메우지 않는다', () => {
    const directory = tmp();
    fs.writeFileSync(path.join(directory, '20261201.jsonl'), [['t', 539, '000001', 1000, 1000, 1000, 10, 10, null, 0, 0, 0], ['t', 540, '000001', 1100, 1200, 1000, 20, 30, null, 1150, 1200, 1090]].map(row => JSON.stringify(row)).join('\n') + '\n');
    const store = createWatchlistMinutes({ directory, supplement: () => [{ minute: 538, price: 990, volume: 1 }, { minute: 539, price: 1000, volume: 5000 }] });
    const read = store.read('000001', '20261201');
    assert.deepEqual(read.candles, [[540, 1150, 1200, 1090, 1100]]);
    assert.deepEqual(read.amount, [[540, 20]]);
});

test('최고값은 20일이 넘어도 남고, 돌파 비교는 앞선 최대 240거래일(화면의 기간 선택)이다', () => {
    const store = createWatchlistMinutes({ directory: tmp() });
    const days = store.priorOpenDays('20261228', 100);
    assert.equal(days.length, 100);
    assert.equal(store.priorOpenDays('20261228', 240).length, 240);
    assert.equal(store.priorOpenDays('20261228', 999).length, 240);
    for (let i = 0; i < 40; i++) store.setMaxima(new Date(Date.UTC(2026, 7, 1) + i * 86400000).toISOString().slice(0, 10).replaceAll('-', ''), '000001', [1, 1, 1, 1, 1]);
    assert.equal(store.hasMaxima('20260801', '000001'), true);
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

// ---- 거래대금 돌파(2026-12-29) ----
// 앞선 날의 최고값은 키움 1분봉에서 뽑아 setMaxima로 넣어 두고(밤 수집, amount-max-collect.js), 오늘 분봉은 표 조회 기록으로 판정한다.
const holiday = date => date !== '2026-12-25'; // 12/25(금)은 휴장일, 주말은 모듈이 직접 쉬는 날로 본다
const kiwoomRow = (time, price, qty) => ({ cntr_tm: '20261224' + time, cur_prc: '-' + price, trde_qty: String(qty), open_pric: String(price), high_pric: String(price), low_pric: String(price) });

test('키움 1분봉 → 분봉 크기별 하루 최고 거래대금: 분마다 |종가| × 거래량(백만원), 08:00~20:00만, 크기별로 묶은 합의 최댓값', () => {
    const store = createWatchlistMinutes({ directory: tmp() });
    // 10:00 100만원 · 10:01 300만원 · 10:02 200만원 · 10:03 500만원 · 07:59(장 밖) 9000만원 · 20:01(장 밖)
    const rows = [kiwoomRow('1000', 1000, 1000), kiwoomRow('1001', 1000, 3000), kiwoomRow('1002', 1000, 2000), kiwoomRow('1003', 1000, 5000), kiwoomRow('0759', 1000, 90000), kiwoomRow('2001', 1000, 90000)];
    // 1분 500 · 2분 [600~601]=400 [602~603]=700 → 700 · 3분 [600~602]=600 [603]=500 → 600 · 5분 [600~604] 1100 · 10분 1100
    assert.deepEqual(store.maximaOf(rows), [5, 7, 6, 11, 11]);
    assert.deepEqual(store.maximaOf([]), [0, 0, 0, 0, 0]);
    assert.deepEqual(store.maximaOf(null), [0, 0, 0, 0, 0]);
    assert.deepEqual(store.maximaOf([{ cntr_tm: '20261224100000', cur_prc: 'x', trde_qty: '5' }]), [0, 0, 0, 0, 0], '숫자가 아닌 값은 건너뛴다');
});

test('거래대금 돌파: 최고값은 파일에 남고, 500일치보다 오래된 값부터 지우며, 종목 · 날짜 형식이 틀리면 받지 않는다', () => {
    const directory = tmp(), store = createWatchlistMinutes({ directory, openDate: holiday });
    assert.equal(store.setMaxima('20261224', '000001', [1, 2, 3, 4, 5]), true);
    assert.equal(store.hasMaxima('20261224', '000001'), true); assert.equal(store.hasMaxima('20261224', '000002'), false);
    for (const bad of [['2026-12-24', '000001', [1, 2, 3, 4, 5]], ['20261224', 'abc', [1, 2, 3, 4, 5]], ['20261224', '000001', [1, 2]], ['20261224', '000001', [1, 2, 3, 4, NaN]]]) assert.equal(store.setMaxima(...bad), false);
    assert.deepEqual(createWatchlistMinutes({ directory }).maxima('20261224'), { '000001': [1, 2, 3, 4, 5] }, '재시작 뒤에도 같은 값');
    const long = createWatchlistMinutes({ directory: tmp() }), days = [];
    for (let i = 0; days.length < 504; i++) { const dashed = new Date(Date.parse('2026-10-01T00:00:00Z') + i * 86400000).toISOString().slice(0, 10); if (![0, 6].includes(new Date(dashed + 'T00:00:00Z').getUTCDay())) days.push(dashed.replaceAll('-', '')); }
    for (const day of days) long.setMaxima(day, '000001', [1, 1, 1, 1, 1]);
    assert.deepEqual(days.slice(0, 4).map(day => long.maxima(day)), [null, null, null, null], '가장 오래된 4일은 지워진다');
    assert.ok(days.slice(4).every(day => long.hasMaxima(day, '000001')), '최근 500일치는 남는다');
});

test('거래대금 돌파: 밤 수집이 채울 종목(표에 보인 종목)을 파일에 남기고, 열흘 넘게 안 보인 종목은 뺀다', () => {
    const directory = tmp(), store = createWatchlistMinutes({ directory });
    store.touchMembers('20261224', ['000001', '000002', 'abc']);
    assert.deepEqual(store.members().sort(), ['000001', '000002'], '형식이 틀린 코드는 받지 않는다');
    const file = path.join(directory, 'amount-max.json'), before = fs.statSync(file).mtimeMs;
    store.touchMembers('20261224', ['000001', '000002']);
    assert.equal(fs.statSync(file).mtimeMs, before, '바뀐 것이 없으면 다시 쓰지 않는다(표 조회마다 호출한다)');
    assert.deepEqual(createWatchlistMinutes({ directory }).members().sort(), ['000001', '000002'], '재시작 뒤에도');
    store.touchMembers('20261230', ['000003']);
    assert.deepEqual(store.members().sort(), ['000001', '000002', '000003'], '엿새 전에 본 종목은 남는다');
    store.touchMembers('20270105', ['000003']);
    assert.deepEqual(store.members(), ['000003'], '열흘 넘게 안 보인 종목은 빠진다');
});

test('거래대금 돌파: 오늘 분봉의 거래대금이 앞선 날의 최고보다 크고 양봉일 때만 통과한다(음봉 · 같은 값 · 시가와 같은 종가는 탈락)', () => {
    const store = createWatchlistMinutes({ directory: tmp(), openDate: holiday });
    for (const code of ['000001', '000002', '000003', '000004']) store.setMaxima('20261224', code, [120, 130, code === '000003' ? 300 : 200, 250, 250]);
    // 000001: 3분봉 [600~602] 거래대금 300, 시가 2000 → 종가 2020(양봉) / 000002: 같은 300인데 2000 → 1980(음봉) / 000003: 앞선 날 최고 300과 같다 / 000004: 300인데 종가 = 시가(도지)
    const today = { '000001': [2000, 2010, 2020], '000002': [2000, 1990, 1980], '000003': [2000, 2010, 2020], '000004': [2000, 2010, 2000] };
    for (const code of Object.keys(today)) for (let i = 0; i < 3; i++) store.recordTicks('20261228', 600 + i, [tick(code, today[code][i], [1000, 1150, 1300][i])]);
    const verdict = code => store.amountBreak(code, '20261228', { size: 3, days: 5 });
    const first = verdict('000001');
    assert.deepEqual([first.pass, first.reason, first.prior, first.covered], [true, 'ok', 200, 1]);
    assert.deepEqual(first.bar, { minute: 600, open: 2000, close: 2020, amount: 300 });
    assert.equal(verdict('000002').pass, false, '음봉');
    assert.equal(verdict('000003').pass, false, '같은 값은 돌파가 아니다');
    assert.equal(verdict('000004').pass, false, '종가 = 시가는 양봉이 아니다');
    // 분봉 크기를 바꾸면 같은 날 자료로 다시 판정한다: 1분봉 최고는 120이고 오늘 1분봉은 150 → 000001 통과
    assert.equal(store.amountBreak('000001', '20261228', { size: 1, days: 5 }).pass, true);
    assert.equal(store.amountBreak('000001', '20261228', { size: 7, days: 5 }).pass, false, '목록에 없는 분봉 크기');
});

test('거래대금 돌파: 비교할 앞선 날의 값이 없으면 통과가 아니라 \'비교 자료 없음\', 오늘 기록이 없으면 \'기록 없음\'이다', () => {
    const store = createWatchlistMinutes({ directory: tmp(), openDate: holiday });
    store.setMaxima('20261224', '000001', [120, 130, 200, 250, 250]);
    store.recordTicks('20261228', 600, [tick('000001', 2000, 1000), tick('000009', 2000, 1000)]);
    store.recordTicks('20261228', 601, [tick('000001', 2010, 5000), tick('000009', 2010, 5000)]);
    assert.equal(store.amountBreak('000009', '20261228', { size: 3, days: 5 }).reason, 'no-prior', '앞선 날 값이 없는 종목(막 편입한 종목 등)');
    assert.equal(store.amountBreak('000009', '20261228', { size: 3, days: 5 }).pass, false);
    assert.equal(store.amountBreak('000001', '20261228', { size: 3, days: 5 }).pass, true);
    assert.equal(store.amountBreak('000008', '20261228', { size: 3, days: 5 }).reason, 'no-today');
    assert.equal(store.amountBreak('000001', '20261229', { size: 3, days: 5 }).reason, 'no-today', '그날 기록이 없는 날');
});

test('거래대금 돌파: 기간(N거래일)은 휴장일 · 주말을 건너뛰고 세며, 240거래일까지만 쓴다', () => {
    const store = createWatchlistMinutes({ directory: tmp(), openDate: holiday });
    assert.deepEqual(store.priorOpenDays('20261228', 2), ['20261224', '20261223'], '12/25 휴장 · 12/26~27 주말');
    assert.deepEqual(store.priorOpenDays('20261228', 240).length, 240, '비교는 최대 240거래일');
    const open = createWatchlistMinutes({ directory: tmp() });
    assert.deepEqual(open.priorOpenDays('20261228', 2), ['20261225', '20261224'], '달력을 모르면 주말만 쉰다');
    // N=1이면 12/24만 비교한다. 12/23에 더 큰 값이 있어도 N=2 전까지는 보지 않는다.
    store.setMaxima('20261224', '000001', [120, 120, 120, 120, 120]);
    store.setMaxima('20261223', '000001', [2000, 2000, 2000, 2000, 2000]);
    store.recordTicks('20261228', 600, [tick('000001', 2000, 1000)]);
    store.recordTicks('20261228', 601, [tick('000001', 2010, 2500)]);                   // 오늘 1분 1500
    assert.equal(store.amountBreak('000001', '20261228', { size: 1, days: 1 }).pass, true);
    assert.equal(store.amountBreak('000001', '20261228', { size: 1, days: 2 }).pass, false, '2일이면 12/23의 2000을 넘어야 한다');
    assert.equal(store.amountBreak('000001', '20261228', { size: 1, days: 2 }).covered, 2);
    assert.equal(store.amountBreak('000001', '20261228', { size: 1, days: 3 }).covered, 2, '값이 없는 날은 건너뛰고 있는 날만 쓴다');
});

test('거래대금 돌파 판정: 표를 조회하지 않아 비어 있던 분의 거래대금을 한 분에 몰지 않는다(몰았다면 실제보다 크게 잡혀 틀리게 통과했다)', () => {
    const store = createWatchlistMinutes({ directory: tmp() });
    store.setMaxima('20261224', '000001', [500, 500, 500, 500, 500]);
    // 10:00(600) 누적 100 → 10:02(602) 누적 1,100: 한 분이 비어 있고 그 사이 +1,000이 났다. 어느 분에 났는지는 모른다.
    store.recordTicks('20261228', 600, [tick('000001', 1000, 100)]);
    store.recordTicks('20261228', 602, [tick('000001', 1100, 1100)]);
    assert.deepEqual(store.read('000001', '20261228').amount, [[601, 500], [602, 500]], '차트에는 두 분에 반씩');
    const hit1 = store.amountBreak('000001', '20261228', { size: 1, days: 10 });
    assert.equal(hit1.pass, false, '몰아서 1,000으로 잡으면 앞선 날 최고 500을 넘겨 틀리게 통과한다. 나눠 넣은 값은 판정에 더하지 않는다');
    // 정상으로 한 분씩 받은 분은 그대로 판정한다.
    store.recordTicks('20261228', 603, [tick('000001', 1110, 1700)]);   // +600(실제 603분 거래대금)
    const hit2 = store.amountBreak('000001', '20261228', { size: 1, days: 10 });
    assert.equal(hit2.pass, true); assert.equal(hit2.bar.minute, 603); assert.equal(hit2.bar.amount, 600);
});

test('기록이 비어 있는 분은 다른 저장 자료(등록 종목의 체결강도 가격 · 거래량)로 채워 거래대금 돌파를 제때 잡는다(2026-12-29)', () => {
    const day = '20261228';
    // 표를 닫아 둔 10:00~10:10(600~610분)은 기록이 없고, 12:15에야 기록이 다시 시작한다.
    const extra = [];
    for (let minute = 600; minute <= 610; minute++) extra.push({ minute, price: 1000 + (minute >= 604 ? 20 : 0), volume: 1000 + (minute - 600) * 10 + (minute >= 604 ? 2000 : 0) }); // 누적 거래량: 604분에 2,000주가 한꺼번에 체결
    const store = createWatchlistMinutes({ directory: tmp(), supplement: (code, when) => code === '000001' && when === day ? extra : [] });
    store.setMaxima('20261224', '000001', [500, 500, 500, 500, 500]);
    store.setMaxima('20261224', '000002', [500, 500, 500, 500, 500]);
    store.recordTicks(day, 735, [tick('000001', 1100, 9000), tick('000002', 1100, 9000)]);
    store.recordTicks(day, 736, [tick('000001', 1110, 9100), tick('000002', 1110, 9100)]);
    const read = store.read('000001', day);
    assert.equal(read.candles.filter(row => row[0] >= 601 && row[0] <= 610).length, 10, '비어 있던 601~610분 봉이 채워진다');
    const filled = read.amount.find(row => row[0] === 604);
    assert.ok(filled && Math.abs(filled[1] - 2010 * 1020 / 1e6) < 1e-9, '604분 거래대금 = 거래량 차이(2,010주) × 가격(1,020): ' + JSON.stringify(filled));
    // 1분봉 판정: 604분(약 2.05백만원)만 앞선 날 최고(2백만원)를 넘는다
    store.setMaxima('20261224', '000001', [2, 2, 2, 2, 2]);
    const hit = store.amountBreak('000001', day, { size: 1, days: 10 });
    assert.equal(hit.pass, true); assert.equal(hit.bar.minute, 604, '12:15가 아니라 거래가 터진 10:04분에 잡힌다');
    // 다른 종목(보충 자료 없음)은 지금까지처럼 기록된 분만 본다
    assert.deepEqual(store.read('000002', day).candles.map(row => row[0]), [735, 736]);
    // 이미 기록된 분은 보충 자료가 덮지 않는다
    const store2 = createWatchlistMinutes({ directory: tmp(), supplement: () => [{ minute: 600, price: 900, volume: 100 }, { minute: 601, price: 900, volume: 900 }] });
    store2.recordTicks(day, 600, [tick('000001', 1000, 100)]); store2.recordTicks(day, 601, [tick('000001', 1010, 130)]);
    assert.deepEqual(store2.read('000001', day).amount, [[601, 30]], '실제 기록의 값 그대로');
});
