import { createHash, randomUUID } from 'node:crypto';
import { open, realpath, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
export const isDigest = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const digest = (data) => createHash('sha256').update(data).digest('hex');
const callKey = (c) => [c.parentSessionId, c.assistantId, c.callId].join(':');
// The signed working ledger authenticates the newest page by digest. Each
// immutable page authenticates its predecessor. No file discovery or trust in
// orphaned files from an interrupted write.
export class NativeHistory {
    directory;
    calls = new Set();
    owners = new Map();
    alerts = new Map();
    constructor(directory) {
        this.directory = directory;
    }
    has(call) { return this.calls.has(callKey(call)); }
    reports(parent, child) { return this.owners.get(parent + ':' + child) ?? []; }
    alertRoot(parent, message) { return this.alerts.get(parent + ':' + message); }
    index(page) {
        for (const c of page.calls) {
            this.calls.add(callKey(c));
            if (!c.childSessionId)
                continue; // Joined calls never own a report.
            const key = c.parentSessionId + ':' + c.childSessionId;
            const rows = this.owners.get(key) ?? [];
            rows.push({ assistantId: c.assistantId, callId: c.callId, taskId: c.taskId, rootId: c.rootId, submission: 'accepted' });
            this.owners.set(key, rows);
        }
        for (const a of page.alerts)
            this.alerts.set(a.parentSessionId + ':' + a.messageId, a.rootId);
    }
    async read(hash) {
        if (!isDigest(hash))
            throw Error('Invalid native history reference');
        const path = join(this.directory, 'history-' + hash + '.json');
        if (await realpath(path) !== path)
            throw Error('Redirected native history');
        const file = await open(path, 'r');
        try {
            if ((await file.stat()).size > 2 * 1024 * 1024)
                throw Error('Native history page too large');
            const data = await file.readFile('utf8');
            if (digest(data) !== hash)
                throw Error('Native history integrity mismatch');
            return JSON.parse(data);
        }
        finally {
            await file.close();
        }
    }
    async load(head) {
        while (head) {
            const page = await this.read(head);
            this.index(page);
            head = page.previous;
        }
    }
    async stage(previous, rows, alerts) {
        const page = { previous,
            calls: rows.map(({ taskId, parentSessionId, assistantId, callId, rootId, childSessionId, joinedTo }) => ({ taskId, parentSessionId, assistantId, callId, rootId, childSessionId: joinedTo ? undefined : childSessionId })),
            alerts: alerts.map(({ receipt: { parentSessionId, messageId, rootId } }) => ({ parentSessionId, messageId, rootId })) };
        const data = JSON.stringify(page), head = digest(data);
        if (Buffer.byteLength(data) > 2 * 1024 * 1024)
            throw Error('Native history page too large');
        const path = join(this.directory, 'history-' + head + '.json'), tmp = join(this.directory, 'history-' + randomUUID() + '.next');
        const file = await open(tmp, 'wx', 0o600);
        try {
            try {
                await file.writeFile(data);
                await file.sync();
            }
            finally {
                await file.close();
            }
            await rename(tmp, path);
        }
        finally {
            await unlink(tmp).catch(e => { if (e.code !== 'ENOENT')
                throw e; });
        }
        return { head, commit: () => this.index(page) };
    }
}
