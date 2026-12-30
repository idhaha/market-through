// 프로그램 순매수(LS t1637): LS가 낡은 토큰에 500 + IGW00121로 답하면(2026-12-30 07:47 이후 실제 발생) 토큰을 버리고 다음 조회에서 새로 받아야 한다.
const { test } = require('node:test'), assert = require('node:assert/strict');
const { createProgramLsFetcher } = require('../../program-ls');

function build(responder) {
    const tokens = ['OLD', 'NEW'], rejected = [], used = [];
    let current = null;
    const token = { get: async () => (current ||= tokens.shift()), reject: t => { rejected.push(t); if (!t || t === current) current = null; } };
    const http = { post: async (url, body, { headers }) => { used.push(headers.authorization); return responder(headers.authorization); } };
    return { fetcher: createProgramLsFetcher({ http, token }), rejected, used };
}
const stale = status => ({ response: { status, data: { rsp_cd: status === 500 ? 'IGW00121' : '', rsp_msg: '' } } });

test('500 + IGW00121이면 토큰을 버리고 다음 조회는 새 토큰으로 나간다', async () => {
    const { fetcher, rejected, used } = build(auth => { if (auth === 'Bearer OLD') throw stale(500); return { data: { t1637OutBlock1: [{ time: '0900' }] } }; });
    await assert.rejects(() => fetcher.fetch('005930'), /IGW00121/);
    assert.deepEqual(rejected, ['OLD']);
    const rows = await fetcher.fetch('005930');
    assert.equal(rows.length, 1);
    assert.deepEqual(used, ['Bearer OLD', 'Bearer NEW'], '실패 뒤에는 같은 낡은 토큰을 다시 쓰지 않는다');
});
test('401도 예전처럼 토큰을 버린다', async () => {
    const { fetcher, rejected } = build(() => { throw stale(401); });
    await assert.rejects(() => fetcher.fetch('005930'));
    assert.deepEqual(rejected, ['OLD']);
});
test('토큰과 무관한 실패(500 다른 코드)는 토큰을 버리지 않는다', async () => {
    const { fetcher, rejected } = build(() => { throw { response: { status: 500, data: { rsp_cd: 'IGW00201', rsp_msg: '호출 거래건수를 초과하였습니다.' } } }; });
    await assert.rejects(() => fetcher.fetch('005930'));
    assert.deepEqual(rejected, []);
});

test('IGW00201이면 LS 응답 설명(rsp_msg)과 한도 관련 머리글을 오류에 붙인다(2026-12-30, 호출은 늘지 않음)', async () => {
    const { fetcher } = build(() => { throw { response: { status: 500, data: { rsp_cd: 'IGW00201', rsp_msg: '호출 거래건수를 초과하였습니다.' }, headers: { 'x-ratelimit-remaining': '0', 'content-type': 'application/json', authorization: 'SECRET' } } }; });
    const error = await fetcher.fetch('005930').then(() => null, e => e);
    assert.ok(error, '실패해야 한다');
    assert.match(error.message, /IGW00201/, '기존 오류 문구는 그대로(정규식 판정이 쓴다)');
    assert.match(error.lsDetail, /rsp_msg=호출 거래건수를 초과하였습니다/);
    assert.match(error.lsDetail, /x-ratelimit-remaining=0/);
    assert.doesNotMatch(error.lsDetail, /SECRET|content-type/, '한도와 무관한 머리글(인증 포함)은 남기지 않는다');
});
