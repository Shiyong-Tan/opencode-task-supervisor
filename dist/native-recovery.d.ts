import type { NativeAlert } from './native-ledger.ts';
import type { NativeTaskApi } from './native-task-api.ts';
export declare const recoveryDelayMs = 60000;
export declare const recoveryLimit = 2;
/** Receipt acknowledgement is not task recovery. Never repeat an uncertain send. */
export declare function recoveryCheckpoint(alert: NativeAlert, now: number): {
    step: number;
    limit: number;
    checkAt: number | null;
    due: boolean;
    state: string;
};
/** Bounded diagnostic facts, never command arguments, output or a stop certificate. */
export declare function inspectNativeRecovery(api: NativeTaskApi, parent: string, child: string, now: number): Promise<{
    available: boolean;
    latestAssistantId: {} | null;
    latestFinish: {} | null;
    tools: {
        name: unknown;
        status: unknown;
        started: boolean;
        completed: boolean;
    }[];
    runningJobs: {
        persistent?: boolean | undefined;
        id: string;
        kind: string;
    }[];
    pendingInputs: {
        id: string;
        delivery: string;
        ageMs: number;
    }[];
    next: string;
}>;
