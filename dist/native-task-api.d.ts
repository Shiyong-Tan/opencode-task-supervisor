import { V2ObservationApi } from './v2-observation-api.ts';
export interface NativeJob {
    id: string;
    kind: string;
    sessionID: string;
    childSessionID?: string;
    status: 'running' | 'completed' | 'error' | 'cancelled';
    started: number;
}
export declare class NativeTaskApi extends V2ObservationApi {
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
