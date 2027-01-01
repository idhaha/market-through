// 종목수급 7거래일 순환 정리(2026-12-07): 거래일 기준 경계, 계속 저장 제외, 휴장일, 달력 모름, 일봉 보존, 하루 한 번.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pruneSupplyFiles, retentionStart, createSupplyPruner } = require('../../supply-prune');

const holidays = new Set(['2026-10-09']); // 한글날(금) 휴장
const openDate = day => { const dow = new Date(day + 'T00:00:00Z').getUTCDay(); return dow === 0 || dow === 6 ? false : !holidays.has(day); };
const at = (day, time = '07:10:00') => Date.parse(`${day}T${time}+09:00`);
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'supply-prune-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const put = (relative, text = 'x') => { const file = path.join(root, relative); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
    const exists = relative => fs.existsSync(path.join(root, relative));
    return { root, put, exists };
}

test('오늘이 거래일이면 오늘을 포함해 7거래일을 남기고, 휴장일과 주말은 세지 않는다', () => {
    // 2026-10-20(화) 기준: 20 19 16 15 14 13 12 → 12일부터 남긴다(10-09 휴장, 10-17·18 주말).
    assert.equal(retentionStart({ today: '2026-10-20', openDate }), '2026-10-12');
    // 주말(10-17 토)이면 금요일(10-16)부터 거꾸로 7거래일: 16 15 14 13 12 8 7 (10-09 휴장, 10-10·11 주말).
    assert.equal(retentionStart({ today: '2026-10-17', openDate }), '2026-10-07');
    // 달력을 모르는 날이 걸리면 null.
    assert.equal(retentionStart({ today: '2026-10-20', openDate: day => day === '2026-10-14' ? null : openDate(day) }), null);
});

test('7거래일 밖의 분 파일만 지우고 계속 저장 종목 · 일봉 · 날짜 아닌 파일은 남긴다', t => {
    const f = fixture(t);
    for (const code of ['005930', '000660', '035720']) for (const day of ['2026-10-08', '2026-10-12', '2026-10-20']) {
        f.put(`kis-supply/${code}/${day}.json.gz`); f.put(`ls-stock-futures/${code}/${day}.json`); f.put(`ls-stock-futures/candles/${code}/${day}.json.gz`);
    }
    f.put('ls-stock-futures/005930/daily/2026-01-01.json.gz'); f.put('ls-stock-futures/master.json'); f.put('kis-supply/005930/notes.txt');
    const result = pruneSupplyFiles({ dataDirectory: f.root, stocks: [{ code: '000660', keep: true }, { code: '035720' }], openDate, now: () => at('2026-10-20'), keepDays: 7 });
    assert.equal(result.start, '2026-10-12');
    for (const code of ['005930', '035720']) {
        assert.equal(f.exists(`kis-supply/${code}/2026-10-08.json.gz`), false, code + ' 오래된 수급 분 파일은 지운다');
        assert.equal(f.exists(`ls-stock-futures/${code}/2026-10-08.json`), false);
        assert.equal(f.exists(`ls-stock-futures/candles/${code}/2026-10-08.json.gz`), false, '종목선물 가격 분봉도 지운다');
        assert.equal(f.exists(`kis-supply/${code}/2026-10-12.json.gz`), true, '경계일(7번째 거래일)은 남긴다');
        assert.equal(f.exists(`kis-supply/${code}/2026-10-20.json.gz`), true);
    }
    assert.equal(f.exists('kis-supply/000660/2026-10-08.json.gz'), true, '계속 저장 종목은 지우지 않는다');
    assert.equal(f.exists('ls-stock-futures/candles/000660/2026-10-08.json.gz'), true);
    assert.equal(f.exists('ls-stock-futures/005930/daily/2026-01-01.json.gz'), true, '일봉(daily)은 건드리지 않는다');
    assert.equal(f.exists('ls-stock-futures/master.json'), true); assert.equal(f.exists('kis-supply/005930/notes.txt'), true);
    assert.equal(result.removed.length, 6);
});

test('기본 보관은 1년(250거래일)이라 7거래일이 지난 분 파일을 남기고, 1년 밖의 것만 지운다', t => {
    const f = fixture(t);
    f.put('kis-supply/111111/2025-09-01.json.gz'); f.put('kis-supply/111111/2026-09-01.json.gz');
    const result = pruneSupplyFiles({ dataDirectory: f.root, stocks: [], openDate, now: () => at('2026-10-20') });
    assert.equal(result.removed.length, 1); assert.equal(f.exists('kis-supply/111111/2025-09-01.json.gz'), false);
    assert.equal(f.exists('kis-supply/111111/2026-09-01.json.gz'), true);
});

test('등록에서 뺀 일반 종목도 같은 규칙으로 정리되고, 시험 실행은 지우지 않으며, 달력을 모르면 아무것도 지우지 않는다', t => {
    const f = fixture(t);
    f.put('kis-supply/111111/2026-09-01.json.gz');
    const dry = pruneSupplyFiles({ keepDays: 7, dataDirectory: f.root, stocks: [], openDate, now: () => at('2026-10-20'), dryRun: true });
    assert.deepEqual(dry.removed, ['kis-supply/111111/2026-09-01.json.gz']); assert.equal(f.exists('kis-supply/111111/2026-09-01.json.gz'), true);
    const unknown = pruneSupplyFiles({ keepDays: 7, dataDirectory: f.root, stocks: [], openDate: () => null, now: () => at('2026-10-20') });
    assert.equal(unknown.skipped, true); assert.equal(f.exists('kis-supply/111111/2026-09-01.json.gz'), true);
    pruneSupplyFiles({ keepDays: 7, dataDirectory: f.root, stocks: [], openDate, now: () => at('2026-10-20') });
    assert.equal(f.exists('kis-supply/111111/2026-09-01.json.gz'), false, '등록 목록에 없어도 만료일이 지나면 지운다');
    // 폴더가 아예 없어도 오류 없이 지나간다.
    assert.doesNotThrow(() => pruneSupplyFiles({ keepDays: 7, dataDirectory: path.join(f.root, 'none'), stocks: [], openDate, now: () => at('2026-10-20') }));
});

test('정리는 07:00 뒤 하루 한 번만 돌고, 달력을 모르면 다음 점검에서 다시 시도한다', t => {
    const f = fixture(t); let clock = at('2026-10-20', '06:59:00'), calls = 0, skipped = true;
    const marker = path.join(f.root, 'prune-marker.json');
    const check = createSupplyPruner({ now: () => clock, markerFile: marker, run: () => { calls++; return skipped ? { skipped: true, removed: [] } : { skipped: false, removed: [] }; } });
    assert.equal(check(), null); assert.equal(calls, 0, '07:00 전에는 돌지 않는다');
    clock = at('2026-10-20', '07:00:30'); check(); check();
    assert.equal(calls, 2, '달력을 몰라 건너뛴 날은 다시 시도한다');
    skipped = false; check(); check(); check();
    assert.equal(calls, 3, '한 번 정리하면 그날은 더 돌지 않는다');
    // 서버를 다시 켜도(표식 파일이 남아 있어) 같은 날 다시 돌지 않는다.
    const again = createSupplyPruner({ now: () => clock, markerFile: marker, run: () => { calls++; return { skipped: false, removed: [] }; } });
    again(); assert.equal(calls, 3);
    clock = at('2026-10-21', '07:00:30'); again(); assert.equal(calls, 4, '다음 날은 다시 돈다');
});

test('체결강도와 쏠림율 원본(키움 종목 1분봉)도 같은 기한으로 정리하고, 업종 지수와 계속 저장 종목은 남긴다', t => {
    const f = fixture(t);
    for (const day of ['2026-10-08', '2026-10-12']) {
        for (const code of ['005930', '000660']) { f.put(`kiwoom-strength/${code}/${day}.json.gz`); f.put(`kiwoom-minute/${code}_AL/${day}.json.gz`); }
        f.put(`kiwoom-minute/001/${day}.json.gz`); f.put(`kiwoom-minute/101/${day}.json.gz`);
    }
    const result = pruneSupplyFiles({ keepDays: 7, dataDirectory: f.root, stocks: [{ code: '000660', keep: true }], openDate, now: () => at('2026-10-20') });
    assert.deepEqual(result.removed.sort(), ['kiwoom-minute/005930_AL/2026-10-08.json.gz', 'kiwoom-strength/005930/2026-10-08.json.gz']);
    for (const kept of ['kiwoom-strength/005930/2026-10-12.json.gz', 'kiwoom-minute/005930_AL/2026-10-12.json.gz', 'kiwoom-strength/000660/2026-10-08.json.gz',
        'kiwoom-minute/000660_AL/2026-10-08.json.gz', 'kiwoom-minute/001/2026-10-08.json.gz', 'kiwoom-minute/101/2026-10-08.json.gz']) assert.equal(f.exists(kept), true, kept);
});

test('기한이 지난 키움 분봉을 지운 것은 지난 자료 변경으로 세지 않고, 알리지 않은 삭제는 그대로 센다', t => {
    const { createChartRevisions } = require('../../chart-revisions');
    const f = fixture(t);
    for (const day of ['2026-10-08', '2026-10-12', '2026-10-13']) f.put(`kiwoom-minute/005930_AL/${day}.json.gz`);
    const revisions = createChartRevisions({ dataDirectory: f.root, directory: path.join(f.root, 'rev'), now: () => at('2026-10-20'), routes: { '/c': ['kiwoom-minute'] }, minInterval: 0 });
    const before = revisions.check()['/c'];
    fs.unlinkSync(path.join(f.root, 'kiwoom-minute/005930_AL/2026-10-08.json.gz'));
    revisions.forget(['kiwoom-minute/005930_AL/2026-10-08.json.gz']);
    assert.equal(revisions.check()['/c'], before);
    fs.unlinkSync(path.join(f.root, 'kiwoom-minute/005930_AL/2026-10-12.json.gz'));
    assert.notEqual(revisions.check()['/c'], before);
});

test('쏠림율 LS 거래대금은 종목만 정리하고, 이름이 6글자인 시장 폴더 KOSPI0 · KOSDAQ는 남긴다', t => {
    const f = fixture(t);
    for (const code of ['005930', 'KOSPI0', 'KOSDAQ']) f.put(`ls-turnover/${code}/2026-10-08.json.gz`);
    const result = pruneSupplyFiles({ keepDays: 7, dataDirectory: f.root, stocks: [], openDate, now: () => at('2026-10-20') });
    assert.deepEqual(result.removed, ['ls-turnover/005930/2026-10-08.json.gz']);
    assert.equal(f.exists('ls-turnover/KOSPI0/2026-10-08.json.gz'), true);
    assert.equal(f.exists('ls-turnover/KOSDAQ/2026-10-08.json.gz'), true);
});

test('밤 미리 받기는 7일 저장 종목을 보관 기간 안의 날만, 계속 저장 종목과 시장은 60거래일 받는다', async () => {
    const { createLsHistoryPrefetch } = require('../../ls-history-prefetch');
    const asked = [];
    const prefetch = createLsHistoryPrefetch({ now: () => at('2026-10-20', '20:20:00'), openDate, pause: async () => {},
        since: () => retentionStart({ today: '2026-10-20', openDate }), stocks: () => [{ code: '000660', keep: true }, { code: '005930' }],
        turnover: async (code, mode, [day]) => { asked.push([code, day]); return {}; }, futuresCandles: async ({ code, date }) => { asked.push(['f' + code, date]); } });
    await prefetch.run();
    const days = code => asked.filter(item => item[0] === code).map(item => item[1]).sort();
    assert.equal(days('kospi').length, 60); assert.equal(days('000660').length, 60); assert.equal(days('f000660').length, 60);
    assert.deepEqual(days('005930'), ['20261012', '20261013', '20261014', '20261015', '20261016', '20261019']);
    assert.equal(days('f005930')[0], '2026-10-12');
});
