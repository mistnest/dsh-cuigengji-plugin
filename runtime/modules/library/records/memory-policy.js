import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultMemoryPolicy, memoryPolicy } from "../../workspace/creative-memory/policy.js";
const memoryPolicyPath = (root) => join(root, "runtime", "memory-policy.json");
async function readMemoryPolicy(root) {
  try {
    return memoryPolicy(JSON.parse(await readFile(memoryPolicyPath(root), "utf8")));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { ...defaultMemoryPolicy };
  }
}
export {
  memoryPolicyPath,
  readMemoryPolicy
};
