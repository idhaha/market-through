'use strict';
// 체결강도 서비스(strength-service.js) 시험: 키움 응답은 모의, 시계는 장중 · 장 종료 뒤 · 주말을 따로 넣는다.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), zlib = require('node:zlib');
const { createStrengthService } = require('../../strength-service.js');

const at = text => Date.parse(text + '+09:00');
const hm = minute => String(Math.floor(minute / 60)).padStart(2, '0') + String(minute % 60).padStart(2, '0');
const compact = day => day.replaceAll('-', '');

// 키움 모의
//  ka10046: 가장 최근 거래일의 분 행을 최신부터 60개씩. 체결은 짝수 분에만 있다. 08:30부터 tradeEnd()까지(시간외 포함).
//  ka10047: 일별 150일을 60개씩. 최신 날짜는 latestDay().
//  ka10095: 요청한 종목마다 지금 값.
function fakeKiwoom({ calls, tradeEnd, latestDay, batchRow }) {
    const page = (all, headers, size = 60) => { const from = Number(headers['next-key'] || 0), more = from + size < all.length; return { rows: all.slice(from, from + size), headers: { 'cont-yn': more ? 'Y' : 'N', 'next-key': more ? String(from + size) : '' } }; };
    return {
        async post(url, body, { headers }) {
            const api = headers['api-id']; calls.push({ api, code: body.stk_cd, next: headers['next-key'] || '' });
            if (api === 'ka10046') {
                const all = []; for (let m = tradeEnd() - tradeEnd() % 2; m >= 450; m -= 2) all.push({ cntr_tm: hm(m) + '00', cntr_str: String(90 + m % 7) + '.00', cur_prc: '-70000', acc_trde_qty: String(m * 100) });
                const p = page(all, headers);
                return { data: { return_code: 0, cntr_str_tm: p.rows }, headers: p.headers };
            }
            if (api === 'ka10047') {
                const base = Date.parse(latestDay() + 'T00:00:00Z');
                const all = Array.from({ length: 150 }, (_, i) => ({ dt: compact(new Date(base - i * 86400000).toISOString().slice(0, 10)), cntr_str: String(100 + i % 9), acc_trde_qty: '1000' }));
                const p = page(all, headers);
                return { data: { return_code: 0, cntr_str_daly: p.rows }, headers: p.headers };
            }
            return { data: { return_code: 0, atn_stk_infr: body.stk_cd.split('|').map(code => batchRow(code.slice(0, 6))) }, headers: {} };
        }
    };
}
const make = (overrides = {}, kiwoom = {}) => {
    const calls = [], directory = fs.mkdtempSync(path.join(os.tmpdir(), 'strength-'));
    const clock = overrides.now || (() => at('2026-12-07T15:40:00'));
    const minuteNow = () => { const d = new Date(clock() + 9 * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
    const dayNow = () => new Date(clock() + 9 * 3600000).toISOString().slice(0, 10);
    const http = fakeKiwoom({ calls, tradeEnd: kiwoom.tradeEnd || (() => dayNow() === '2026-12-07' && minuteNow() >= 480 ? Math.min(minuteNow(), 1198) : 1198),
        latestDay: kiwoom.latestDay || (() => '2026-12-07'),
        batchRow: kiwoom.batchRow || (code => ({ stk_cd: code, dt: compact(dayNow()), cntr_tm: hm(minuteNow()) + '50', cntr_str: '111.50', cur_prc: '+70100', trde_qty: '5000' })) });
    const service = createStrengthService({ http, getToken: async () => 'token', directory, pause: async () => {},
        openDate: date => ![0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay()), ...overrides });
    return { service, calls, directory };
};
const saveFile = (directory, day, value) => {
    const folder = path.join(directory, '005930'); fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, `${day}.json.gz`), zlib.gzipSync(JSON.stringify({ exchange: 'AL', points: [{ time: compact(day) + '090000', value }] })));
};
const saved = (directory, day = '2026-12-07') => fs.existsSync(path.join(directory, '005930', `${day}.json.gz`));

test('일봉: ka10047 60일, 더 불러오기는 next-key로 이어 받고, 오늘 조회는 20초 뒤에만 다시 받는다', async () => {
    let clock = at('2026-12-07T10:00:00');
    const { service, calls } = make({ now: () => clock });
    const first = await service.query({ code: '005930', mode: 'day' });
    assert.equal(first.points.length, 60);
    assert.equal(first.points.at(-1).time, '20261207');
    assert.equal(first.points.at(-1).value, 100);
    assert.equal(first.has_more, true);
    await service.query({ code: '005930', mode: 'day' });
    assert.equal(calls.length, 1, '20초 안에는 다시 묻지 않는다');
    clock += 25000;
    await service.query({ code: '005930', mode: 'day' });
    assert.equal(calls.length, 2);
    const second = await service.query({ code: '005930', mode: 'day', cursor: first.cursor });
    assert.equal(second.points.length, 60);
    assert.ok(second.points.at(-1).time < first.points[0].time, '겹치지 않고 과거로 간다');
    assert.equal(calls.at(-1).next, '60');
    const third = await service.query({ code: '005930', mode: 'day', cursor: second.cursor });
    assert.equal(third.points.length, 30);
    assert.equal(third.has_more, false);
});

test('분봉 장중: 통합 코드로 08:00부터 지금까지만 받고, 8초 안에는 다시 묻지 않으며 그 뒤에는 최신 한 쪽만 받는다(저장 안 함)', async () => {
    let clock = at('2026-12-07T13:05:30');
    const { service, calls, directory } = make({ now: () => clock });
    const first = await service.query({ code: '005930', mode: 'minute' });
    assert.equal(first.day, '2026-12-07');
    assert.equal(first.points[0].time, '20261207080000', '07:30~07:59 행은 버린다');
    assert.ok(calls.every(call => call.code === '005930_AL'), '통합 코드로 묻는다');
    assert.equal(first.points.at(-1).time, '20261207130400');
    assert.equal(first.points[0].price, 70000, '가격 부호는 뗀다');
    assert.equal(first.pending, false);
    assert.ok(calls.length >= 3 && calls.every(call => call.api === 'ka10046'));
    const before = calls.length;
    await service.query({ code: '005930', mode: 'minute' });
    assert.equal(calls.length, before);
    clock += 130000;
    const next = await service.query({ code: '005930', mode: 'minute' });
    assert.equal(calls.length, before + 1, '이미 받은 구간은 다시 넘기지 않는다');
    assert.equal(next.points.at(-1).time, '20261207130600');
    assert.equal(saved(directory), false, '장중에는 저장하지 않는다');
});

test('분봉 장중에 오래 안 본 뒤에는 빠진 구간까지 이어 받는다', async () => {
    let clock = at('2026-12-07T09:30:30');
    const { service, calls } = make({ now: () => clock });
    await service.query({ code: '005930', mode: 'minute' });
    clock = at('2026-12-07T14:00:30');
    const before = calls.length;
    const later = await service.query({ code: '005930', mode: 'minute' });
    assert.ok(calls.length - before >= 3, '270분은 한 쪽(120분)으로 모자란다');
    assert.equal(later.points.length, (840 - 480) / 2 + 1, '08:00~14:00 짝수 분이 모두 있다');
});

test('분봉 장 종료 뒤: 08:00~20:00만 남기고 날짜를 확인해 gz로 저장하며, 재시작 뒤에는 파일에서 읽는다', async () => {
    const { service, calls, directory } = make({ now: () => at('2026-12-07T20:10:00') });
    const done = await service.query({ code: '005930', mode: 'minute' });
    assert.equal(done.points[0].time, '20261207080000');
    assert.equal(done.points.at(-1).time, '20261207195800', 'NXT 애프터마켓까지 담는다');
    assert.ok(calls.some(call => call.api === 'ka10047'), '저장 전에 날짜를 확인한다');
    assert.ok(saved(directory));
    const again = make({ now: () => at('2026-12-08T07:00:00') });
    fs.cpSync(directory, again.directory, { recursive: true });
    const restored = await again.service.query({ code: '005930', mode: 'minute' });
    assert.equal(restored.day, '2026-12-07', '개장 전에는 직전 거래일을 보여 준다');
    assert.equal(restored.points.length, done.points.length);
    assert.equal(again.calls.length, 0);
});

test('분봉: 장중에 받아 둔 자료는 마감 뒤 한 번 더 받아야 저장한다', async () => {
    let clock = at('2026-12-07T15:00:00');
    const { service, directory } = make({ now: () => clock });
    await service.query({ code: '005930', mode: 'minute' });
    clock = at('2026-12-07T20:10:00');
    const done = await service.query({ code: '005930', mode: 'minute' });
    assert.equal(done.points.at(-1).time, '20261207195800');
    assert.ok(saved(directory));
});

test('분봉: 키움의 최신 날짜가 그 거래일이 아니면 저장하지 않는다(행에 날짜가 없다)', async () => {
    const { service, directory } = make({ now: () => at('2026-12-07T20:10:00') }, { latestDay: () => '2026-12-04' });
    assert.equal(await service.collect('005930', '2026-12-07'), 'empty');
    assert.equal(saved(directory), false);
});

test('주말: 직전 거래일을 대상으로 하고, 지난 저장일은 커서로 읽는다', async () => {
    const { service, directory } = make({ now: () => at('2026-12-06T22:00:00') }, { latestDay: () => '2026-12-04' });
    assert.equal(service.sessionDay(), '2026-12-04');
    saveFile(directory, '2026-12-02', 101); saveFile(directory, '2026-12-03', 102);
    const result = await service.query({ code: '005930', mode: 'minute' });
    assert.equal(result.has_more, true);
    assert.equal(result.cursor, '20261203');
    const past = await service.query({ code: '005930', mode: 'minute', cursor: result.cursor });
    assert.equal(past.points[0].value, 102);
    assert.equal(past.cursor, '20261202');
    const none = await service.query({ code: '005930', mode: 'minute', cursor: '20261130' });
    assert.deepEqual(none.points, []);
    assert.match(none.warnings[0], /저장된 분봉이 없습니다/);
});

test('과거 구간 보기(seek): cursor는 그 날 또는 그 앞 가장 가까운 저장일을 읽고, 지금 거래일 이후면 오늘 흐름을 답한다', async () => {
    const { service, directory } = make({ now: () => at('2026-12-07T10:05:30') });
    saveFile(directory, '2026-12-01', 101); saveFile(directory, '2026-12-03', 103);
    const between = await service.query({ code: '005930', mode: 'minute', cursor: '20261202' });
    assert.equal(between.day, '2026-12-01', '저장일이 아닌 날짜는 그 앞 저장일');
    assert.equal(between.points[0].value, 101);
    assert.equal(between.has_more, false);
    const end = await service.query({ code: '005930', mode: 'minute', cursor: '20261204' });
    assert.equal(end.day, '2026-12-03');
    assert.equal(end.cursor, '20261201');
    const live = await service.query({ code: '005930', mode: 'minute', cursor: '20261207' });
    assert.equal(live.day, '2026-12-07', '오늘 이후 커서는 오늘 흐름');
});

test('잘못된 조회 조건, 한도 초과 응답은 다시 부르지 않고 경고로 알린다', async () => {
    const { service } = make({ now: () => at('2026-12-07T10:00:00') });
    await assert.rejects(() => service.query({ code: '12', mode: 'day' }), error => error.status === 400);
    await assert.rejects(() => service.query({ code: '005930', mode: 'week' }), error => error.status === 400);
    await assert.rejects(() => service.query({ code: '005930', mode: 'day', cursor: 'abc' }), error => error.status === 400);
    let count = 0;
    const limited = make({ now: () => at('2026-12-07T10:00:00'), http: { post: async () => { count++; return { data: { return_code: 5, return_msg: '허용된 요청 개수를 초과하였습니다[1700:...]' }, headers: {} }; } } });
    const result = await limited.service.query({ code: '005930', mode: 'minute' });
    assert.equal(count, 1);
    assert.match(result.warnings[0], /분봉 조회 실패/);
});

test('저장을 끄면(로컬 PC) 파일을 만들지 않는다', async () => {
    const { service, directory } = make({ now: () => at('2026-12-07T15:40:00'), store: false });
    await service.query({ code: '005930', mode: 'minute' });
    assert.equal(saved(directory), false);
    assert.equal(await service.collect('005930', '2026-12-07'), 'off');
});

test('야간 수집: 장 마감 뒤에는 화면 없이 파일을 만들고 다시 부르면 건너뛰며, 장중에는 받지 않는다', async () => {
    let clock = at('2026-12-07T10:00:00');
    const { service, calls, directory } = make({ now: () => clock });
    assert.equal(await service.collect('005930', '2026-12-07'), 'aborted', '장중에는 받지 않는다');
    assert.equal(calls.length, 0);
    clock = at('2026-12-07T20:10:00');
    assert.equal(await service.collect('005930', '2026-12-07'), 'saved');
    assert.ok(saved(directory));
    const used = calls.length;
    assert.ok(used <= 13, `종목당 13건 이하(실제 ${used})`);
    assert.equal(await service.collect('005930', '2026-12-07'), 'exists');
    assert.equal(calls.length, used);
});

test('야간 수집: 도중에 거래일이 바뀌면 멈추고 파일을 만들지 않는다', async () => {
    let clock = at('2026-12-08T07:59:00'), count = 0;
    const { service, directory } = make({ now: () => clock, pause: async () => { if (++count === 3) clock = at('2026-12-08T08:00:10'); } }, { tradeEnd: () => 1198 });
    assert.equal(await service.collect('005930', '2026-12-07'), 'aborted');
    assert.equal(count, 3);
    assert.equal(saved(directory), false);
});

test('400일 지난 파일 정리는 계속 저장 종목을 지우지 않는다', async () => {
    for (const keep of [true, false]) {
        const { service, directory } = make({ now: () => at('2026-12-07T20:10:00'), keepForever: () => keep });
        fs.mkdirSync(path.join(directory, '005930'), { recursive: true });
        const old = path.join(directory, '005930', '2025-01-02.json.gz'); fs.writeFileSync(old, 'x');
        assert.equal(await service.collect('005930', '2026-12-07'), 'saved');
        assert.equal(fs.existsSync(old), keep);
    }
});

test('장중 등록 80종목: 분마다 50초 뒤에 ka10095 한 번만 부르고, 받은 값은 분봉 조회에 합친다', async () => {
    let clock = at('2026-12-07T10:00:20');
    const codes = Array.from({ length: 80 }, (_, i) => String(100000 + i));
    const { service, calls } = make({ now: () => clock });
    const list = () => codes;
    assert.equal(await service.tick(list), false, '50초 전에는 부르지 않는다');
    clock = at('2026-12-07T10:00:52');
    assert.equal(await service.tick(list), true);
    assert.equal(await service.tick(list), false, '같은 분에는 한 번만');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].api, 'ka10095');
    assert.equal(calls[0].code.split('|').length, 80);
    // 분 자료 조회가 실패해도 장중에 받아 둔 값은 보인다.
    const http = { post: async (url, body, { headers }) => {
        if (headers['api-id'] !== 'ka10095') throw Object.assign(new Error('끊김'), { response: { status: 500 } });
        return { data: { return_code: 0, atn_stk_infr: [{ stk_cd: '005930', cntr_tm: '100050', cntr_str: '111.5', cur_prc: '1', trde_qty: '10' }] }, headers: {} };
    } };
    const broken = make({ now: () => clock, http });
    await broken.service.poll(['005930']);
    const merged = await broken.service.query({ code: '005930', mode: 'minute' });
    assert.deepEqual(merged.points.map(point => point.time), ['20261207100000']);
    assert.match(merged.warnings[0], /분봉 조회 실패/);
    const result = await service.query({ code: '100000', mode: 'minute' });
    assert.equal(result.points.at(-1).time, '20261207100000');
});

test('장중 조회: 장 종료 뒤 · 주말에는 부르지 않고, 어제 시각 · 거래 없는 행은 담지 않는다', async () => {
    for (const text of ['2026-12-07T07:59:55', '2026-12-07T20:02:55', '2026-12-06T10:00:55']) {
        const { service, calls } = make({ now: () => at(text) });
        assert.equal(await service.tick(() => ['005930']), false);
        assert.equal(calls.length, 0, text);
    }
    const rows = { '000001': { cntr_tm: '075959', trde_qty: '10' }, '000002': { cntr_tm: '143000', trde_qty: '10' },
        '000003': { cntr_tm: '095900', trde_qty: '0' }, '000004': { cntr_tm: '095900', trde_qty: '10', dt: '20261204' }, '000005': { cntr_tm: '095900', trde_qty: '10' } };
    const { service } = make({ now: () => at('2026-12-07T10:00:55') }, { batchRow: code => ({ stk_cd: code, cntr_str: '100', cur_prc: '1', ...rows[code] }) });
    assert.equal(await service.poll(Object.keys(rows)), 1);
});

test('회귀: 마감을 지켜본 종목(15:31 조회 뒤 15:32)도 저장하고, 날짜 확인이 실패하면 다음 조회에서 다시 한다', async () => {
    let clock = at('2026-12-07T20:01:30');
    const watched = make({ now: () => clock });
    await watched.service.query({ code: '005930', mode: 'minute' });
    assert.equal(saved(watched.directory), false);
    clock = at('2026-12-07T20:02:30');
    await watched.service.query({ code: '005930', mode: 'minute' });
    assert.ok(saved(watched.directory), '20:01에 받아 둔 종목도 파일이 생긴다');
    let fail = true;
    const base = make({ now: () => at('2026-12-07T20:10:00') });
    const flaky = { post: async (url, body, options) => {
        if (options.headers['api-id'] === 'ka10047') {
            if (fail) throw Object.assign(new Error('날짜 확인 실패'), { response: { status: 500 } });
            return { data: { return_code: 0, cntr_str_daly: [{ dt: '20261207', cntr_str: '100', acc_trde_qty: '10' }] }, headers: {} };
        }
        return { data: { return_code: 0, cntr_str_tm: [{ cntr_tm: '153000', cntr_str: '99', cur_prc: '1', acc_trde_qty: '10' }, { cntr_tm: '080000', cntr_str: '90', cur_prc: '1', acc_trde_qty: '1' }] }, headers: {} };
    } };
    const retried = make({ now: () => at('2026-12-07T20:10:00'), http: flaky, directory: base.directory });
    const first = await retried.service.query({ code: '005930', mode: 'minute' });
    assert.equal(first.points.length, 2);
    assert.equal(saved(base.directory), false);
    fail = false;
    await retried.service.query({ code: '005930', mode: 'minute' });
    assert.ok(saved(base.directory));
});

const pollRange = async (service, setClock, from, to, codes = ['005930']) => {
    for (let m = from; m <= to; m++) { setClock(at(`2026-12-07T${hm(m).slice(0, 2)}:${hm(m).slice(2)}:55`)); await service.poll(codes); }
};

test('장중 저장: 매분 받은 값은 파일에 남아 다시 켠 서버에서도 보이고, 빈틈이 없으면 처음 볼 때 한 쪽만 받는다', async () => {
    let clock = at('2026-12-07T08:00:55');
    const first = make({ now: () => clock });
    await pollRange(first.service, t => { clock = t; }, 480, 780);       // 08:00~13:00
    assert.ok(fs.existsSync(path.join(first.directory + '-live', '2026-12-07', '005930_AL.jsonl')));
    clock = at('2026-12-07T13:01:30');
    const again = make({ now: () => clock, directory: first.directory });
    const result = await again.service.query({ code: '005930', mode: 'minute' });
    assert.equal(again.calls.filter(call => call.api === 'ka10046').length, 1, '08:00까지 다시 넘기지 않는다');
    assert.equal(result.points[0].time, '20261207080000');
    assert.ok(result.points.length > 200);
});

test('장중 저장: 다른 종목을 보다가 서버를 다시 켠 뒤 돌아와도 받은 분까지만 다시 받는다', async () => {
    let clock = at('2026-12-07T13:00:30');
    const first = make({ now: () => clock });
    const seen = await first.service.query({ code: '005930', mode: 'minute' });
    clock = at('2026-12-07T13:40:30');
    const again = make({ now: () => clock, directory: first.directory });
    const back = await again.service.query({ code: '005930', mode: 'minute' });
    assert.equal(again.calls.length, 1);
    assert.ok(back.points.length > seen.points.length);
    assert.equal(back.points[0].time, '20261207080000');
});

test('장중 저장: 매분 조회가 끊긴 구간이 있으면 ka10046으로 그 구간까지 이어 받는다', async () => {
    let clock = at('2026-12-07T08:00:55');
    const { service, calls } = make({ now: () => clock });
    await pollRange(service, t => { clock = t; }, 480, 570);              // 08:00~09:30
    await pollRange(service, t => { clock = t; }, 780, 790);              // 13:00~13:10 (그 사이는 끊김)
    clock = at('2026-12-07T13:11:30');
    const result = await service.query({ code: '005930', mode: 'minute' });
    assert.ok(calls.filter(call => call.api === 'ka10046').length >= 2);
    assert.ok(result.points.some(point => point.time === '20261207110000'));
});

test('장중 저장: 마감 뒤 확정 파일은 ka10046으로 08:00부터 받은 값만 쓴다', async () => {
    let clock = at('2026-12-07T08:00:55');
    const { service, directory } = make({ now: () => clock });
    await pollRange(service, t => { clock = t; }, 480, 1200);
    clock = at('2026-12-07T20:10:00');
    await service.query({ code: '005930', mode: 'minute' });
    const final = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(directory, '005930', '2026-12-07.json.gz'))).toString('utf8')).points;
    assert.equal(final.find(point => point.time === '20261207100000').value, 90 + 600 % 7, '매분 조회 표본(111.5)이 아니라 ka10046 값');
});

test('장중 저장: 지난날 폴더는 지우고, 저장을 끈 PC는 만들지 않는다', async () => {
    const clock = at('2026-12-07T10:00:55');
    const { service, directory } = make({ now: () => clock });
    fs.mkdirSync(path.join(directory + '-live', '2026-12-04'), { recursive: true });
    await service.poll(['005930']);
    assert.deepEqual(fs.readdirSync(directory + '-live'), ['2026-12-07']);
    const off = make({ now: () => clock, store: false });
    await off.service.poll(['005930']);
    assert.equal(fs.existsSync(off.directory + '-live'), false);
});

// 2026-12-08 KRX → 통합 전환: 같은 날 먼저 쌓인 KRX 값(장중 파일 · 확정 파일)은 섞지 않고 다시 받는다. 지난날 KRX 파일은 그대로 보인다.
const krxFile = (directory, day) => { saveFile(directory, day, 55); const file = path.join(directory, '005930', day + '.json.gz');
    fs.writeFileSync(file, zlib.gzipSync(JSON.stringify({ points: [{ time: compact(day) + '090000', value: 55 }] }))); };
test('전환일 장중: KRX 장중 파일(<종목>.jsonl)은 읽지 않고 통합 값으로 08:00부터 다시 받는다', async () => {
    const { service, calls, directory } = make({ now: () => at('2026-12-07T13:00:30') });
    fs.mkdirSync(path.join(directory + '-live', '2026-12-07'), { recursive: true });
    fs.writeFileSync(path.join(directory + '-live', '2026-12-07', '005930.jsonl'), ['["x","20261207090100",55,1,1]', '["c",780]', '["s",780]'].join('\n') + '\n');
    const result = await service.query({ code: '005930', mode: 'minute' });
    assert.equal(result.points[0].time, '20261207080000');
    assert.ok(!result.points.some(point => point.value === 55), 'KRX 값이 섞이지 않는다');
    assert.ok(calls.length >= 3, '받은 분이 없는 것으로 보고 08:00까지 넘긴다');
});
test('전환일 장 종료 뒤: 이미 있는 KRX 확정 파일은 다시 받아 바꾸고, 지난날 KRX 파일은 KRX 기준으로 보여 준다', async () => {
    for (const how of ['collect', 'query']) {
        const { service, directory } = make({ now: () => at('2026-12-07T20:10:00') });
        krxFile(directory, '2026-12-07'); krxFile(directory, '2026-12-03');
        if (how === 'collect') assert.equal(await service.collect('005930', '2026-12-07'), 'saved');
        else assert.equal((await service.query({ code: '005930', mode: 'minute' })).points[0].time, '20261207080000');
        const stored = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(directory, '005930', '2026-12-07.json.gz'))).toString('utf8'));
        assert.deepEqual([stored.exchange, stored.points[0].time], ['AL', '20261207080000']);
        const past = await service.query({ code: '005930', mode: 'minute', cursor: '20261203' });
        assert.equal(past.points[0].value, 55);
        assert.match(past.basis, /KRX 정규장/);
    }
});

test('장중 등록 종목의 ka10095 응답을 분 기록에도 넘겨 준다(새 호출 없음, 2026-12-29), 넘기다 던져도 체결강도 수집은 그대로', async () => {
    let clock = at('2026-12-07T10:00:52');
    const received = [];
    const { service, calls } = make({ now: () => clock, onQuotes: rows => { received.push(rows); } });
    assert.equal(await service.tick(() => ['005930', '000660']), true);
    assert.equal(calls.length, 1, '호출은 그대로 한 번');
    assert.equal(received.length, 1); assert.equal(received[0].length, 2);
    assert.equal(received[0][0].cur_prc, '+70100');
    clock = at('2026-12-07T10:01:52');
    const broken = make({ now: () => clock, onQuotes: () => { throw new Error('전달 실패'); } });
    assert.equal(await broken.service.tick(() => ['005930']), true, '전달이 실패해도 수집은 끝난다');
});
