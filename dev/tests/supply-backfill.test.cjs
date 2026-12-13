'use strict';
// 새 등록 종목의 프로그램 분 채우기(supply-backfill.js). 모의 LS 응답과 임시 저장 폴더를 쓴다(증권사를 부르지 않는다).
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createProgramBackfill } = require('../../supply-backfill');
const { createSupplyStore } = require('../../supply-store');
const { createSupplyService } = require('../../supply-service');

const at = text => Date.parse(text + '+09:00');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'supply-backfill-'));
const clock = { t: at('2026-12-13T14:00:00') }; // 일요일: 직전 거래일(12/11)이 온다
const now = () => clock.t;
const row = (date, time, volume) => ({ date, time, svolume: volume });
const calls = [], logs = [];
let answer = () => [];
const http = { post: async (url, body, options) => { calls.push({ url, body: body.t1637InBlock, tr: options.headers.tr_cd }); return { data: { t1637OutBlock1: answer(body.t1637InBlock.shcode) } }; } };

(async () => {
    try {
        const store = createSupplyStore({ directory: path.join(root, 'kis-supply'), now });
        const backfill = createProgramBackfill({ store, http, getToken: async () => 'token', now, pause: async () => {}, log: message => logs.push(message) });
        // ---- 장 마감 뒤(주말): LS 분은 1분 당겨 저장한다. 순서는 최신 먼저로 온다
        answer = () => [row('20261211', '200000', -30), row('20261211', '093100', 20), row('20261211', '080100', '10'), row('20261211', '080000', 5), row('', '100000', 7), row('20261211', '100200', '')];
        await backfill.add(['005930']);
        assert.deepEqual(store.points('005930', '2026-12-11').map(p => [p.t, p.program]),
            [[at('2026-12-11T08:00:00'), 10], [at('2026-12-11T09:30:00'), 20], [at('2026-12-11T19:59:00'), -30]], '08:00 전 · 날짜 없는 행 · 빈 값은 버리고 1분 당긴다');
        assert.equal(calls.length, 1, '종목당 한 번'); assert.equal(calls[0].tr, 't1637'); assert.equal(calls[0].body.gubun2, '0', '분 단위');
        // ---- 장중: 한투가 받은 분은 덮어쓰지 않고 빈 분만, 아직 지나지 않은 분은 받지 않는다
        clock.t = at('2026-12-14T10:30:20');
        store.merge('000660', { t: at('2026-12-14T09:00:00'), program: 111, program_at: at('2026-12-14T09:00:30') });
        store.merge('000660', { t: at('2026-12-14T09:01:00'), foreign: 5, foreign_at: at('2026-12-14T09:01:00') });
        answer = () => [row('20261214', '103200', 9), row('20261214', '090200', 222), row('20261214', '090100', 999)];
        await backfill.add(['000660']);
        assert.deepEqual(store.points('000660', '2026-12-14').map(p => [p.t, p.program, p.foreign]),
            [[at('2026-12-14T09:00:00'), 111, undefined], [at('2026-12-14T09:01:00'), 222, 5]], '있는 값은 두고, 외국인만 있던 분에는 프로그램을 더하며, 미래 분은 버린다');
        // ---- 실패는 세 번까지 다시 하고 로그만 남긴다. 다음 종목은 이어 간다
        calls.length = 0; logs.length = 0;
        answer = code => { if (code === '035420') throw new Error('한도'); return [row('20261214', '090100', 1)]; };
        await backfill.add(['035420', '051910']);
        assert.equal(calls.filter(c => c.body.shcode === '035420').length, 3);
        assert.ok(logs.some(line => line.includes('035420 실패')));
        assert.equal(store.points('051910', '2026-12-14').length, 1);
        // ---- 증권사 수집이 꺼진 서버에서는 부르지 않는다
        calls.length = 0;
        await createProgramBackfill({ store, http, getToken: async () => 'token', now, enabled: () => false }).add(['005380']);
        assert.equal(calls.length, 0);
        // ---- 등록 목록에 새로 들어온 종목만 알린다(순서 · 테마 · 빼기는 아니다)
        const added = [];
        const supply = createSupplyService({ directory: path.join(root, 'supply'), http, getToken: async () => '', now, resolveStock: async code => ({ code, name: code }), pause: async () => {}, log: () => {}, onAdded: codes => added.push(codes) });
        await supply.configure(['005930', '000660'], 0);
        await supply.configure(['000660', '005930'], 1, undefined, { '005930': '반도체' });
        await supply.configure(['000660'], 2);
        await supply.configure(['000660', '005930'], 3);
        assert.deepEqual(added, [['005930', '000660'], ['005930']], '처음 등록과 다시 등록만');
        // 등록 응답은 채우기가 끝난 뒤에 나간다(화면이 곧바로 읽어도 빈 선이 아니다). 오래 걸리면 기다리다 만다
        let release, finished = false;
        const slow = createSupplyService({ directory: path.join(root, 'supply-slow'), http, getToken: async () => '', now, resolveStock: async code => ({ code, name: code }), pause: async () => {}, log: () => {},
            onAdded: () => new Promise(resolve => { release = resolve; }), addedWaitMs: 40 });
        const first = slow.configure(['005930'], 0).then(() => { finished = true; });
        await new Promise(resolve => setImmediate(resolve)); assert.equal(finished, false, '채우는 동안은 응답하지 않는다');
        release(); await first; assert.equal(finished, true);
        await slow.configure(['005930', '000660'], 1); // 끝나지 않아도 40ms 뒤에는 응답한다
        release();
        console.log('supply-backfill: 모든 확인 통과');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exit(1); });
