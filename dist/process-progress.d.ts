import type { Execution } from './executions.ts';
/** Optional display telemetry, independent of health, progress and cancellation. */
export declare function activeGpuPercent(value: Execution, now: number): number | null;
/** Bounded display evidence only: no output, command arguments or environment. */
export declare function processProgress(value: Execution, now: number): string;
