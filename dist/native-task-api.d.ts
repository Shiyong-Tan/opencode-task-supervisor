import { V2ObservationApi } from './v2-observation-api.ts';
export interface NativeJob {
    id: string;
    kind: string;
    sessionID: string;
    childSessionID?: string;
    persistent?: boolean;
    status: 'running' | 'completed' | 'error' | 'cancelled';
    started: number;
}
export declare class NativeTaskApi extends V2ObservationApi {
    cancelTaskInputs(child: string, parent: string, root: string): Promise<{
        cancelledIds: string[];
        retainedIds: string[];
    }>;
    pendingInputs(child: string): Promise<{
        id: string;
        delivery: string;
        createdAt: number;
    }[]>;
    hasGuiTask(parent: string, root: string): Promise<boolean>;
    session(id: string, signal?: AbortSignal): Promise<Record<string, unknown>>;
    messagePage(id: string, cursor?: string, signal?: AbortSignal, limit?: number): Promise<{
        data: Record<string, unknown>[];
        next?: string;
    }>;
    jobs(id: string, signal?: AbortSignal): Promise<NativeJob[]>;
    probe(signal?: AbortSignal): Promise<void>;
    alertDelivery(parent: string, id: string): Promise<{
        queued: boolean;
        record: Record<string, unknown>;
    } | undefined>;
    cancelInbox(parent: string, id: string): Promise<void>;
    result(child: string, id: string): Promise<string>;
}
