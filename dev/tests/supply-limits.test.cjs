const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { MAX_STOCKS, MAX_KEEP } = require('../../supply-limits');
const read = file => fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8');

test('종목수 상한은 supply-limits.js 한 곳에만 숫자로 정의되고 나머지는 그 값을 가져다 쓴다', () => {
    for (const file of ['supply-store.js', 'supply-service.js', 'kis-accounts.js', 'broker-stock-supply.js', 'ls-stock-futures.js', 'public/rank-supply-chart.js', 'dev/register-themes-csv.cjs']) {
        assert.ok(!/(MAX_STOCKS|MAX_KEEP|MAX_REALTIMEw*|PER_CONNECTION)s*=s*d/.test(read(file)), file + '에 상한 숫자를 다시 적지 않는다');
    }
    assert.ok(MAX_STOCKS >= 1 && MAX_KEEP >= 1 && MAX_KEEP <= MAX_STOCKS);
});

test('문서와 데이터수집 i에 글로 적힌 상한 숫자가 상수와 같다(상수를 바꾸면 여기서 알려 준다)', () => {
    const policy = read('docs/STOCK_SUPPLY_ROTATION_POLICY.md'), info = read('public/data-collection-info.js');
    assert.ok(policy.includes('| 등록 상한 | ' + MAX_STOCKS + '종목'), '정책 문서 표');
    assert.ok(policy.includes('등록 ' + MAX_STOCKS + ' · 계속 저장 ' + MAX_KEEP), '정책 문서 구현 상태');
    assert.ok(info.includes('등록 ' + MAX_STOCKS + '종목이면 한 바퀴 약 ' + MAX_STOCKS + '초'), '데이터수집 i 순환 행');
    assert.ok(info.includes('모두 합쳐 ' + MAX_STOCKS + '종목'), '데이터수집 i 실시간 행');
});
