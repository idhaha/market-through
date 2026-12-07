const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), path = require('node:path'), os = require('node:os');
const { mainAccount, supplyAccount } = require('../../kis-accounts');

test('종목수급 전용 계좌(_46)가 있고 기존 계좌와 다르면 따로 쓰고, 없거나 같으면 기존 계좌를 쓴다', () => {
    const base = { EFRIEND_DOMAIN: 'https://d', EFRIEND_APPKEY_98: 'k98', EFRIEND_SECRETKEY_98: 's98' };
    assert.deepEqual(supplyAccount({ ...base, EFRIEND_APPKEY_46: 'k46', EFRIEND_SECRETKEY_46: 's46' }), { domain: 'https://d', appKey: 'k46', secretKey: 's46', separate: true });
    assert.equal(supplyAccount(base).separate, false);
    assert.equal(supplyAccount(base).appKey, 'k98');
    assert.equal(supplyAccount({ ...base, EFRIEND_APPKEY_46: 'k46' }).separate, false, '시크릿이 없으면 따로 쓰지 않는다');
    assert.equal(supplyAccount({ ...base, EFRIEND_APPKEY_46: 'k98', EFRIEND_SECRETKEY_46: 's98' }).separate, false, '같은 키를 두 번 넣어도 큐를 나누지 않는다');
});

test('_98이 없으면 예전 이름 EFRIEND_APPKEY를 기존 계좌로 보고, _98이 있으면 _98이 우선이다', () => {
    assert.equal(mainAccount({ EFRIEND_APPKEY: 'kx', EFRIEND_SECRETKEY: 'sx' }).appKey, 'kx');
    assert.equal(mainAccount({ EFRIEND_APPKEY: 'kx', EFRIEND_APPKEY_98: 'k98' }).appKey, 'k98', '_98이 있으면 _98이 우선이다');
});

// server.js의 토큰 구간을 그대로 떼어 실행한다(계좌마다 토큰이 따로이고, 한 계좌 토큰 거절이 다른 계좌 토큰을 지우지 않는지).
test('한투 토큰은 앱키마다 따로 받고 따로 저장하며, 한 계좌의 거절이 다른 계좌 토큰을 지우지 않는다', async () => {
    const server = fs.readFileSync(path.resolve(__dirname, '../../server.js'), 'utf8');
    const region = server.slice(server.indexOf('// eFriend 토큰 캐싱을 위한 전역 변수'), server.indexOf('app.listen(PORT'));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kis-two-test-'));
    const posted = [];
    const context = { Date, Promise, fileLog: () => {}, path, crypto: require('node:crypto'), fs, __dirname: root, console: { error: () => {} },
        axios: { post: async (url, body) => { posted.push(body.appkey); return { data: { access_token: 'tok-' + body.appkey, expires_in: 86400 } }; } } };
    vm.createContext(context);
    vm.runInContext(region + '\nthis.getToken=getEfriendAccessToken;this.invalidate=invalidateKisToken;', context);
    assert.equal(await context.getToken('d', 'k98', 's'), 'tok-k98');
    assert.equal(await context.getToken('d', 'k46', 's'), 'tok-k46');
    assert.equal(await context.getToken('d', 'k98', 's'), 'tok-k98');
    assert.deepEqual(posted, ['k98', 'k46'], '계좌마다 한 번씩만 발급한다');
    const files = fs.readdirSync(path.join(root, 'data', 'kis-token'));
    assert.equal(files.filter(name => /^token-.*\.json$/.test(name)).length, 2, '계좌마다 파일이 따로 있다');
    // 방금 받은 토큰은 60초 안이라 거절돼도 지우지 않는다. 발급 시각을 과거로 돌려 거절을 시험한다.
    for (const file of files) { const full = path.join(root, 'data', 'kis-token', file), j = JSON.parse(fs.readFileSync(full, 'utf8')); j.issuedAt = Date.now() - 120000; fs.writeFileSync(full, JSON.stringify(j)); }
    vm.runInContext('for (const e of kisTokens.values()) e.issuedAt = Date.now() - 120000;', context);
    assert.equal(context.invalidate('k46'), true);
    assert.equal(await context.getToken('d', 'k98', 's'), 'tok-k98', '다른 계좌 토큰은 그대로다');
    assert.deepEqual(posted, ['k98', 'k46'], 'k98은 다시 발급하지 않았다');
    assert.equal(await context.getToken('d', 'k46', 's'), 'tok-k46');
    assert.deepEqual(posted, ['k98', 'k46', 'k46'], 'k46만 새로 발급했다');
    fs.rmSync(root, { recursive: true, force: true });
});

test('실시간 계좌 목록은 전용(_46) → 기존(_98) → 그 밖의 숫자 계좌 순이고, 같은 앱키는 한 번만 넣는다', () => {
    const { realtimeAccounts } = require('../../kis-accounts');
    const env = { EFRIEND_DOMAIN: 'https://d', EFRIEND_APPKEY_98: 'k98', EFRIEND_SECRETKEY_98: 's98', EFRIEND_APPKEY_46: 'k46', EFRIEND_SECRETKEY_46: 's46',
        EFRIEND_APPKEY_12: 'k12', EFRIEND_SECRETKEY_12: 's12', EFRIEND_APPKEY_77: 'k77' };
    assert.deepEqual(realtimeAccounts(env).map(a => a.appKey), ['k46', 'k98', 'k12'], '시크릿이 없는 _77은 넣지 않는다');
    assert.deepEqual(realtimeAccounts({ EFRIEND_DOMAIN: 'd', EFRIEND_APPKEY: 'kx', EFRIEND_SECRETKEY: 'sx' }).map(a => a.appKey), ['kx'], '_46이 없으면 기존 계좌 하나');
    assert.deepEqual(realtimeAccounts({}), [], '계좌가 아예 없으면 빈 목록(서비스는 credentials() 하나로 돌아간다)');
});

test('시작 점검 줄은 키 값을 쓰지 않고, 빠진 계좌와 반쪽 계좌를 경고하며, 실시간은 80종목까지라고 적는다', () => {
    const { accountLines } = require('../../kis-accounts');
    const full = accountLines({ EFRIEND_DOMAIN: 'd', EFRIEND_APPKEY_98: 'SECRET98', EFRIEND_SECRETKEY_98: 'SECRETS98', EFRIEND_APPKEY_46: 'SECRET46', EFRIEND_SECRETKEY_46: 'SECRETS46' });
    assert.equal(full.length, 1); assert.match(full[0], /전용 계좌\(_46\)와 별도 호출 큐/); assert.match(full[0], /80종목/);
    assert.ok(!full.join('').includes('SECRET'), '키 값은 로그에 쓰지 않는다');
    assert.ok(accountLines({ EFRIEND_DOMAIN: 'd', EFRIEND_APPKEY_46: 'k', EFRIEND_SECRETKEY_46: 's' }).some(line => /기존 계좌.*없거나 반쪽/.test(line)));
    assert.ok(accountLines({ EFRIEND_DOMAIN: 'd', EFRIEND_APPKEY_98: 'k', EFRIEND_SECRETKEY_98: 's', EFRIEND_APPKEY_46: 'k' }).some(line => /하나만 있어/.test(line)));
    assert.ok(accountLines({ EFRIEND_APPKEY_98: 'k', EFRIEND_SECRETKEY_98: 's' }).some(line => /EFRIEND_DOMAIN/.test(line)));
});
