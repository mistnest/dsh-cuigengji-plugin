import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultHistoryPolicy, historyPolicy } from "../../workspace/cleanup/policy.js";
const historyPolicyPath = (root) => join(root, "runtime", "history-policy.json");
async function readHistoryPolicy(root) {
  try {
    return historyPolicy(JSON.parse(await readFile(historyPolicyPath(root), "utf8")));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { ...defaultHistoryPolicy };
  }
}
export {
  historyPolicyPath,
  readHistoryPolicy
};
