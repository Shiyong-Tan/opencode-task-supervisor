import type { NativeInvocation } from './native-ledger.ts';
import type { NativeTaskApi } from './native-task-api.ts';
/** Resolve sequential reuse using signed calls and native report boundaries.
 * Never substitute the current user or choose the newest historical root. */
export declare function nativeReportOwner(api: NativeTaskApi, parent: string, reportId: string, child: string, owners: readonly NativeInvocation[], signal: AbortSignal): Promise<string>;
