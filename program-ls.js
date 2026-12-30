'use strict';
// 프로그램 순매수의 LS 원천(2026-12-29): t1637(종목별 프로그램매매추이, 분)을 통합(U)으로 받는다. 한 번에 그날 줄이 모두 온다.
// 토큰은 앱키 50 전용(ls-key-token.js)이다. 호출 간격(초당 1건)은 program-net-buy.js의 한 줄 대기열이 지킨다.
const { lsTokenRejected } = require('./ls-market-supply');
const URL = 'https://openapi.ls-sec.co.kr:8080/stock/program';

function createProgramLsFetcher({ http, token }) {
    async function fetch(code, trace = null) {
        const rejectedToken = await token.get();
        let response;
        try {
            if (trace) trace.sentAt = Date.now(); // 2026-12-30: 실제로 요청을 내보내는 시각(IGW00201 원인 분석용)
            response = await http.post(URL, { t1637InBlock: { gubun1: '0', gubun2: '0', shcode: code, date: '', time: '', cts_idx: 9999, exchgubun: 'U' } }, {
                headers: { authorization: `Bearer ${rejectedToken}`, 'Content-Type': 'application/json; charset=UTF-8', tr_cd: 't1637', tr_cont: 'N', tr_cont_key: '' }, timeout: 10000 });
        } catch (error) {
            // 2026-12-30: LS는 낡은 토큰에 401이 아니라 500 + IGW00121로 답한다(12/30 07:47 이후 208건 연속 실패). 이 경우에도 토큰을 버려 다음 조회에서 새로 받는다.
            if (lsTokenRejected(error.response?.status, error.response?.data) || error.response?.data?.rsp_cd === 'IGW00121') token.reject(rejectedToken);
            const rsp = error.response?.data?.rsp_cd;
            const failure = new Error(`LS t1637 ${error.response?.status || ''} ${rsp || error.message}`.trim());
            // 2026-12-30: IGW00201의 원인(어느 한도인지)을 가리려고 LS 응답 설명(rsp_msg)과 한도 관련 응답 머리글을 같이 남긴다(호출은 늘지 않는다).
            const headers = Object.entries(error.response?.headers || {}).filter(([name]) => /limit|remain|retry|reset|rate|tr_|x-/i.test(name)).map(([name, value]) => `${name}=${String(value).slice(0, 40)}`).join(',');
            failure.lsDetail = `rsp_msg=${String(error.response?.data?.rsp_msg ?? '').slice(0, 80)}${headers ? ' · 머리글 ' + headers.slice(0, 200) : ''}`;
            throw failure;
        }
        const rows = response.data?.t1637OutBlock1;
        if (!Array.isArray(rows)) throw new Error('LS t1637 응답 형식 오류 ' + String(response.data?.rsp_cd || ''));
        return rows;
    }
    return { fetch };
}

module.exports = { createProgramLsFetcher };
