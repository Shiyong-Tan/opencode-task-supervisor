import { NativeLedger, type NativeInvocation } from './native-ledger.ts';
import { NativeTaskApi } from './native-task-api.ts';
import type { Supervisor } from './supervisor.ts';
import type { Snapshot } from './types.ts';
import type { Execution } from './executions.ts';
export interface NativeCall {
    sessionID: string;
    messageID: string;
    id: string;
    agent: string;
    signal: AbortSignal;
    progress(value: Record<string, unknown>): Promise<void>;
}
export interface NativeResult {
    content: string;
    metadata?: Record<string, unknown>;
}
export interface NativeTool {
    name: string;
    description: string;
    input: unknown;
    options: {
        codemode: false;
        permission?: string;
    };
    execute(input: unknown, ctx: NativeCall): Promise<NativeResult>;
}
export interface NativeEditor {
    add(tool: NativeTool): void;
    get?(id: string): NativeTool | undefined;
    update?(id: string, fn: (tool: NativeTool) => void): void;
}
export interface NativeSessionPort {
    synthetic(input: {
        sessionID: string;
        id: string;
        text: string;
        description: string;
        metadata: Record<string, unknown>;
        delivery: 'queue';
        resume: true;
    }): Promise<unknown>;
    inbox: {
        cancel(input: {
            sessionID: string;
            inboxID: string;
        }): Promise<void>;
    };
}
/** Native invocation/outbox owner. The wrapped tool still owns all dispatch and permissions. */
export declare class NativeSupervision {
    readonly ledger: NativeLedger;
    readonly api: NativeTaskApi;
    readonly supervisor: Supervisor;
    private readonly recoveryNow;
    private nextRead;
    private enabled;
    private readonly dirty;
    private port?;
    private disposed;
    private readonly ports;
    private readonly calls;
    private readonly lastRead;
    private capability?;
    private readonly wrapped;
    constructor(ledger: NativeLedger, api: NativeTaskApi, supervisor: Supervisor, recoveryNow?: () => number);
    enable(port: NativeSessionPort): Promise<() => void>;
    get available(): boolean;
    disable(): void;
    prepare(input: unknown, ctx: NativeCall): Promise<NativeInvocation>;
    private retireArchived;
    private rootBefore;
    bind(invocation: NativeInvocation, childId: string, signal: AbortSignal): Promise<void>;
    finish(taskId: string, accepted: boolean): Promise<void>;
    wrap(original: NativeTool['execute'], processInstructions?: string): NativeTool['execute'];
    ensureChild(child: string, signal: AbortSignal): Promise<void>;
    claimCommand(child: string, callId: string, signal: AbortSignal): Promise<string>;
    executionEvidence(executions: Execution[]): Promise<void>;
    private guard;
    event(value: unknown): Promise<void>;
    tick(): Promise<void>;
    private settle;
    private alert;
    private recover;
    private canInspect;
    private submit;
    private drop;
    status(parent: string, taskId?: string, assistant?: string): Promise<{
        diagnostics: {
            available: boolean;
        } | undefined;
        recovery: {
            restartAllowed: boolean;
            next: string;
            step: number;
            limit: number;
            checkAt: number | null;
            due: boolean;
            state: string;
        } | undefined;
        alerts: {
            alertId: string;
            state: "unknown" | "submitting" | "submitted" | "prepared" | "observed" | "handled" | "dropped";
            health: string;
            resolved: boolean;
            recoveryStep: number;
            action: "observe" | "cancel_requested" | "blocked" | undefined;
            reason: string | undefined;
        }[];
        result?: {
            messageId: string;
            outcome: "completed" | "failed";
            text: string;
        } | null | undefined;
        safeToRetry?: boolean | undefined;
        native?: {
            rootId: string;
            assistantId: string;
            callId: string;
        };
        questionIds?: string[];
        permissions?: import("./types.ts").PermissionEvidence[];
        permissionObservation?: "current" | "unavailable";
        agent: string;
        title: string;
        delivery?: "inline" | "notification" | undefined;
        stallReports?: number;
        stoppedAfterCancel?: boolean;
        interruptedShell?: boolean;
        interruptionId?: string;
        phase?: import("./types.ts").Phase | undefined;
        health?: import("./types.ts").Health | undefined;
        createdAt?: number | undefined;
        lastProgressAt?: number | undefined;
        lastCheckedAt?: number;
        process?: "active" | "unknown" | "inactive" | undefined;
        outcome?: "completed" | "failed";
        reason?: string;
        dispatch?: "unknown" | "not_sent" | "pending" | "accepted" | undefined;
        cancellation?: "none" | "requested" | "acknowledged" | "unknown";
        taskId: string;
        attemptId: string;
        parentSessionId: string;
        childSessionId?: string;
        rootId: string;
        assistantId: string;
        callId: string;
        baselineId?: string;
        submission: "prepared" | "submitting" | "accepted" | "unknown";
        jobSeen: boolean;
        settled: boolean;
        joinedTo?: string;
        commands?: {
            callId: string;
            executionId?: string;
            stopped: boolean;
        }[];
        resultId?: string;
        progressHash?: string;
        progressWall?: number;
    }[]>;
    cancel(parent: string, taskId: string, signal?: AbortSignal): Promise<{
        result: {
            messageId: string;
            text: string;
            outcome: "completed" | "failed";
            error?: string;
            sourceEventId?: string;
        } | null;
        safeToRetry: boolean;
        recovery: string;
        native?: {
            rootId: string;
            assistantId: string;
            callId: string;
        };
        questionIds?: string[];
        permissions?: import("./types.ts").PermissionEvidence[];
        permissionObservation?: "current" | "unavailable";
        agent?: string;
        title?: string;
        delivery: "inline" | "notification";
        stallReports?: number;
        stoppedAfterCancel?: boolean;
        interruptedShell?: boolean;
        interruptionId?: string;
        phase: import("./types.ts").Phase;
        health: import("./types.ts").Health;
        createdAt: number;
        lastProgressAt: number;
        lastCheckedAt?: number;
        process: Snapshot["process"];
        outcome?: "completed" | "failed";
        reason?: string;
        dispatch: "not_sent" | "pending" | "accepted" | "unknown";
        cancellation: "none" | "requested" | "acknowledged" | "unknown";
        taskId: string;
        attemptId: string;
        parentSessionId: string;
        childSessionId?: string;
    } | {
        requestAccepted: boolean;
        safeToRetry: boolean;
        ownedProcessesStopped: boolean | null;
        queuedInputs: {
            cancelledIds: string[];
            retainedIds: string[];
        } | {
            available: boolean;
        } | undefined;
        next: string;
        result: {
            messageId: string;
            text: string;
            outcome: "completed" | "failed";
            error?: string;
            sourceEventId?: string;
        } | null;
        recovery: string;
        native?: {
            rootId: string;
            assistantId: string;
            callId: string;
        };
        questionIds?: string[];
        permissions?: import("./types.ts").PermissionEvidence[];
        permissionObservation?: "current" | "unavailable";
        agent?: string;
        title?: string;
        delivery: "inline" | "notification";
        stallReports?: number;
        stoppedAfterCancel?: boolean;
        interruptedShell?: boolean;
        interruptionId?: string;
        phase: import("./types.ts").Phase;
        health: import("./types.ts").Health;
        createdAt: number;
        lastProgressAt: number;
        lastCheckedAt?: number;
        process: Snapshot["process"];
        outcome?: "completed" | "failed";
        reason?: string;
        dispatch: "not_sent" | "pending" | "accepted" | "unknown";
        cancellation: "none" | "requested" | "acknowledged" | "unknown";
        taskId: string;
        attemptId: string;
        parentSessionId: string;
        childSessionId?: string;
    }>;
    acknowledge(parent: string, alertId: string, assistant: string, plan?: {
        action: 'observe' | 'cancel_requested' | 'blocked';
        reason: string;
    }): Promise<{
        handled: boolean;
        stale: boolean;
        resolved: boolean;
        recovery: {
            step: number;
            limit: number;
            checkAt: number | null;
            due: boolean;
            state: string;
        };
    } | {
        handled: boolean;
        stale: boolean;
    }>;
    private inputBefore;
    dispose(): void;
}
