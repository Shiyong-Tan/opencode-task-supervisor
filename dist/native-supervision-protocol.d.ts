export interface NativeReceipt {
    schemaVersion: 1;
    integrationId: string;
    parentSessionId: string;
    rootId: string;
    assistantId: string;
    callId: string;
    childSessionId: string;
    taskId: string;
    attemptId: string;
    alertId: string;
    messageId: string;
}
export declare function parseNativeReceipt(value: unknown): NativeReceipt;
/** Shared trust boundary. Neither synthetic metadata nor message text grants authority. */
export declare function nativeSignatureCodec<T>(integrationId: string, key: string, domain: 'ledger' | 'receipt', parse: (value: unknown) => T): {
    encode(value: T): {
        payload: T;
        signature: string;
    };
    decode(value: unknown): T;
};
