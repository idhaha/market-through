'use strict';
// LS 접근 토큰(앱키 하나당 하나, 2026-12-29): 두 번째 LS 앱키(LS_APPKEY_50)용. 기본 앱키 토큰(ls-market-supply)과 파일·캐시를 섞지 않는다.
// 같은 앱키로 다시 받으면 같은 토큰이 오므로 서버 재시작 때 다시 받아도 안전하지만, 파일에 남겨 재발급을 줄인다(권한 600).
const fs = require('node:fs');
const path = require('node:path');

function createLsKeyToken({ appKey, secretKey, file, http = require('axios'), now = Date.now, log = () => {} }) {
    let token = null, expires = 0, fileRead = false, pending = null;
    async function issue() {
        log('LS 토큰 발급 시도(' + path.basename(file) + ')');
        const response = await http.post('https://openapi.ls-sec.co.kr:8080/oauth2/token',
            new URLSearchParams({ grant_type: 'client_credentials', appkey: appKey, appsecretkey: secretKey, scope: 'oob' }).toString(),
            { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 });
        const data = response.data || {};
        if (!data.access_token) throw new Error('LS 토큰 응답에 토큰이 없습니다');
        token = data.access_token;
        expires = now() + Math.max(60, Number(data.expires_in || data.expire_in) || 3600) * 1000;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file + '.tmp', JSON.stringify({ token, expires, issuedAt: now() }), { mode: 0o600 });
            fs.renameSync(file + '.tmp', file);
        } catch {}
        return token;
    }
    async function get() {
        if (token && now() < expires - 60000) return token;
        if (!fileRead) {
            fileRead = true;
            try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); if (typeof saved.token === 'string' && saved.token && saved.expires > now() + 60000) { token = saved.token; expires = saved.expires; return token; } } catch {}
        }
        if (!pending) pending = issue().finally(() => { pending = null; });
        return pending;
    }
    // 거부된 토큰이 지금 토큰일 때만 버린다(이미 새로 받은 토큰을 늦게 온 거부 응답이 버리지 않게).
    function reject(rejected) { if (rejected && rejected !== token) return; token = null; expires = 0; fileRead = true; try { fs.rmSync(file, { force: true }); } catch {} }
    return { get, reject };
}

module.exports = { createLsKeyToken };
