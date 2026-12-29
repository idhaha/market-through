'use strict';
// 프로그램 순매수의 LS 원천(2026-12-29): t1637(종목별 프로그램매매추이, 분)을 통합(U)으로 받는다. 한 번에 그날 줄이 모두 온다.
// 토큰은 앱키 50 전용(ls-key-token.js)이다. 호출 간격(초당 1건)은 program-net-buy.js의 한 줄 대기열이 지킨다.
const URL = 'https://openapi.ls-sec.co.kr:8080/stock/program';

function createProgramLsFetcher({ http, token }) {
    async function fetch(code) {
        const rejectedToken = await token.get();
        let response;
        try {
            response = await http.post(URL, { t1637InBlock: { gubun1: '0', gubun2: '0', shcode: code, date: '', time: '', cts_idx: 9999, exchgubun: 'U' } }, {
                headers: { authorization: `Bearer ${rejectedToken}`, 'Content-Type': 'application/json; charset=UTF-8', tr_cd: 't1637', tr_cont: 'N', tr_cont_key: '' }, timeout: 10000 });
        } catch (error) {
            if (error.response?.status === 401) token.reject(rejectedToken);
            const rsp = error.response?.data?.rsp_cd;
            throw new Error(`LS t1637 ${error.response?.status || ''} ${rsp || error.message}`.trim());
        }
        const rows = response.data?.t1637OutBlock1;
        if (!Array.isArray(rows)) throw new Error('LS t1637 응답 형식 오류 ' + String(response.data?.rsp_cd || ''));
        return rows;
    }
    return { fetch };
}

module.exports = { createProgramLsFetcher };
