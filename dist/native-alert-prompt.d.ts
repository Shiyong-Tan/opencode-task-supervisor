import type { NativeReceipt } from './native-supervision-protocol.ts';
/** Routing instructions are display context; only the signed receipt grants ancestry. */
export declare function nativeAlertPrompt(r: NativeReceipt, title: string, health: string, reason: string | undefined, guiTask: boolean, recoveryStep?: number): {
    description: string;
    metadata: {
        ocUiTask?: {
            version: number;
            sessionId: string;
            taskId: string;
        } | undefined;
        source: string;
        alertId: string;
        taskId: string;
        attemptId: string;
        childSessionId: string;
        rootId: string;
    };
    text: string;
};
