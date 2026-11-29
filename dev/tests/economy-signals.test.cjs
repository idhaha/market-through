// 경기 탭 '선행 신호' 판정 규칙 (public/economy-signals.js)
const assert = require('node:assert/strict');
const S = require('../../public/economy-signals.js');
const byId = id => S.INDICATORS.find(item => item.id === id);
const days = (month, values) => values.map((value, index) => ({ date: `${month}-${String(index + 1).padStart(2, '0')}`, value }));

// 달 평균과 달 이동
const avg = S.monthlyAverages([...days('2026-01', [1, 3]), { date: 'bad', value: 9 }, { date: '2026-02-01', value: 'x' }]);
assert.equal(avg.get('2026-01'), 2); assert.equal(avg.has('2026-02'), false);
assert.equal(S.shiftMonth('2026-01', -1), '2025-12'); assert.equal(S.shiftMonth('2025-12', 1), '2026-01');

// 10년 − 2년: 두 계열 모두 있는 날만
assert.deepEqual(S.differencePoints([{ date: '2026-01-02', value: 4.8 }, { date: '2026-01-03', value: 4.9 }], [{ date: '2026-01-02', value: 4.5 }]).map(p => [p.date, +p.value.toFixed(2)]), [['2026-01-02', 0.3]]);

// 낮을수록 좋은 지표(하이일드): 직전 3개월 평균보다 0.25%p 이상 벌어지면 악화, 좁혀지면 개선
const hy = (last) => S.monthlyAverages([...days('2026-01', [3]), ...days('2026-02', [3]), ...days('2026-03', [3]), ...days('2026-04', [last])]);
assert.equal(S.classify(byId('hy'), hy(3.3), '2026-04').state, 'bad');
assert.equal(S.classify(byId('hy'), hy(2.7), '2026-04').state, 'good');
assert.equal(S.classify(byId('hy'), hy(3.1), '2026-04').state, 'flat');
// 직전 3개월 중 하나라도 없으면 판정하지 않는다
assert.equal(S.classify(byId('hy'), S.monthlyAverages([...days('2026-03', [3]), ...days('2026-04', [4])]), '2026-04').state, null);

// 비율 판정(VIX): +15% 이상 악화
const vix = (last) => S.monthlyAverages([...days('2026-01', [20]), ...days('2026-02', [20]), ...days('2026-03', [20]), ...days('2026-04', [last])]);
assert.equal(S.classify(byId('vix'), vix(23), '2026-04').state, 'bad');
assert.equal(S.classify(byId('vix'), vix(16.9), '2026-04').state, 'good');
// 높을수록 좋은 지표(F&G): +10 이상 개선
const fg = (last) => S.monthlyAverages([...days('2026-01', [50]), ...days('2026-02', [50]), ...days('2026-03', [50]), ...days('2026-04', [last])]);
assert.equal(S.classify(byId('fg'), fg(61), '2026-04').state, 'good');
assert.equal(S.classify(byId('fg'), fg(39), '2026-04').state, 'bad');
// 수준 판정(금리차): 역전 악화, 0.5 이상 개선
const term = value => S.monthlyAverages(days('2026-04', [value]));
assert.equal(S.classify(byId('term'), term(-0.1), '2026-04').state, 'bad');
assert.equal(S.classify(byId('term'), term(0.24), '2026-04').state, 'flat');
assert.equal(S.classify(byId('term'), term(0.6), '2026-04').state, 'good');

// 신호판: 진행 중인 달을 포함한 최근 24개월, 지표마다 한 줄, 개수 요약
const board = S.buildBoard({ hy: [...days('2026-08', [3]), ...days('2026-09', [3]), ...days('2026-10', [3]), ...days('2026-11', [3.5])], term: days('2026-11', [0.2]) }, '2026-11-29');
assert.equal(board.months.length, 24); assert.equal(board.months[0], '2024-12'); assert.equal(board.months.at(-1), '2026-11'); assert.equal(board.current, '2026-11');
assert.equal(board.rows.length, S.INDICATORS.length);
assert.deepEqual(board.summary.at(-1), { month: '2026-11', good: 0, bad: 1, net: -1, total: 2 });
assert.equal(board.rows.find(row => row.indicator.id === 'vix').cells.every(cell => cell.value === null), true);
// 추세 판정(경기선행지수): 100 이상 + 상승 개선, 100 미만 + 하락 악화, 그 밖 보합, 전달 없으면 판정 안 함
const cli = (a, b) => S.monthlyAverages([...days('2026-03', [a]), ...days('2026-04', [b])]);
assert.equal(S.classify(byId('cli_us'), cli(100.2, 100.4), '2026-04').state, 'good');
assert.equal(S.classify(byId('cli_us'), cli(99.8, 99.6), '2026-04').state, 'bad');
assert.equal(S.classify(byId('cli_us'), cli(100.4, 100.2), '2026-04').state, 'flat');
assert.equal(S.classify(byId('cli_us'), cli(99.6, 99.8), '2026-04').state, 'flat');
assert.equal(S.classify(byId('cli_us'), S.monthlyAverages(days('2026-04', [101])), '2026-04').state, null);
// 지표 배치: 같은 분류는 붙어 있고(묶음 칸이 한 번만 나옴), 중요한 분류가 위
const groups = S.INDICATORS.map(item => item.group).filter((group, index, list) => group !== list[index - 1]);
assert.equal(new Set(groups).size, groups.length);
assert.deepEqual(groups.slice(0, 4), ['경기선행지수', '신용', '시장 가격', '금리']);
// 분류마다 별표(가장 중요한 지표)는 하나이고 그 분류의 맨 위에 있다
for (const group of groups) { const items = S.INDICATORS.filter(item => item.group === group); assert.equal(items.filter(item => item.key).length, 1, group); assert.equal(items[0].key, true, group); }
// 연결 전 지표는 자료를 넣어도 칸·개수에 쓰지 않는다
assert.equal(S.INDICATORS.filter(item => item.pending).every(item => item.source), true);
const pendingBoard = S.buildBoard({ cyc_def: days('2026-11', [1]) }, '2026-11-29');
assert.equal(pendingBoard.rows.find(row => row.indicator.id === 'cyc_def').cells.at(-1).value, null); assert.equal(pendingBoard.summary.at(-1).total, 0);
// 자릿수 맞춤(scale): 실업수당 청구 건수는 천 건 단위로 판정 · 표시
assert.equal(S.INDICATORS.find(item => item.id === 'icsa').scale, 0.001);
// 자릿수: 지표마다 정해져 있다(F&G 정수, 하이일드 둘째 자리)
assert.equal(S.INDICATORS.every(item => Number.isInteger(item.digits)), true); assert.equal(byId('fg').digits, 0); assert.equal(byId('hy').digits, 2);
// 전년 같은 달 대비(한국 수출): 월 값 → %, 12달 전이 없으면 빠진다
const yoy = S.yearOverYear([{ date: '2025-09-01', value: 50 }, { date: '2026-08-01', value: 70 }, { date: '2026-09-01', value: 60 }]);
assert.deepEqual(yoy.map(p => [p.date, +p.value.toFixed(1)]), [['2026-09-01', 20]]);
const exportBoard = S.buildBoard({ kr_export: [{ date: '2025-09-01', value: 50 }, { date: '2026-09-01', value: 60 }] }, '2026-11-29');
assert.equal(exportBoard.rows.find(row => row.indicator.id === 'kr_export').cells.find(c => c.month === '2026-09').state, 'good');
// 연결한 지표는 자료 출처(fred · ecos · 기존 저장분)가 있고, 모든 지표에 원본 링크와 발표 주기가 있다
assert.deepEqual(S.INDICATORS.filter(item => item.pending).map(item => item.id), ['cyc_def', 'cu_au', 'ism_no']);
assert.equal(S.INDICATORS.every(item => item.url.startsWith('https://') && ['D', 'W', 'M'].includes(item.freq)), true);
// 최근 값 판정: 그 달 평균 대신 최근 값 하나로 직전 3개월과 비교
const hyLast = S.monthlyAverages([...days('2026-08', [3]), ...days('2026-09', [3]), ...days('2026-10', [3]), ...days('2026-11', [3, 3.4])]);
assert.equal(S.classify(byId('hy'), hyLast, '2026-11').state, 'flat'); // 11월 평균 3.2 → 보합
assert.equal(S.classifyLatest(byId('hy'), hyLast, { date: '2026-11-02', value: 3.4 }), 'bad'); // 최근 3.4 → 악화
assert.equal(S.classifyLatest(byId('hy'), hyLast, null), null);
assert.equal(board.rows.find(row => row.indicator.id === 'hy').lastState, 'bad');
console.log('PASS economy signals: latest-value state, yoy, links, trend rule, indicator order, key star per group, monthly average, 10y-2y, delta/ratio/level rules, missing history, 24-month board summary');
