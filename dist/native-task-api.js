import { V2ObservationApi, V2ResponseBoundError } from "./v2-observation-api.js";
const object = (v) => { if (!v || typeof v !== 'object' || Array.isArray(v))
    throw Error('Invalid native task response'); return v; };
const session = (v) => { if (!/^ses_[A-Za-z0-9_-]{1,160}$/.test(v))
    throw Error('Invalid native task session'); return encodeURIComponent(v); };
export class NativeTaskApi extends V2ObservationApi {
    async session(id, signal = AbortSignal.timeout(5000)) {
        const data = object(object(await this.read(`/api/session/${session(id)}`, signal)).data);
        if (data.id !== id || !this.matchesWorkspace(object(data.location).directory))
            throw Error('Native task workspace mismatch');
        return data;
    }
    async messagePage(id, cursor, signal = AbortSignal.timeout(5000), limit = 6) {
        const q = new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : { order: 'desc' }) });
        let response;
        try {
            response = object(await this.read(`/api/session/${session(id)}/message?${q}`, signal));
        }
        catch (e) {
            if (e instanceof V2ResponseBoundError && limit > 1)
                return this.messagePage(id, cursor, signal, Math.max(1, Math.floor(limit / 2)));
            throw e;
        }
        if (!Array.isArray(response.data))
            throw Error('Invalid native transcript');
        const data = response.data.map(object), next = object(response.cursor).next;
        if (next !== undefined && next !== null && typeof next !== 'string')
            throw Error('Invalid native transcript cursor');
        return { data, next: typeof next === 'string' ? next : undefined };
    }
    async jobs(id, signal = AbortSignal.timeout(5000)) {
        const q = new URLSearchParams({ sessionID: id, descendants: 'true' });
        const response = object(await this.read(`/api/experimental/job?${q}`, signal));
        if (!Array.isArray(response.data) || response.data.length > 256)
            throw Error('Native job bound');
        return response.data.map(v => {
            const j = object(v), time = object(j.time);
            if (typeof j.id !== 'string' || typeof j.sessionID !== 'string' || !['shell', 'subagent', 'image'].includes(String(j.kind)) || !['running', 'completed', 'error', 'cancelled'].includes(String(j.status)) || typeof time.started !== 'number' || !Number.isFinite(time.started) ||
                (j.kind === 'subagent' && typeof j.childSessionID !== 'string'))
                throw Error('Unknown native job schema');
            return { id: j.id, kind: j.kind, sessionID: j.sessionID, ...(typeof j.childSessionID === 'string' ? { childSessionID: j.childSessionID } : {}), status: j.status, started: time.started };
        });
    }
    async probe(signal = AbortSignal.timeout(5000)) {
        const result = object(await this.read('/api/experimental/job', signal));
        if (!Array.isArray(result.data))
            throw Error('Native job read capability unavailable');
    }
    async alertDelivery(parent, id) {
        const response = object(await this.read(`/api/session/${session(parent)}/inbox`, AbortSignal.timeout(5000)));
        if (!Array.isArray(response.data) || response.data.length > 1024)
            throw Error('Native inbox bound');
        const queued = response.data.map(object).find(r => r.id === id);
        if (queued)
            return { queued: true, record: queued };
        if (!/^msg_[A-Za-z0-9_-]{1,176}$/.test(id))
            throw Error('Invalid alert message ID');
        try {
            return { queued: false, record: object(object(await this.read(`/api/session/${session(parent)}/message/${encodeURIComponent(id)}`, AbortSignal.timeout(5000))).data) };
        }
        catch (e) {
            if (e instanceof Error && e.message === 'V2 monitoring response unavailable: HTTP 404')
                return;
            throw e;
        }
    }
    async cancelInbox(parent, id) {
        if (!/^msg_[A-Za-z0-9_-]{1,176}$/.test(id))
            throw Error('Invalid alert inbox identity');
        await this.request(`/api/session/${session(parent)}/inbox/${encodeURIComponent(id)}`, AbortSignal.timeout(5000), 'DELETE');
    }
    async result(child, id) {
        if (!/^msg_[A-Za-z0-9_-]{1,176}$/.test(id))
            throw Error('Invalid native result identity');
        await this.session(child);
        const r = object(object(await this.read(`/api/session/${session(child)}/message/${encodeURIComponent(id)}`, AbortSignal.timeout(5000))).data);
        if (r.id !== id || r.type !== 'assistant' || !Array.isArray(r.content))
            throw Error('Native result identity mismatch');
        return r.content.map(object).filter(p => p.type === 'text').map(p => { if (typeof p.text !== 'string')
            throw Error('Invalid native result text'); return p.text; }).join('\n\n');
    }
}
