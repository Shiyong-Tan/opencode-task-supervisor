import { randomUUID } from 'node:crypto';
export class Registry {
    clock;
    staleMs;
    tasks = new Map();
    children = new Set();
    constructor(clock, staleMs = 300_000) {
        this.clock = clock;
        this.staleMs = staleMs;
    }
    register(parentSessionId, taskId = randomUUID()) {
        if (!parentSessionId || this.tasks.has(taskId))
            throw new Error('Invalid parent or duplicate canonical task');
        const task = { taskId, attemptId: randomUUID(), parentSessionId, phase: 'registered',
            health: 'running', delivery: 'notification', createdAt: this.clock.now(), lastProgressAt: this.clock.now(),
            dispatch: 'not_sent', cancellation: 'none', process: 'unknown', seen: new Set() };
        this.tasks.set(taskId, task);
        return task;
    }
    get(taskId, owner) {
        const task = this.tasks.get(taskId);
        if (!task || task.parentSessionId !== owner)
            throw new Error('Task not owned by this parent');
        return task;
    }
    all() { return [...this.tasks.values()]; }
    retireNative(task) {
        // Keep the child reservation for legacy attach(). Native reuse is proven
        // separately from the signed dispatch history.
        if (task.native && task.phase === 'terminal' && this.tasks.get(task.taskId) === task)
            this.tasks.delete(task.taskId);
    }
    adoptNative(value) {
        const existing = this.tasks.get(value.taskId);
        if (existing) {
            if (!this.current(value) || existing.native?.rootId !== value.rootId || existing.native.callId !== value.callId || existing.native.assistantId !== value.assistantId)
                throw new Error('Native ownership conflict');
            return existing;
        }
        if (this.all().some(t => t.childSessionId === value.childSessionId && t.phase !== 'terminal'))
            throw new Error('Native child already owned');
        const task = this.register(value.parentSessionId, value.taskId);
        task.attemptId = value.attemptId;
        task.childSessionId = value.childSessionId;
        this.children.add(value.childSessionId);
        task.native = { rootId: value.rootId, assistantId: value.assistantId, callId: value.callId };
        task.agent = value.agent;
        task.title = value.title;
        task.dispatch = 'accepted';
        task.phase = 'active';
        if (value.settled) {
            task.phase = 'terminal';
            task.health = 'ended';
        }
        return task;
    }
    current(id) {
        const task = this.tasks.get(id.taskId);
        return task && task.attemptId === id.attemptId && task.parentSessionId === id.parentSessionId &&
            task.childSessionId === id.childSessionId ? task : undefined;
    }
    attach(task, child) {
        if (task.phase !== 'dispatching' || task.childSessionId || this.children.has(child) || child === task.parentSessionId)
            throw new Error('Child ownership conflict');
        task.childSessionId = child;
        this.children.add(child);
    }
    apply(id, snapshot) {
        const task = this.current(id);
        if (!task || task.phase === 'terminal' || snapshot.sessionId !== task.childSessionId)
            return;
        task.lastCheckedAt = this.clock.now();
        task.questionIds = snapshot.questionIds ? [...snapshot.questionIds] : [];
        task.permissions = snapshot.permissions ? structuredClone(snapshot.permissions) : undefined;
        task.permissionObservation = 'current';
        const evidence = [...snapshot.activity, ...(snapshot.processActivity ? [`process:${snapshot.processActivity}`] : [])];
        if (evidence.some(key => !task.seen.has(key))) {
            task.lastProgressAt = this.clock.now();
            task.stallReports = 0;
        }
        evidence.forEach(key => task.seen.add(key));
        task.process = snapshot.process;
        task.reason = undefined;
        if (task.native) {
            const interruption = !snapshot.terminal && snapshot.status === 'idle' && !snapshot.pendingTools &&
                !snapshot.permissionIds.length && !snapshot.questionIds?.length && snapshot.process !== 'active' &&
                !snapshot.processReviewNeeded ? snapshot.interruption : undefined;
            task.interruptedShell = !!interruption && interruption.cause !== 'assistant_error';
            task.interruptionId = task.cancellation === 'none' ? interruption?.messageId : undefined;
            if (interruption && task.cancellation === 'none') {
                // Keep the existing UI health vocabulary. This evidence needs no inactivity timeout.
                task.health = 'suspected_stall';
                task.reason = interruption.cause === 'shell_denied' ? 'User declined the shell call. Do not repeat the denied operation.' :
                    interruption.cause === 'shell_aborted' ? 'The native shell call was aborted.' : 'The child assistant ended with an error.';
                task.reason += ' Child is idle without a terminal report. Inspect partial results and continue authorized work.';
                return;
            }
        }
        if (task.interruptedShell && task.cancellation === 'acknowledged') {
            this.closeInterrupted(task);
            return;
        }
        // Completion requires final assistant evidence and idle, with no unresolved tools/permissions.
        if (snapshot.terminal && snapshot.status === 'idle' && !snapshot.pendingTools && !snapshot.permissionIds.length && !snapshot.questionIds?.length && task.cancellation === 'none') {
            task.phase = 'terminal';
            task.health = 'ended';
            task.outcome = snapshot.terminal;
            task.result = snapshot.result ? { ...snapshot.result } : undefined;
            return;
        }
        if (task.cancellation !== 'none') {
            if (task.cancellation === 'acknowledged' && snapshot.terminal && snapshot.status === 'idle' &&
                !snapshot.pendingTools && !snapshot.permissionIds.length && !snapshot.questionIds?.length && snapshot.executionStopConfirmed === true) {
                task.phase = 'terminal';
                task.health = 'ended';
                task.stoppedAfterCancel = true;
                task.outcome = snapshot.terminal;
                task.result = snapshot.result ? { ...snapshot.result } : undefined;
                task.reason = 'Cancellation settled with terminal session and verified execution-stop evidence';
                return;
            }
            task.health = 'cancel_unknown';
            task.reason = 'Cancellation does not establish process-tree termination';
            return;
        }
        if (snapshot.permissionIds.length) {
            task.health = 'waiting_permission';
            task.reason = snapshot.permissionIds.includes('managed-command-permission') ? 'Registered command is awaiting permission; inspect permission requests' :
                'OpenCode reports unresolved permission requests; inspect permissions for request ID, owning session, tool and scope';
            return;
        }
        if (snapshot.questionIds?.length) {
            task.health = 'waiting_question';
            task.reason = 'Child is waiting for user answers in the GUI question card';
            return;
        }
        if (snapshot.processReviewNeeded) {
            task.health = 'suspected_stall';
            task.reason = 'Managed process requires review: inspect its estimate deadline, activity and expected progress before extending or recovering';
            return;
        }
        if (snapshot.process === 'active') {
            task.health = 'running';
            return;
        }
        if (this.clock.now() - task.lastProgressAt >= this.staleMs) {
            task.health = 'suspected_stall';
            task.reason = snapshot.pendingTools && snapshot.status === 'idle' ? 'Idle with unresolved tool records' :
                'No new observable activity; process liveness unknown or inactive; inspect before recovery';
        }
        else
            task.health = 'running';
    }
    // Release the native session for a parent-directed continuation. No success
    // report or process-stop certificate can be inferred from an aborted tool.
    closeInterrupted(task) {
        if (!task.native || !task.interruptedShell || task.phase === 'terminal')
            return;
        task.phase = 'terminal';
        task.health = 'ended';
        task.outcome = 'failed';
        task.reason = 'Native shell interrupted. Respect any denial and inspect partial results before continuing.';
    }
    queryFailed(id, reason) {
        const task = this.current(id);
        if (!task || task.phase === 'terminal')
            return;
        task.lastCheckedAt = this.clock.now();
        if (task.native) {
            task.interruptedShell = false;
            task.interruptionId = undefined;
        }
        task.permissionObservation = 'unavailable';
        task.health = task.cancellation === 'none' ? 'unreachable' : 'cancel_unknown';
        task.reason = reason;
    }
}
export function report(task) {
    const { seen: _, result: __, monitorAlert: ___, ...view } = task;
    return { ...view, safeToRetry: task.stoppedAfterCancel === true,
        recovery: task.stoppedAfterCancel ? 'Verified old execution stopped; register a new task if still needed.' :
            task.native ? 'Parent may delegate independent authorized work. Check existing processes and outputs before repeating any operation. Respect denied permissions.' :
                'Parent must inspect results and verify old execution stopped; no automatic redispatch.' };
}
