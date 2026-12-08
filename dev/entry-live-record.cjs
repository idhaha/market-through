'use strict';
// 진입 · 청산 시험의 증권사 응답 기록(2026-12-08). 12/8 살아 있는 주문을 "없어졌다"고 판단했을 때 응답 원문이 없어 원인을 확인하지 못했다.
// 미체결(ka10075) · 체결(kt00009) · 주문(kt1000x) 응답을 시험 결과 폴더의 responses.jsonl에 적는다. 조회 · 주문 동작은 바꾸지 않는다.
const fs = require('node:fs'), path = require('node:path');
const WATCHED = /^(ka10075|kt00009|kt1000\d)$/;

module.exports = function recordingHttp(http, outDir) {
    const write = row => { try { fs.appendFileSync(path.join(outDir, 'responses.jsonl'), JSON.stringify({ at: new Date(Date.now() + 9 * 3600000).toISOString().slice(11, 23), ...row }) + '\n'); } catch {} };
    return {
        async post(url, body, config) {
            const api = config?.headers?.['api-id'];
            if (!WATCHED.test(String(api))) return http.post(url, body, config);
            try {
                const response = await http.post(url, body, config);
                write({ api, request: body, status: response.status, data: response.data });
                return response;
            } catch (error) { write({ api, request: body, error: String(error.message).slice(0, 120) }); throw error; }
        },
    };
};
