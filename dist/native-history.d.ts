import type { NativeInvocation, NativeAlert } from './native-ledger.ts';
export type ReportOwner = Pick<NativeInvocation, 'assistantId' | 'callId' | 'taskId' | 'rootId' | 'submission'>;
type Call = Pick<NativeInvocation, 'parentSessionId' | 'assistantId' | 'callId'>;
export declare const isDigest: (s: unknown) => s is string;
export declare class NativeHistory {
    private readonly directory;
    private readonly calls;
    private readonly owners;
    private readonly alerts;
    constructor(directory: string);
    has(call: Call): boolean;
    reports(parent: string, child: string): ReportOwner[];
    alertRoot(parent: string, message: string): string | undefined;
    private index;
    private read;
    load(head?: string): Promise<void>;
    stage(previous: string | undefined, rows: NativeInvocation[], alerts: NativeAlert[]): Promise<{
        head: string;
        commit: () => void;
    }>;
}
export {};
