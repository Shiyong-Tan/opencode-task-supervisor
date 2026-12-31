import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { NativeLedger } from "./native-ledger.js";
import { NativeTaskApi } from "./native-task-api.js";
import { nativeReportOwner } from "./native-report-owner.js";
import { nativeAlertPrompt } from "./native-alert-prompt.js";
import { inspectNativeRecovery, recoveryCheckpoint } from "./native-recovery.js";
const object = (v) => { if (!v || typeof v !== 'object' || Array.isArray(v))
    throw Error('Invalid native supervision input'); return v; };
const same = (t, c) => t.parentSessionId === c.sessionID && t.assistantId === c.messageID && t.callId === c.id;
const sameEpisode = (task, a) => task.health === a.health && task.interruptionId === a.interruptionId;
const alertHealth = (t) => ['suspected_stall', 'unreachable', 'cancel_unknown'].includes(t.health);
/** Native invocation/outbox owner. The wrapped tool still owns all dispatch and permissions. */
export class NativeSupervision {
    ledger;
    api;
    supervisor;
    recoveryNow;
    nextRead = 0;
    enabled = false;
    dirty = new Set();
    port;
    disposed = false;
    ports = new Set();
    calls = new Map();
    lastRead = new Map();
    capability;
    wrapped = new WeakSet();
    constructor(ledger, api, supervisor, recoveryNow = Date.now) {
        this.ledger = ledger;
        this.api = api;
        this.supervisor = supervisor;
        this.recoveryNow = recoveryNow;
        for (const t of ledger.snapshot().invocations)
            if (t.childSessionId && !t.joinedTo) {
                const task = supervisor.registry.adoptNative({ ...t, childSessionId: t.childSessionId });
                if (t.outcome)
                    task.outcome = t.outcome;
                if (task.phase !== 'terminal') {
                    task.health = 'unreachable';
                    task.reason = 'Restored native task awaits fresh lifecycle and process observations';
                }
                if (t.progressWall !== undefined)
                    task.lastProgressAt = supervisor.clock.now() - Math.max(0, Date.now() - t.progressWall);
                if (t.cancellation) {
                    task.cancellation = t.cancellation;
                    if (t.cancellation !== 'none' && task.phase !== 'terminal')
                        task.health = 'cancel_unknown';
                }
            }
        supervisor.nativeObservation = (task, snapshot, signal) => this.guard(task, snapshot, signal);
    }
    async enable(port) {
        // Global job inventory does not initialize a location or recurse into plugins.
        // Do not substitute a location-scoped session/config probe during setup.
        await this.api.probe();
        if (this.disposed)
            throw Error('Native supervisor disposed');
        this.ports.add(port);
        this.port = port;
        this.enabled = true;
        return () => { this.ports.delete(port); this.port = [...this.ports].at(-1); this.enabled = !!this.port; };
    }
    get available() { return this.enabled && !this.disposed; }
    disable() { this.enabled = false; this.port = undefined; }
    async prepare(input, ctx) {
        if (!this.available)
            throw Error('Native supervision capabilities unavailable');
        ctx.signal.throwIfAborted();
        // Never call back into server HTTP during plugin setup: location startup may
        // be waiting for setup itself. Probe reads at first use, before native dispatch.
        this.capability ??= this.api.probe();
        try {
            await this.capability;
        }
        catch (error) {
            this.capability = undefined;
            throw error;
        }
        if (this.ledger.archived(ctx.sessionID, ctx.messageID, ctx.id))
            throw Error('Native invocation already attempted; never redispatch');
        const prior = this.ledger.snapshot().invocations.find(t => same(t, ctx));
        if (prior)
            return prior;
        const data = object(input);
        if (typeof data.agent !== 'string' || typeof data.description !== 'string')
            throw Error('Native subagent role and title required');
        const parent = await this.api.session(ctx.sessionID, ctx.signal);
        if (parent.id !== ctx.sessionID)
            throw Error('Native parent mismatch');
        const rootId = await this.rootBefore(ctx.sessionID, ctx.messageID, ctx.signal);
        const value = { taskId: randomUUID(), attemptId: randomUUID(), parentSessionId: ctx.sessionID, rootId, assistantId: ctx.messageID, callId: ctx.id,
            agent: data.agent, title: data.description.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 500) || 'Native subagent', submission: 'prepared', jobSeen: false, settled: false };
        const prepared = await this.ledger.update(s => { const prior = s.invocations.find(t => same(t, ctx)); if (prior)
            return prior; s.invocations.push(value); return value; });
        this.retireArchived();
        return prepared;
    }
    retireArchived() {
        for (const t of this.supervisor.registry.all()) {
            if (!t.native || t.phase !== 'terminal' || !this.ledger.archived(t.parentSessionId, t.native.assistantId, t.native.callId))
                continue;
            this.supervisor.registry.retireNative(t);
            this.dirty.delete(t.taskId);
            this.lastRead.delete(t.taskId);
        }
    }
    async rootBefore(parent, assistant, signal) {
        let cursor, found = false, goalId;
        const seen = new Set();
        for (let page = 0; page < 128; page++) {
            const records = await this.api.messagePage(parent, cursor, signal);
            for (const r of records.data) {
                if (typeof r.id !== 'string' || seen.has(r.id))
                    throw Error('Native transcript continuity unavailable');
                seen.add(r.id);
                if (r.id === assistant) {
                    if (r.type !== 'assistant')
                        throw Error('Native assistant mismatch');
                    found = true;
                }
                if (!found)
                    continue;
                if (r.type === 'user' && !goalId) {
                    // Append and hidden GUI status checks are separate native inputs.
                    // Only an independently registered user root in this session can
                    // own their alerts. Never route from user prose or a child prompt.
                    const task = r.metadata?.ocUiTask;
                    const root = task?.taskId;
                    if (task?.version === 1 && task.sessionId === parent && typeof root === 'string' && root !== r.id && /^msg_[A-Za-z0-9_-]{1,176}$/.test(root)) {
                        if (await this.api.hasGuiTask(parent, root))
                            return root;
                    }
                    return r.id;
                }
                if (r.type === 'synthetic') {
                    const root = this.ledger.alertRoot(parent, r.id);
                    if (root)
                        return root;
                    const meta = object(r.metadata ?? {});
                    if (meta.source === 'goal' && typeof meta.goalID === 'string') {
                        if (!goalId)
                            goalId = meta.goalID;
                        if (meta.goalID === goalId && typeof r.description === 'string')
                            return r.id;
                        continue;
                    }
                    if (goalId)
                        continue;
                    if (meta.source === 'subagent' && typeof meta.childID === 'string') {
                        const owners = this.ledger.reportOwners(parent, meta.childID);
                        const roots = new Set(owners.map(t => t.rootId));
                        if (roots.size === 1)
                            return owners[0].rootId;
                        if (!owners.length)
                            throw Error('Native report dispatch ownership missing');
                        return nativeReportOwner(this.api, parent, r.id, meta.childID, owners, signal);
                    }
                    if (meta.source === 'supervisor')
                        throw Error('Native exception root cannot be verified');
                    return r.id; // An independent synthetic input owns itself, never the latest user.
                }
            }
            if (!records.next || records.next === cursor)
                break;
            cursor = records.next;
        }
        throw Error('Native invocation root unavailable');
    }
    async bind(invocation, childId, signal) {
        const current = this.ledger.snapshot().invocations.find(t => t.taskId === invocation.taskId);
        if (!current)
            throw Error('Native invocation lost');
        if (current.childSessionId) {
            if (current.childSessionId !== childId)
                throw Error('Native child changed');
            return;
        }
        const child = await this.api.session(childId, signal);
        if (child.parentID !== current.parentSessionId || child.id === current.parentSessionId)
            throw Error('Native child ancestry mismatch');
        const jobs = await this.api.jobs(current.parentSessionId, signal), running = jobs.some(j => j.kind === 'subagent' && j.childSessionID === childId && j.status === 'running');
        const old = this.ledger.snapshot().invocations.filter(t => !t.joinedTo && t.childSessionId === childId).at(-1);
        if (old && !old.settled && running && old.cancellation && old.cancellation !== 'none')
            throw Error('Cancelled native attempt cannot accept followup work before verified settlement');
        if (old && !old.settled && !running) {
            await this.supervisor.observe(old.taskId, old.parentSessionId);
            const previous = this.supervisor.registry.get(old.taskId, old.parentSessionId);
            if (previous.interruptedShell && previous.cancellation === 'none')
                this.supervisor.registry.closeInterrupted(previous);
            if (previous.phase !== 'terminal')
                throw Error('Previous native child lifecycle is uncertain; use a fresh child for independent work');
            await this.settle([previous]);
        }
        if (!old && running)
            throw Error('Running native child lacks original ownership');
        const baseline = (await this.api.messagePage(childId, undefined, signal)).data[0]?.id;
        const updated = await this.ledger.update(s => {
            const t = s.invocations.find(t => t.taskId === current.taskId);
            // The job and baseline reads above can overlap another progress callback.
            // Recheck inside the serialized ledger write, before publishing any owner.
            if (t.childSessionId) {
                if (t.childSessionId !== childId)
                    throw Error('Native child changed');
                return structuredClone(t);
            }
            const live = s.invocations.filter(row => row.childSessionId === childId && !row.joinedTo && !row.settled);
            if (running) {
                const owner = live[0];
                if (live.length !== 1 || !owner || owner.taskId !== old?.taskId || owner.parentSessionId !== t.parentSessionId ||
                    owner.cancellation && owner.cancellation !== 'none')
                    throw Error('Running native child ownership changed');
                t.joinedTo = owner.taskId;
            }
            else if (live.length)
                throw Error('Native child already owned');
            t.childSessionId = childId;
            if (typeof baseline === 'string')
                t.baselineId = baseline;
            return structuredClone(t);
        });
        if (!updated.joinedTo)
            this.supervisor.registry.adoptNative({ ...updated, childSessionId: childId });
        this.dirty.add(updated.joinedTo ?? updated.taskId);
    }
    async finish(taskId, accepted) { await this.ledger.update(s => { const t = s.invocations.find(t => t.taskId === taskId); if (t)
        t.submission = accepted ? 'accepted' : 'unknown'; }); this.dirty.add(taskId); }
    wrap(original, processInstructions = '') {
        if (this.wrapped.has(original))
            return original;
        const wrapped = (input, ctx) => {
            const key = [ctx.sessionID, ctx.messageID, ctx.id].join(':');
            const prior = this.calls.get(key);
            if (prior)
                return prior;
            const run = (async () => {
                const invocation = await this.prepare(input, ctx);
                if (invocation.submission !== 'prepared')
                    throw Error('Native invocation already attempted; inspect its original task, never redispatch');
                await this.ledger.update(s => { const current = s.invocations.find(t => t.taskId === invocation.taskId); if (current.submission !== 'prepared')
                    throw Error('Native invocation already attempted'); current.submission = 'submitting'; });
                const forwarded = processInstructions && typeof object(input).prompt === 'string'
                    ? { ...object(input), prompt: String(object(input).prompt) + processInstructions } : input;
                try {
                    const result = await original(forwarded, { ...ctx, progress: async (metadata) => {
                            if (typeof metadata.sessionID === 'string')
                                await this.bind(invocation, metadata.sessionID, ctx.signal);
                            await ctx.progress(metadata);
                        } });
                    if (typeof result.metadata?.sessionID === 'string')
                        await this.bind(invocation, result.metadata.sessionID, ctx.signal);
                    await this.finish(invocation.taskId, true);
                    return result;
                }
                catch (error) {
                    await this.finish(invocation.taskId, false);
                    throw error;
                }
            })().finally(() => this.calls.delete(key));
            this.calls.set(key, run);
            return run;
        };
        this.wrapped.add(wrapped);
        return wrapped;
    }
    async ensureChild(child, signal) {
        // Normally committed synchronously by wrapped progress before prompt admission.
        // A bounded wait covers location aliases/event scheduling; it never guesses.
        for (let i = 0; i < 20; i++) {
            signal.throwIfAborted();
            const rows = this.supervisor.registry.all().filter(t => t.childSessionId === child && t.phase !== 'terminal');
            if (rows.length === 1)
                return;
            if (rows.length > 1)
                throw Error('Ambiguous native child ownership');
            await this.supervisor.clock.sleep(50, signal);
        }
        throw Error('Native child binding unavailable; no command was launched');
    }
    async claimCommand(child, callId, signal) {
        await this.ensureChild(child, signal);
        return this.ledger.update(s => {
            const rows = s.invocations.filter(t => !t.joinedTo && t.childSessionId === child && !t.settled);
            if (rows.length !== 1)
                throw Error('Native command ownership uncertain');
            const t = rows[0];
            if (t.cancellation && t.cancellation !== 'none')
                throw Error('Cancelled native attempt cannot launch another command');
            if (t.commands?.some(c => c.callId === callId))
                throw Error('Native command already attempted; inspect its original execution instead of relaunching');
            if (s.invocations.some(old => old.childSessionId === child && old.taskId !== t.taskId && old.commands?.some(c => !c.stopped)))
                throw Error('Previous native execution stop is unverified');
            (t.commands ??= []).push({ callId, stopped: false });
            return t.taskId;
        });
    }
    async executionEvidence(executions) {
        const claims = this.ledger.snapshot().invocations.flatMap(t => (t.commands ?? []).map(c => ({ t, c })));
        const updates = claims.flatMap(({ t, c }) => {
            const e = executions.find(e => e.taskId === t.taskId && e.attemptId === t.attemptId && e.toolCallId === c.callId);
            if (!e)
                return [];
            const stopped = e.phase === 'permission_denied' || e.phase === 'start_failed' && !e.cancelOutcomeUnknown && e.startedAt === undefined && !e.sample || e.phase === 'stopped' && e.sample?.ownedProcessesStopped === true && !e.sample.coverageUnknown && !e.cancelOutcomeUnknown;
            return c.executionId === e.executionId && c.stopped === stopped ? [] : [{ taskId: t.taskId, callId: c.callId, executionId: e.executionId, stopped }];
        });
        if (updates.length)
            await this.ledger.update(s => { for (const u of updates) {
                const c = s.invocations.find(t => t.taskId === u.taskId).commands.find(c => c.callId === u.callId);
                c.executionId = u.executionId;
                c.stopped = u.stopped;
            } });
    }
    async guard(task, snapshot, signal) {
        const invocation = this.ledger.snapshot().invocations.find(t => t.taskId === task.taskId && !t.joinedTo);
        if (!invocation || invocation.childSessionId !== task.childSessionId)
            throw Error('Native invocation unavailable');
        const progressHash = createHash('sha256').update(JSON.stringify([snapshot.activity, snapshot.processActivity])).digest('hex');
        if (progressHash === invocation.progressHash) {
            snapshot.activity = [];
            snapshot.processActivity = undefined;
        }
        else
            await this.ledger.update(s => { const t = s.invocations.find(t => t.taskId === task.taskId); t.progressHash = progressHash; t.progressWall = Date.now(); });
        const jobs = await this.api.jobs(task.childSessionId, signal);
        const parentJobs = await this.api.jobs(task.parentSessionId, signal);
        const own = parentJobs.filter(j => j.kind === 'subagent' && j.childSessionID === task.childSessionId);
        if (own.length && !invocation.jobSeen)
            await this.ledger.update(s => { s.invocations.find(t => t.taskId === task.taskId).jobSeen = true; });
        const latest = snapshot.messageIds?.at(-1);
        const afterBaseline = !!latest && latest !== invocation.baselineId;
        const uncertainProcess = invocation.commands?.some(c => !c.stopped) && this.supervisor.processEvidence?.(task)?.pending !== true;
        if (uncertainProcess) {
            snapshot.process = 'unknown';
            snapshot.processReviewNeeded = true;
        }
        // A persistent service can outlive a normal reply. It never proves a stopped
        // process tree and must not authorize cancellation recovery or a retry.
        const running = jobs.filter(j => j.status === 'running');
        if (running.length)
            snapshot.executionStopConfirmed = false;
        const blocking = running.some(j => j.kind !== 'shell' || j.persistent !== true);
        if (invocation.submission !== 'accepted' || !afterBaseline || uncertainProcess || blocking || own.some(j => j.status === 'running')) {
            snapshot.terminal = undefined;
            snapshot.result = undefined;
            snapshot.executionStopConfirmed = false;
            delete snapshot.interruption;
        }
        else if (running.length || latest !== snapshot.interruption?.messageId || invocation.commands?.some(c => !c.stopped)) {
            delete snapshot.interruption;
        }
    }
    async event(value) {
        const e = object(value), data = object(e.data ?? {});
        const id = data.sessionID;
        if (typeof id === 'string')
            for (const t of this.ledger.snapshot().invocations)
                if (!t.joinedTo && !t.settled && t.childSessionId === id)
                    this.dirty.add(t.taskId);
        if (e.type === 'session.inbox.delivered' && typeof data.inboxID === 'string' && this.ledger.snapshot().alerts.some(a => a.receipt.parentSessionId === id && a.receipt.messageId === data.inboxID))
            await this.ledger.update(s => {
                const a = s.alerts.find(a => a.receipt.parentSessionId === id && a.receipt.messageId === data.inboxID);
                if (a && ['submitting', 'submitted', 'unknown'].includes(a.state)) {
                    a.state = 'observed';
                    a.observedAt ??= this.recoveryNow();
                }
            });
    }
    async tick() {
        if (!this.available)
            return;
        const now = Date.now(), all = now >= this.nextRead;
        if (all)
            this.nextRead = now + 10000;
        const tasks = this.supervisor.registry.all().filter(t => t.native && t.phase !== 'terminal' && (all || this.dirty.has(t.taskId)) && now - (this.lastRead.get(t.taskId) ?? 0) >= 3000);
        for (let i = 0; i < tasks.length; i += 4)
            await Promise.all(tasks.slice(i, i + 4).map(async (t) => { this.dirty.delete(t.taskId); this.lastRead.set(t.taskId, now); await this.supervisor.observe(t.taskId, t.parentSessionId); }));
        const state = this.ledger.snapshot();
        const unsettled = new Set(state.invocations.filter(t => !t.settled).map(t => t.taskId));
        const pending = new Set(state.alerts.filter(a => !a.resolved).map(a => a.receipt.taskId));
        const native = this.supervisor.registry.all().filter(t => t.native && (unsettled.has(t.taskId) || pending.has(t.taskId)));
        const settled = native.filter(t => t.phase === 'terminal' && unsettled.has(t.taskId));
        if (settled.length)
            await this.settle(settled);
        for (const task of native)
            await this.alert(task);
        this.retireArchived();
    }
    settle(tasks) {
        return this.ledger.update(s => {
            for (const task of tasks) {
                const t = s.invocations.find(row => row.taskId === task.taskId);
                if (!t) {
                    if (task.native && this.ledger.archived(task.parentSessionId, task.native.assistantId, task.native.callId))
                        continue;
                    throw Error('Native invocation unavailable');
                }
                t.settled = true;
                if (task.outcome)
                    t.outcome = task.outcome;
                if (task.result?.messageId)
                    t.resultId = task.result.messageId;
            }
        });
    }
    async alert(task) {
        const prior = this.ledger.snapshot().alerts.filter(a => a.receipt.taskId === task.taskId);
        const needed = task.phase !== 'terminal' && alertHealth(task) && (task.cancellation === 'none' || prior.some(a => !a.resolved));
        for (const a of prior.filter(a => !a.resolved && (!needed || !sameEpisode(task, a)))) {
            if (!['handled', 'dropped'].includes(a.state)) {
                if (a.state === 'prepared')
                    await this.drop(a);
                else if (this.port)
                    try {
                        await this.port.inbox.cancel({ sessionID: a.receipt.parentSessionId, inboxID: a.receipt.messageId });
                        await this.drop(a);
                    }
                    catch { /* Delivery may already have occurred. Status reads must revalidate. */ }
            }
            await this.ledger.update(s => { s.alerts.find(row => row.receipt.alertId === a.receipt.alertId).resolved = true; });
        }
        if (!needed)
            return;
        const pending = prior.filter(a => !a.resolved && sameEpisode(task, a) && a.state !== 'dropped').at(-1);
        if (pending) {
            if (pending.state === 'prepared')
                await this.submit(pending, task);
            else if (['submitting', 'unknown', 'submitted'].includes(pending.state)) {
                const delivery = await this.api.alertDelivery(pending.receipt.parentSessionId, pending.receipt.messageId);
                if (delivery) {
                    const r = delivery.record, meta = object(delivery.queued ? object(r.payload).metadata : r.metadata);
                    if (r.id !== pending.receipt.messageId || r.type !== 'synthetic' || meta.source !== 'supervisor' || meta.alertId !== pending.receipt.alertId || meta.taskId !== task.taskId || meta.attemptId !== task.attemptId || meta.rootId !== pending.receipt.rootId || meta.childSessionId !== pending.receipt.childSessionId)
                        throw Error('Native alert delivery identity mismatch');
                    await this.ledger.update(s => { const a = s.alerts.find(a => a.receipt.alertId === pending.receipt.alertId); if (['submitting', 'submitted', 'unknown'].includes(a.state)) {
                        a.state = delivery.queued ? 'submitted' : 'observed';
                        if (!delivery.queued)
                            a.observedAt ??= this.recoveryNow();
                    } });
                }
            }
            const current = this.ledger.snapshot().alerts.find(a => a.receipt.alertId === pending.receipt.alertId);
            // Old persisted acknowledgements get a full grace period after upgrade.
            if (['observed', 'handled'].includes(current.state) && current.observedAt === undefined && current.handledAt === undefined) {
                await this.ledger.update(s => { s.alerts.find(a => a.receipt.alertId === current.receipt.alertId).observedAt = this.recoveryNow(); });
                return;
            }
            if (recoveryCheckpoint(current, this.recoveryNow()).due)
                await this.recover(task, current);
            return;
        }
        // One alert per health episode. Handling does not cause a notification loop.
        if (prior.some(a => !a.resolved && sameEpisode(task, a)))
            return;
        const t = this.ledger.snapshot().invocations.find(t => t.taskId === task.taskId);
        if (!t?.childSessionId)
            return;
        const receipt = { schemaVersion: 1, integrationId: this.ledger.integrationId, parentSessionId: t.parentSessionId, rootId: t.rootId, assistantId: t.assistantId, callId: t.callId,
            childSessionId: t.childSessionId, taskId: t.taskId, attemptId: t.attemptId, alertId: randomUUID(), messageId: 'msg_' + randomBytes(16).toString('hex') };
        const a = { receipt, health: task.health, interruptionId: task.interruptionId, state: 'prepared' };
        const created = await this.ledger.update(s => { if (s.alerts.some(old => old.receipt.taskId === task.taskId && !old.resolved && sameEpisode(task, old)))
            return false; s.alerts.push(a); return true; });
        if (created)
            await this.submit(a, task);
    }
    async recover(task, previous) {
        const initial = previous.recoveryOf ?? previous.receipt.alertId, step = (previous.recoveryStep ?? 0) + 1;
        const receipt = { ...previous.receipt, alertId: randomUUID(), messageId: 'msg_' + randomBytes(16).toString('hex') };
        const next = { receipt, health: previous.health, interruptionId: previous.interruptionId, state: 'prepared', recoveryOf: initial, recoveryStep: step };
        const created = await this.ledger.update(s => {
            const prior = s.alerts.find(a => a.receipt.alertId === previous.receipt.alertId);
            if (!prior || !recoveryCheckpoint(prior, this.recoveryNow()).due || s.alerts.some(a => a.recoveryOf === initial && (a.recoveryStep ?? 0) >= step))
                return false;
            s.alerts.push(next);
            return true;
        });
        if (created)
            await this.submit(next, task);
    }
    canInspect(task, alert) { return task.phase !== 'terminal' && sameEpisode(task, alert) && (task.cancellation === 'none' || task.health === 'cancel_unknown'); }
    async submit(alert, task) {
        if (!this.port || !this.canInspect(task, alert))
            return this.drop(alert);
        let guiTask = false;
        try {
            guiTask = await this.api.hasGuiTask(alert.receipt.parentSessionId, alert.receipt.rootId);
        }
        catch { /* Signed ownership still permits notification; unavailable GUI context grants no new routing authority. */ }
        // The read above can race recovery/cancellation. Revalidate before queueing.
        const current = this.supervisor.registry.current(alert.receipt);
        if (!this.port || !current || !this.canInspect(current, alert))
            return this.drop(alert);
        task = current;
        await this.ledger.receipt(alert.receipt);
        const admitted = await this.ledger.update(s => { const a = s.alerts.find(a => a.receipt.alertId === alert.receipt.alertId); if (a.state !== 'prepared' || a.resolved)
            return false; a.state = 'submitting'; return true; });
        if (!admitted)
            return;
        const r = alert.receipt;
        const ready = this.supervisor.registry.current(r);
        if (!this.port || !ready || !this.canInspect(ready, alert))
            return this.drop(alert);
        task = ready;
        try {
            const response = object(await this.port.synthetic({ sessionID: r.parentSessionId, id: r.messageId, delivery: 'queue', resume: true, ...nativeAlertPrompt(r, task.title || 'Native subagent', alert.interruptionId ? 'child_interrupted' : alert.health, task.reason, guiTask, alert.recoveryStep) }));
            if (response.id !== r.messageId || response.sessionID !== r.parentSessionId || response.type !== 'synthetic' || response.delivery !== 'queue')
                throw Error('Native synthetic acknowledgement mismatch');
            await this.ledger.update(s => { const a = s.alerts.find(a => a.receipt.alertId === r.alertId); if (a.state === 'submitting')
                a.state = 'submitted'; });
        }
        catch {
            await this.ledger.update(s => { const a = s.alerts.find(a => a.receipt.alertId === r.alertId); if (a.state === 'submitting')
                a.state = 'unknown'; });
        }
    }
    drop(alert) { return this.ledger.update(s => { s.alerts.find(a => a.receipt.alertId === alert.receipt.alertId).state = 'dropped'; }); }
    async status(parent, taskId, assistant) {
        const rows = this.ledger.snapshot().invocations.filter(t => (t.parentSessionId === parent || t.childSessionId === parent) && !t.joinedTo && (!taskId || t.taskId === taskId));
        if (taskId && !rows.length)
            throw Error('Native task not owned by this parent');
        for (const t of rows)
            if (t.childSessionId && !t.settled && !this.ledger.archived(t.parentSessionId, t.assistantId, t.callId))
                await this.supervisor.observe(t.taskId, t.parentSessionId);
        if (assistant) {
            const input = await this.inputBefore(parent, assistant);
            const a = this.ledger.snapshot().alerts.find(a => a.receipt.parentSessionId === parent && a.receipt.messageId === input && rows.some(t => t.taskId === a.receipt.taskId));
            if (a)
                await this.ledger.update(s => { const row = s.alerts.find(row => row.receipt.alertId === a.receipt.alertId); if (row)
                    row.inspectedBy = assistant; });
        }
        const current = this.ledger.snapshot();
        const requested = new Set(rows.map(t => t.taskId));
        return Promise.all(current.invocations.filter(t => requested.has(t.taskId)).map(async (t) => {
            const result = t.childSessionId ? this.supervisor.result(t.taskId, t.parentSessionId) : undefined;
            const restored = !result?.result && t.resultId && t.outcome && t.childSessionId ? { messageId: t.resultId, outcome: t.outcome, text: await this.api.result(t.childSessionId, t.resultId) } : undefined;
            const alerts = current.alerts.filter(a => a.receipt.taskId === t.taskId), latest = alerts.at(-1);
            const diagnostics = taskId && t.childSessionId ? await inspectNativeRecovery(this.api, t.parentSessionId, t.childSessionId, this.recoveryNow()).catch(() => ({ available: false })) : undefined;
            return { ...t, ...result, ...(restored ? { result: restored } : {}), diagnostics,
                recovery: latest ? { ...recoveryCheckpoint(latest, this.recoveryNow()), restartAllowed: result?.safeToRetry === true,
                    next: result?.interruptedShell ? 'The shell was interrupted. Continue authorized work under the original task ID, respecting denied permissions. Check existing outputs and avoid duplicate execution.' :
                        result?.safeToRetry ? 'Use native subagent WITHOUT sessionID for a fresh child; preserve the original prompt task ID and carry forward only unfinished work.' : t.cancellation && t.cancellation !== 'none' ? 'Continue authorized non-overlapping work in a fresh child under the original task ID. Check partial output and process activity before repeating work. Respect denied permissions.' : 'Inspect diagnostics; do not keep queueing instructions into an unresponsive child. Independent authorized work can proceed in a fresh child. Check for overlap before retrying the same operation.' } : undefined,
                alerts: alerts.map(a => ({ alertId: a.receipt.alertId, state: a.state, health: a.health, resolved: a.resolved === true, recoveryStep: a.recoveryStep ?? 0, action: a.recoveryAction, reason: a.recoveryReason })) };
        }));
    }
    async cancel(parent, taskId, signal) {
        signal?.throwIfAborted();
        const task = this.supervisor.registry.get(taskId, parent);
        if (!task.native)
            throw Error('Not a native task');
        if (task.phase === 'terminal')
            return this.supervisor.result(taskId, parent);
        // Cancellation is durable before the native interrupt can cross the boundary.
        await this.ledger.update(s => { s.invocations.find(t => t.taskId === taskId).cancellation = 'requested'; });
        try {
            const result = await this.supervisor.cancel(taskId, parent, signal);
            await this.ledger.update(s => { s.invocations.find(t => t.taskId === taskId).cancellation = task.cancellation; });
            const queuedInputs = task.childSessionId ? await this.api.cancelTaskInputs(task.childSessionId, parent, task.native.rootId).catch(() => ({ available: false })) : undefined;
            await this.supervisor.observe(taskId, parent);
            return { ...result, ...this.supervisor.result(taskId, parent),
                ...(!task.stoppedAfterCancel ? { next: 'Inspect partial results. Continue independent work in a fresh child under the original task ID. Avoid duplicate execution and respect denied permissions.' } : {}),
                requestAccepted: task.cancellation === 'acknowledged', safeToRetry: task.stoppedAfterCancel === true, ownedProcessesStopped: task.stoppedAfterCancel ? true : null, queuedInputs };
        }
        catch (error) {
            if (task.cancellation === 'none') {
                task.cancellation = 'unknown';
                task.health = 'cancel_unknown';
            }
            await this.ledger.update(s => { s.invocations.find(t => t.taskId === taskId).cancellation = task.cancellation; });
            throw error;
        }
    }
    async acknowledge(parent, alertId, assistant, plan) {
        const a = this.ledger.snapshot().alerts.find(a => a.receipt.alertId === alertId && a.receipt.parentSessionId === parent);
        if (!a)
            throw Error('Alert not owned');
        // Exact transcript ancestry, not merely the same parent session, proves handling.
        const root = await this.inputBefore(parent, assistant);
        if (root !== a.receipt.messageId)
            throw Error('Alert acknowledgement belongs to another input');
        if (!a.inspectedBy || await this.inputBefore(parent, a.inspectedBy) !== root)
            throw Error('Read current native task evidence before acknowledging this alert');
        const task = this.supervisor.registry.get(a.receipt.taskId, parent);
        if (!this.canInspect(task, a)) {
            await this.drop(a);
            return { handled: false, stale: true };
        }
        if (plan) {
            if (!['observe', 'cancel_requested', 'blocked'].includes(plan.action) || typeof plan.reason !== 'string' || !plan.reason.trim() || plan.reason.length > 1000)
                throw Error('Concrete recovery action and reason required');
            if (plan.action === 'cancel_requested' && task.cancellation === 'none')
                throw Error('Call supervisor_cancel before claiming cancellation was requested');
            if (plan.action === 'observe' && (a.recoveryStep ?? 0) > 0)
                throw Error('Persistent stall requires cancellation or a concrete blocker, not another queued instruction');
        }
        return this.ledger.update(s => { const current = s.alerts.find(row => row.receipt.alertId === alertId); if (current.state === 'dropped' || current.resolved)
            return { handled: false, stale: true }; if (current.state !== 'handled') {
            current.state = 'handled';
            current.handledBy = assistant;
            current.handledAt = this.recoveryNow();
            if (plan) {
                current.recoveryAction = plan.action;
                current.recoveryReason = plan.reason.trim();
            }
        } return { handled: true, stale: false, resolved: false, recovery: recoveryCheckpoint(current, this.recoveryNow()) }; });
    }
    async inputBefore(parent, assistant) {
        let cursor, found = false;
        for (let i = 0; i < 128; i++) {
            const page = await this.api.messagePage(parent, cursor);
            for (const r of page.data) {
                if (r.id === assistant)
                    found = true;
                if (found && (r.type === 'user' || r.type === 'synthetic'))
                    return r.id;
            }
            if (!page.next || page.next === cursor)
                break;
            cursor = page.next;
        }
        throw Error('Native alert input unavailable');
    }
    dispose() { this.disposed = true; this.disable(); }
}
