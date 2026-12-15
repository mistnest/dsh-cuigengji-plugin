export const coalesceWindows = [0, 3, 5, 10, 15] as const;
export const historyLimits = [0, 30, 50, 100, 200] as const;
export const defaultHistoryPolicy = {coalesceMinutes: 5, maxVersions: 50};
export interface HistoryPolicy {coalesceMinutes: number; maxVersions: number}
