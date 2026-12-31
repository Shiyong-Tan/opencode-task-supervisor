import { type NativeReceipt } from './native-supervision-protocol.ts';
export interface NativeInvocation {
    taskId: string;
    attemptId: string;
    parentSessionId: string;
    rootId: string;
    assistantId: string;
    callId: string;
    childSessionId?: string;
    agent: string;
    title: string;
    baselineId?: string;
    submission: 'prepared' | 'submitting' | 'accepted' | 'unknown';
    jobSeen: boolean;
    settled: boolean;
    joinedTo?: string;
    commands?: {
        callId: string;
        executionId?: string;
        stopped: boolean;
    }[];
    outcome?: 'completed' | 'failed';
    resultId?: string;
    cancellation?: 'none' | 'requested' | 'acknowledged' | 'unknown';
    progressHash?: string;
    progressWall?: number;
}
export interface NativeAlert {
    receipt: NativeReceipt;
    health: string;
    state: 'prepared' | 'submitting' | 'submitted' | 'unknown' | 'observed' | 'handled' | 'dropped';
    interruptionId?: string;
    handledBy?: string;
    inspectedBy?: string;
    resolved?: boolean;
    observedAt?: number;
    handledAt?: number;
    recoveryOf?: string;
    recoveryStep?: 1 | 2;
    recoveryAction?: 'observe' | 'cancel_requested' | 'blocked';
    recoveryReason?: string;
}
interface State {
    schemaVersion: 1;
    invocations: NativeInvocation[];
    alerts: NativeAlert[];
    historyHead?: string;
}
/** The only writer of durable native ownership/outbox state. All commits are serialized. */
export declare class NativeLedger {
    readonly directory: string;
    readonly integrationId: string;
    private state;
    private tail;
    private readonly codec;
    private readonly receipts;
    private readonly history;
    private constructor();
    static load(privateDirectory: string, integrationId: string, key: string): Promise<NativeLedger>;
    reportOwners(parent: string, child: string): import("./native-history.ts").ReportOwner[];
    alertRoot(parent: string, message: string): string | undefined;
    snapshot(): State;
    archived(parentSessionId: string, assistantId: string, callId: string): boolean;
    update<T>(change: (state: State) => T): Promise<T>;
    receipt(receipt: NativeReceipt): Promise<void>;
}
export {};
