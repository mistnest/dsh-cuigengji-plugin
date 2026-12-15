const coalesceWindows = [0, 3, 5, 10, 15];
const historyLimits = [0, 30, 50, 100, 200];
const defaultHistoryPolicy = { coalesceMinutes: 5, maxVersions: 50 };
export {
  coalesceWindows,
  defaultHistoryPolicy,
  historyLimits
};
