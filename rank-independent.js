'use strict';
const crypto = require('crypto');

// Short-lived capability channel. No market credentials or disk persistence.
function createRankIndependentRelay({ now = Date.now, refresh, request, schedule = setInterval, marketAlerts, onPeerActivity=()=>{}, canAutoRefresh=()=>true, session=()=>null } = {}) {
    const channels = new Map();
    const ttl = 120000;
    const hash = value => crypto.createHash('sha256').update(String(value || '')).digest('hex');
    // 2026-11-20: 창 주소(#token=)의 값은 '여는 토큰'이다. 앱 실행 인자로 PC 안에 남으므로 5분 안에 한 번만 '창 토큰'으로 바꿔 줄 수 있고
    // (peer/:id/exchange), 이후 peer 요청은 창 토큰으로만 받는다. 메인 페이지는 owner 응답으로 창 토큰을 받아 서버 재시작 뒤 복구에 쓴다.
    const launchMs = 5 * 60000;
    function newChannel(email, launch, ownerKey, peerToken) {
        return { owner: email, ownerKey: hash(ownerKey), launch: hash(launch), launchBy: peerToken ? 0 : now() + launchMs, token: peerToken ? hash(peerToken) : null, peerToken: peerToken || null, epoch: crypto.randomUUID(),
            generation: 0, nextRefresh: 0, refreshing: false, data: null, error: false, overrides: {}, ownerSeen: now(), peerSeen: 0, snapshot: null, version: 0, commands: [], commandIds: new Set(), replies: {}, closed: false };
    }
    function prune() {
        for (const [id, channel] of channels) if (now() - Math.max(channel.ownerSeen, channel.peerSeen) > ttl) channels.delete(id);
    }
    function owner(req, res) {
        prune();
        const channel = channels.get(req.params.id);
        if (!channel || channel.owner !== req.authUser.email || channel.ownerKey !== hash(req.get('X-Rank-Owner'))) {
            res.status(404).json({ error: '독립창 연결이 종료되었습니다.' }); return null;
        }
        channel.ownerSeen = now(); return channel;
    }
    function peer(req, res) {
        prune();
        const channel = channels.get(req.params.id);
        const token = hash((req.get('Authorization') || '').replace(/^Bearer /, ''));
        if (!channel || !channel.token || !crypto.timingSafeEqual(Buffer.from(channel.token), Buffer.from(token))) {
            res.status(401).json({ error: '독립창 연결이 만료되었습니다.' }); return null;
        }
        channel.peerSeen = now(); return channel;
    }
    const intervals = { '5': 30000, '1': 60000, '2m': 120000, '3m': 180000, '4m': 240000, '5m': 300000, '2': 600000, '3': 3600000, '4': 30000 };
    const intervalFor = channel => intervals[channel.snapshot?.conditions?.refreshInterval] || 600000;
    async function update(channel) {
        if (!refresh || !channel.snapshot || channel.refreshing || channel.closed) return;
        channel.manualRefresh=false;
        channel.refreshing = true;
        const generation = channel.generation;
        try {
            const data = await refresh({ ...channel.snapshot, peerChart: channel.peerChart, peerSupply: channel.peerSupply }, channel.owner);
            if (generation === channel.generation) {
                channel.data = { ...data, at: now() }; channel.error = false; channel.version++;
            }
        } catch { channel.error = true; }
        finally { channel.refreshing = false; channel.nextRefresh = generation === channel.generation ? now() + intervalFor(channel) : 0; }
    }
    if (refresh) {
        const timer = schedule(() => {
            prune();
            for (const channel of channels.values()) if (channel.peerSeen && now() - channel.peerSeen < ttl && now() >= channel.nextRefresh && (channel.manualRefresh || canAutoRefresh())) update(channel);
        }, 1000);
        timer.unref?.();
    }
    function compactState(state){
        if(!state)return state;
        const {points,candles,priceHistory,minuteDays,...metadata}=state;return metadata;
    }
    function compactSnapshot(snapshot){return snapshot?{...snapshot,chart:compactState(snapshot.chart),supply:compactState(snapshot.supply)}:snapshot;}
    async function executeRequest(channel, command) {
        channel.requests = (channel.requests || 0) + 1;
        try {
            const result = await request(command, channel.owner);
            if (command.path === '/api/supply/watchlist' && command.method === 'PUT' && result.success && !command.body?.themes) { // 테마만 바꾼 저장은 독립창을 다시 받지 않는다
                if (channel.snapshot?.supply) channel.snapshot.supply.config = result;
                channel.generation++; channel.nextRefresh = 0; channel.data = null; channel.version++;
                channel.commands.push({ id: crypto.randomUUID(), type: 'supply-watchlist' });
            }
            if (command.path === '/api/concentration-chart' && !command.body?.cursor && !command.body?.debug_five && result.success && channel.snapshot) {
                const chart = { ...channel.snapshot.chart, selection: command.pinned ? channel.snapshot.chart?.selection : command.selection,
                    mode: command.body.mode, interval: command.body.interval };
                if (!command.pinned) {
                    Object.assign(chart, { points: result.points, cursor: result.cursor, hasMore: result.has_more, busy: false, status: '조회 완료' });
                    channel.snapshot.chart = chart; channel.pendingChart = chart;
                    channel.generation++; channel.nextRefresh = 0;
                    if (channel.data) channel.data.chart = chart;
                    channel.version++;
                    channel.commands.push({ id: crypto.randomUUID(), type: 'server-chart', chart });
                }
            }
            channel.replies[command.id] = { id: command.id, status: 200, body: JSON.stringify(result) };
        } catch (error) { channel.replies[command.id] = { id: command.id, status: error.status || 502, body: JSON.stringify({ success: false, error: error.message }) }; }
        finally {
            channel.requests--;
            while (Object.keys(channel.replies).length > 32 || Buffer.byteLength(JSON.stringify(channel.replies)) > 4000000) delete channel.replies[Object.keys(channel.replies)[0]];
        }
    }
    function mount(app) {
        app.use('/api/rank-independent', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
        app.post('/api/rank-independent', (req, res) => {
            prune();
            if (channels.size >= 8 || [...channels.values()].filter(channel => channel.owner === req.authUser.email).length >= 2) return res.status(503).json({ error: '열린 독립창을 닫고 다시 실행하세요.' });
            const id = crypto.randomBytes(16).toString('hex');
            const token = crypto.randomBytes(32).toString('hex');
            const ownerKey = crypto.randomBytes(32).toString('hex');
            channels.set(id, newChannel(req.authUser.email, token, ownerKey));
            res.json({ id, token, ownerKey });
        });
        // 독립창이 여는 토큰을 창 토큰으로 바꾼다(5분 안에 한 번). 쿠키 없이 부르는 곳이라 server.js가 이 경로를 로그인 확인에서 뺀다
        app.post('/api/rank-independent/peer/:id/exchange', (req, res) => {
            prune();
            const channel = channels.get(req.params.id), launch = hash((req.get('Authorization') || '').replace(/^Bearer /, ''));
            if (!channel || !channel.launchBy || channel.launchBy <= now() || !crypto.timingSafeEqual(Buffer.from(channel.launch), Buffer.from(launch)))
                return res.status(401).json({ error: channel && channel.launchBy === 0 ? '이미 쓴 연결입니다. 메인 페이지에서 독립창 버튼을 다시 누르세요.' : '독립창 연결이 만료되었습니다. 메인 페이지에서 독립창 버튼을 다시 누르세요.' });
            const peerToken = crypto.randomBytes(32).toString('hex');
            channel.token = hash(peerToken); channel.peerToken = peerToken; channel.launchBy = 0; channel.peerSeen = now();
            res.json({ token: peerToken });
        });
        // Only the authenticated main page can restore a lost in-memory channel.
        // Reusing its capability keeps the already-open native window connected.
        app.post('/api/rank-independent/:id/recover', (req, res) => {
            if (!req.authUser?.email) return res.status(401).json({ error: '로그인이 필요합니다.' });
            const { token, ownerKey } = req.body || {}, id = req.params.id, peerToken = req.body?.peerToken || null;
            if (!/^[a-f0-9]{32}$/.test(id) || !/^[a-f0-9]{64}$/.test(token || '') || !/^[a-f0-9]{64}$/.test(ownerKey || '') || (peerToken && !/^[a-f0-9]{64}$/.test(peerToken)))
                return res.status(400).json({ error: '잘못된 복구 정보입니다.' });
            prune();
            const existing = channels.get(id);
            if (existing) {
                if (existing.owner !== req.authUser.email || existing.ownerKey !== hash(ownerKey) || existing.launch !== hash(token))
                    return res.status(403).json({ error: '연결 소유자가 일치하지 않습니다.' });
                if (existing.closed) return res.status(409).json({ error: '닫힌 독립창입니다.' });
                existing.ownerSeen = now();
            } else {
                if (channels.size >= 8 || [...channels.values()].filter(channel => channel.owner === req.authUser.email).length >= 2)
                    return res.status(503).json({ error: '독립창 연결 한도를 초과했습니다.' });
                channels.set(id, newChannel(req.authUser.email, token, ownerKey, peerToken));
            }
            res.json({ success: true });
        });
        app.post('/api/rank-independent/:id/owner', (req, res) => {
            const channel = owner(req, res); if (!channel) return;
            const acknowledgements = new Set((req.body.acks || []).slice(0, 32));
            channel.commands = channel.commands.filter(command => !acknowledgements.has(command.id));
            if (acknowledgements.has(channel.pendingSupplyCommandId)) { channel.pendingSupply = null; channel.pendingSupplyCommandId = null; }
            if (req.body.snapshot) {
                if (Buffer.byteLength(JSON.stringify(req.body.snapshot)) > 2000000) return res.status(413).json({ error: '데이터가 너무 큽니다.' });
                const incoming = req.body.snapshot;
                if (channel.pendingSupply) {
                    const key = value => JSON.stringify([value?.selected, value?.mode, value?.visibleSeries]);
                    if (key(incoming.supply) === key(channel.pendingSupply)) channel.pendingSupply = null;
                    else incoming.supply = channel.pendingSupply;
                }
                if (channel.pendingChart) {
                    const key = chart => JSON.stringify([chart?.selection?.code, chart?.mode, chart?.interval]);
                    if (key(incoming.chart) === key(channel.pendingChart)) channel.pendingChart = null;
                    else incoming.chart = channel.pendingChart;
                }
                for (const [key, value] of Object.entries(channel.overrides)) if (incoming.conditions?.[key] === value) delete channel.overrides[key];
                incoming.conditions = { ...incoming.conditions, ...channel.overrides };
                if (channel.peerSupply && incoming.supply) channel.peerSupply = { ...channel.peerSupply, mode: incoming.supply.mode, showCandles: incoming.supply.showCandles, visibleSeries: incoming.supply.visibleSeries };
                const key = value => JSON.stringify([value?.conditions, value?.chart?.selection?.code, value?.chart?.mode, value?.chart?.interval, value?.supply?.selected, value?.supply?.mode, value?.supply?.showCandles, value?.supply?.visibleSeries, value?.supply?.config?.revision]);
                if (key(incoming) !== key(channel.snapshot)) { channel.generation++; channel.nextRefresh = 0; channel.data = null; }
                channel.snapshot = incoming; channel.version++;
            }
            for (const reply of (req.body.replies || []).slice(0, 32)) {
                if (typeof reply.id === 'string' && /^[a-f0-9-]{36}$/.test(reply.id) && Buffer.byteLength(JSON.stringify(reply)) <= 2000000) channel.replies[reply.id] = reply;
            }
            const replies = Object.keys(channel.replies);
            for (const key of replies.slice(0, Math.max(0, replies.length - 32))) delete channel.replies[key];
            while (Buffer.byteLength(JSON.stringify(channel.replies)) > 4000000) delete channel.replies[Object.keys(channel.replies)[0]];
            res.json({ commands: channel.commands.slice(), connected: channel.peerSeen > 0 && now() - channel.peerSeen < ttl, closed: channel.closed, ...(channel.peerToken ? { peerToken: channel.peerToken } : {}) });
        });
        app.delete('/api/rank-independent/:id/owner', (req, res) => {
            if (!owner(req, res)) return; channels.delete(req.params.id); res.json({ success: true });
        });
        app.post('/api/rank-independent/peer/:id', (req, res) => {
            const channel = peer(req, res); if (!channel) return;
            onPeerActivity(req.params.id,req.body.close!==true);
            // 시장경보 확인(2026-12-12): 독립창에서도 누르면 메인창에서 누른 것과 같이 처리한다(이전에는 메인창만 가능했다)
            if (req.body.marketAlertAck != null) {
                if (!Array.isArray(req.body.marketAlertAck) || req.body.marketAlertAck.length > 64 || req.body.marketAlertAck.some(id => typeof id !== 'string')) return res.status(400).json({ error: '시장경보 확인 요청이 올바르지 않습니다.' });
                if (req.body.marketAlertAck.length) try { marketAlerts?.acknowledge(channel.owner, req.body.marketAlertAck); } catch (error) { return res.status(error.status || 500).json({ error: '경보 확인 요청을 처리하지 못했습니다.' }); }
            }
            if (req.body.pinned === false) channel.peerChart = null;
            for (const id of (req.body.acks || []).slice(0, 32)) delete channel.replies[id];
            if (req.body.close) channel.closed = true;
            if (req.body.command) {
                const id = req.body.command.id;
                if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) return res.status(400).json({ error: '잘못된 명령 ID입니다.' });
                if (channel.commands.length >= 32 || (channel.requests || 0) >= 4 || Buffer.byteLength(JSON.stringify(req.body.command)) > 8192) return res.status(429).json({ error: '요청이 너무 많습니다.' });
                if (!channel.commandIds.has(id)) {
                    const command = req.body.command;
                    if (command.type === 'supply-display' && channel.snapshot?.supply && ['day', 'minute'].includes(command.settings?.mode)) {
                        const old = channel.snapshot.supply;
                        const fields = ['selected', 'mode', 'visibleSeries'];
                        const changes = Object.fromEntries((Array.isArray(command.changed) ? command.changed : Object.keys(command.settings || {})).filter(key => fields.includes(key)).map(key => [key, command.settings[key]]));
                        const settings = { ...old, ...changes };
                        const selected = command.pinned ? old.selected : settings.selected;
                        const changed = selected !== old.selected || settings.mode !== old.mode;
                        channel.snapshot.supply = { ...old, ...settings, selected, ...(changed ? { points: [], candles: [], cursor: null, hasMore: false, priceCursor: null, minuteDays: [], priceHistory: [] } : {}) };
                        channel.peerSupply = command.pinned ? settings : null;
                        channel.pendingSupply = channel.snapshot.supply;
                        channel.pendingSupplyCommandId = command.id;
                        channel.generation++; channel.nextRefresh = 0; channel.data = null; channel.version++;
                    }
                    if (command.type === 'request' && command.path === '/api/concentration-chart' && command.pinned && !command.body?.cursor && !command.body?.debug_five) {
                        channel.peerChart = { selection: command.selection, mode: command.body?.mode, interval: command.body?.interval };
                    }
                    if (command.type === 'conditions') {
                        for (const [key, value] of Object.entries(command.values || {})) {
                            const allowed = { mrktTp: ['000', '001', '101'], stexTp: ['1', '2', '3'], refreshInterval: Object.keys(intervals), rankIncludeEtf: ['0', '1'] };
                            if (allowed[key]?.includes(value)) channel.overrides[key] = value;
                        }
                        if (channel.snapshot) channel.snapshot.conditions = { ...channel.snapshot.conditions, ...channel.overrides };
                        channel.generation++; channel.nextRefresh = 0; channel.version++;
                    }
                    if (command.type === 'refresh') { channel.generation++; channel.nextRefresh = 0; channel.manualRefresh=true; }
                    if (command.type === 'request' && request && /^\/api\/(?:concentration-(chart|stock|stocks)|ls-concentration-chart|kis-supply\/chart|supply\/(watchlist|chart|candles))(\?|$)/.test(command.path || '')) executeRequest(channel, command);
                    else channel.commands.push(command);
                    channel.commandIds.add(id);
                    while (channel.commandIds.size > 128) channel.commandIds.delete(channel.commandIds.values().next().value);
                }
            }
            const replies = Object.values(channel.replies);
            const compact=req.body.compact===true;
            const snapshot=req.body.epoch===channel.epoch&&Number(req.body.version)===channel.version?null:channel.snapshot;
            const data=compact&&channel.data?{...channel.data,chart:compactState(channel.data.chart),peerChart:compactState(channel.data.peerChart),supply:compactState(channel.data.supply),peerSupply:compactState(channel.data.peerSupply)}:channel.data;
            res.json({marketAlerts:marketAlerts?.snapshot(channel.owner),tradingSession:session(),cacheScope:hash('rank-chart-cache:'+channel.owner),epoch:channel.epoch,version:channel.version,snapshot:compact?compactSnapshot(snapshot):snapshot,replies,serverRefresh:refresh?{data,interval:intervalFor(channel),error:channel.error,paused:!canAutoRefresh(),serverNow:now()}:null});
        });
    }
    return { mount };
}
module.exports = { createRankIndependentRelay };
