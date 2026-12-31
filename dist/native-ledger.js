import { mkdir, open, realpath, rename, readFile, unlink, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { nativeSignatureCodec, parseNativeReceipt } from "./native-supervision-protocol.js";
import { NativeHistory, isDigest } from "./native-history.js";
const maxBytes = 2 * 1024 * 1024;
const id = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,180}$/.test(v);
const obj = (v) => { if (!v || typeof v !== 'object' || Array.isArray(v))
    throw Error('Invalid native ledger'); return v; };
function parse(value) {
    const r = obj(value);
    if (r.schemaVersion !== 1 || !Array.isArray(r.invocations) || !Array.isArray(r.alerts) ||
        (r.historyHead !== undefined && !isDigest(r.historyHead)))
        throw Error('Invalid native ledger schema');
    const invocations = r.invocations.map(v => {
        const t = obj(v);
        if (['taskId', 'attemptId', 'parentSessionId', 'rootId', 'assistantId', 'callId', 'agent'].some(k => !id(t[k])) ||
            (t.childSessionId !== undefined && !id(t.childSessionId)) || (t.baselineId !== undefined && !id(t.baselineId)) || (t.joinedTo !== undefined && !id(t.joinedTo)) || (t.resultId !== undefined && !id(t.resultId)) || (t.outcome !== undefined && !['completed', 'failed'].includes(String(t.outcome))) || (t.cancellation !== undefined && !['none', 'requested', 'acknowledged', 'unknown'].includes(String(t.cancellation))) ||
            (t.progressHash !== undefined && (typeof t.progressHash !== 'string' || !/^[a-f0-9]{64}$/.test(t.progressHash))) || (t.progressWall !== undefined && (typeof t.progressWall !== 'number' || !Number.isFinite(t.progressWall) || t.progressWall < 0)) ||
            typeof t.title !== 'string' || !/^[^\x00-\x1f\x7f]{1,500}$/.test(t.title) ||
            !['prepared', 'submitting', 'accepted', 'unknown'].includes(String(t.submission)) || typeof t.jobSeen !== 'boolean' || typeof t.settled !== 'boolean')
            throw Error('Invalid native invocation');
        let commands;
        if (t.commands !== undefined) {
            if (!Array.isArray(t.commands) || t.commands.length > 256)
                throw Error('Native command bound');
            commands = t.commands.map(v => { const c = obj(v); if (!id(c.callId) || (c.executionId !== undefined && !id(c.executionId)) || typeof c.stopped !== 'boolean')
                throw Error('Invalid native command claim'); return { callId: c.callId, ...(c.executionId ? { executionId: c.executionId } : {}), stopped: c.stopped }; });
            if (new Set(commands.map(c => c.callId)).size !== commands.length)
                throw Error('Duplicate native command');
        }
        return { taskId: t.taskId, attemptId: t.attemptId, parentSessionId: t.parentSessionId, rootId: t.rootId, assistantId: t.assistantId,
            callId: t.callId, agent: t.agent, title: t.title, ...(t.childSessionId ? { childSessionId: t.childSessionId } : {}),
            ...(t.baselineId ? { baselineId: t.baselineId } : {}), ...(t.joinedTo ? { joinedTo: t.joinedTo } : {}), ...(commands ? { commands } : {}), ...(t.outcome ? { outcome: t.outcome } : {}), ...(t.resultId ? { resultId: t.resultId } : {}), ...(t.cancellation ? { cancellation: t.cancellation } : {}), ...(t.progressHash ? { progressHash: t.progressHash, progressWall: t.progressWall } : {}), submission: t.submission, jobSeen: t.jobSeen, settled: t.settled };
    });
    if (new Set(invocations.map(t => t.taskId)).size !== invocations.length || new Set(invocations.map(t => [t.parentSessionId, t.assistantId, t.callId].join(':'))).size !== invocations.length)
        throw Error('Duplicate native invocation');
    for (const t of invocations)
        if (t.joinedTo && !invocations.some(owner => !owner.joinedTo && owner.taskId === t.joinedTo && owner.parentSessionId === t.parentSessionId && owner.childSessionId === t.childSessionId))
            throw Error('Invalid native followup owner');
    const alerts = r.alerts.map(v => {
        const a = obj(v), receipt = parseNativeReceipt(a.receipt);
        if (!invocations.some(t => t.taskId === receipt.taskId && t.attemptId === receipt.attemptId && t.parentSessionId === receipt.parentSessionId && t.rootId === receipt.rootId && t.childSessionId === receipt.childSessionId && t.assistantId === receipt.assistantId && t.callId === receipt.callId) ||
            (a.interruptionId !== undefined && !id(a.interruptionId)) ||
            !['suspected_stall', 'unreachable', 'cancel_unknown'].includes(String(a.health)) ||
            !['prepared', 'submitting', 'submitted', 'unknown', 'observed', 'handled', 'dropped'].includes(String(a.state)) || (a.handledBy !== undefined && !id(a.handledBy)) || (a.inspectedBy !== undefined && !id(a.inspectedBy)) || (a.resolved !== undefined && typeof a.resolved !== 'boolean'))
            throw Error('Invalid native alert');
        if (['observedAt', 'handledAt'].some(k => a[k] !== undefined && (typeof a[k] !== 'number' || !Number.isFinite(a[k]) || a[k] < 0)) ||
            a.recoveryOf !== undefined && (!id(a.recoveryOf) || ![1, 2].includes(a.recoveryStep)) || a.recoveryStep !== undefined && a.recoveryOf === undefined)
            throw Error('Invalid native recovery checkpoint');
        if (a.recoveryAction !== undefined && (!['observe', 'cancel_requested', 'blocked'].includes(String(a.recoveryAction)) || typeof a.recoveryReason !== 'string' || !a.recoveryReason.trim() || a.recoveryReason.length > 1000) || a.recoveryReason !== undefined && a.recoveryAction === undefined)
            throw Error('Invalid native recovery action');
        return { receipt, health: a.health, state: a.state, ...(a.interruptionId ? { interruptionId: a.interruptionId } : {}), ...(a.handledBy ? { handledBy: a.handledBy } : {}), ...(a.inspectedBy ? { inspectedBy: a.inspectedBy } : {}), ...(a.resolved === undefined ? {} : { resolved: a.resolved }),
            ...(a.observedAt === undefined ? {} : { observedAt: a.observedAt }), ...(a.handledAt === undefined ? {} : { handledAt: a.handledAt }), ...(a.recoveryOf ? { recoveryOf: a.recoveryOf, recoveryStep: a.recoveryStep } : {}), ...(a.recoveryAction ? { recoveryAction: a.recoveryAction, recoveryReason: a.recoveryReason } : {}) };
    });
    if (new Set(alerts.map(a => a.receipt.alertId)).size !== alerts.length || new Set(alerts.map(a => a.receipt.messageId)).size !== alerts.length)
        throw Error('Duplicate native alert');
    for (const a of alerts)
        if (a.recoveryOf && !alerts.some(origin => origin.receipt.alertId === a.recoveryOf && !origin.recoveryOf && origin.receipt.taskId === a.receipt.taskId && origin.receipt.attemptId === a.receipt.attemptId && origin.receipt.rootId === a.receipt.rootId))
            throw Error('Foreign native recovery episode');
    const recoveries = alerts.filter(a => a.recoveryOf).map(a => a.recoveryOf + ':' + a.recoveryStep);
    if (new Set(recoveries).size !== recoveries.length)
        throw Error('Duplicate native recovery checkpoint');
    return { schemaVersion: 1, invocations, alerts, ...(r.historyHead ? { historyHead: r.historyHead } : {}) };
}
// 256 is a maintenance threshold, never a lifetime limit. Retire owners
// together with their followups, only after all process and delivery evidence
// is final. In-flight callbacks may still be finishing a submission.
function retirement(state, pressure) {
    const groups = new Set(state.invocations.filter(t => !t.joinedTo && t.settled && t.childSessionId).map(t => t.taskId));
    const owners = new Map(state.invocations.map(t => [t.taskId, t.joinedTo ?? t.taskId]));
    for (const t of state.invocations) {
        if (t.submission !== 'accepted' || t.commands?.some(c => !c.stopped) || t.cancellation === 'requested' || t.cancellation === 'unknown')
            groups.delete(t.joinedTo ?? t.taskId);
    }
    for (const a of state.alerts)
        if (!a.resolved || !['handled', 'dropped'].includes(a.state))
            groups.delete(owners.get(a.receipt.taskId));
    // Leave space even when most slots are occupied by protected work.
    const count = pressure ? groups.size : Math.max(0, groups.size - 128, state.invocations.length - 256);
    const retire = new Set([...groups].slice(0, count));
    const retired = (id) => retire.has(owners.get(id));
    return { retired, rows: state.invocations.filter(t => retired(t.taskId)), alerts: state.alerts.filter(a => retired(a.receipt.taskId)) };
}
/** The only writer of durable native ownership/outbox state. All commits are serialized. */
export class NativeLedger {
    directory;
    integrationId;
    state = { schemaVersion: 1, invocations: [], alerts: [] };
    tail = Promise.resolve();
    codec;
    receipts;
    history;
    constructor(directory, integrationId, key) {
        this.directory = directory;
        this.integrationId = integrationId;
        this.history = new NativeHistory(directory);
        this.codec = nativeSignatureCodec(integrationId, key, 'ledger', parse);
        this.receipts = nativeSignatureCodec(integrationId, key, 'receipt', parseNativeReceipt);
    }
    static async load(privateDirectory, integrationId, key) {
        const directory = join(privateDirectory, 'native-supervision');
        await mkdir(directory, { recursive: true });
        if (await realpath(directory) !== directory)
            throw Error('Redirected native ledger');
        const ledger = new NativeLedger(directory, integrationId, key), path = join(directory, 'ledger.json');
        try {
            if (await realpath(path) !== path)
                throw Error('Redirected native ledger');
            const file = await open(path, 'r');
            try {
                if ((await file.stat()).size > maxBytes)
                    throw Error('Native ledger capacity exceeded');
                ledger.state = ledger.codec.decode(JSON.parse(await file.readFile('utf8')));
            }
            finally {
                await file.close();
            }
        }
        catch (e) {
            if (e.code !== 'ENOENT')
                throw e;
        }
        if (ledger.state.alerts.some(a => a.receipt.integrationId !== integrationId))
            throw Error('Native ledger scope mismatch');
        await ledger.history.load(ledger.state.historyHead);
        return ledger;
    }
    reportOwners(parent, child) {
        const current = this.state.invocations.filter(t => !t.joinedTo && t.parentSessionId === parent && t.childSessionId === child);
        return structuredClone([...this.history.reports(parent, child), ...current]);
    }
    alertRoot(parent, message) {
        return this.state.alerts.find(a => a.receipt.parentSessionId === parent && a.receipt.messageId === message)?.receipt.rootId
            ?? this.history.alertRoot(parent, message);
    }
    snapshot() { return structuredClone(this.state); }
    archived(parentSessionId, assistantId, callId) {
        return this.history.has({ parentSessionId, assistantId, callId });
    }
    async update(change) {
        const work = this.tail.then(async () => {
            const next = this.snapshot(), result = change(next), validated = parse(next);
            if (validated.historyHead !== this.state.historyHead)
                throw Error('Invalid native history change');
            if (validated.invocations.some(t => this.history.has(t)))
                throw Error('Native invocation already attempted; never redispatch');
            if (await realpath(this.directory) !== this.directory)
                throw Error('Redirected native ledger');
            const pressure = validated.alerts.length > 1024 || Buffer.byteLength(JSON.stringify(validated)) > maxBytes * .75;
            let archive;
            if (pressure || validated.invocations.length > 256) {
                const batch = retirement(validated, pressure);
                if (batch.rows.length) {
                    archive = await this.history.stage(validated.historyHead, batch.rows, batch.alerts);
                    validated.historyHead = archive.head;
                    validated.invocations = validated.invocations.filter(t => !batch.retired(t.taskId));
                    validated.alerts = validated.alerts.filter(a => !batch.retired(a.receipt.taskId));
                }
            }
            const encoded = JSON.stringify(this.codec.encode(validated));
            if (Buffer.byteLength(encoded) > maxBytes)
                throw Error('Native ledger capacity exceeded');
            const path = join(this.directory, 'ledger.json'), tmp = join(this.directory, 'ledger-' + randomUUID() + '.next');
            const file = await open(tmp, 'wx', 0o600);
            try {
                try {
                    await file.writeFile(encoded);
                    await file.sync();
                }
                finally {
                    await file.close();
                }
                await rename(tmp, path);
                archive?.commit();
                this.state = validated;
                return result;
            }
            finally {
                await unlink(tmp).catch(e => { if (e.code !== 'ENOENT')
                    throw e; });
            }
        });
        this.tail = work.catch(() => undefined);
        return work;
    }
    async receipt(receipt) {
        const parsed = parseNativeReceipt(receipt);
        if (parsed.integrationId !== this.integrationId)
            throw Error('Native receipt scope mismatch');
        const path = join(this.directory, parsed.messageId + '.json'), encoded = JSON.stringify(this.receipts.encode(parsed));
        try {
            const f = await open(path, 'wx', 0o600);
            try {
                await f.writeFile(encoded);
                await f.sync();
            }
            finally {
                await f.close();
            }
        }
        catch (e) {
            if (e.code !== 'EEXIST')
                throw e;
            if (await realpath(path) !== path || (await stat(path)).size > 4096 || JSON.stringify(this.receipts.decode(JSON.parse(await readFile(path, 'utf8')))) !== JSON.stringify(parsed))
                throw Error('Native receipt conflict');
        }
    }
}
