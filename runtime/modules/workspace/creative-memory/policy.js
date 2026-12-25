import { fail } from "../operations/records.js";
import { defaultMemoryPolicy, maxMemoryTokens, minMemoryTokens } from "./model.js";
import { defaultMemoryPolicy as defaultMemoryPolicy2 } from "./model.js";
function memoryPolicy(input, current = defaultMemoryPolicy) {
  const { maxTokens = current.maxTokens } = input;
  if (typeof maxTokens !== "number" || !Number.isSafeInteger(maxTokens) || maxTokens !== 0 && (maxTokens < minMemoryTokens || maxTokens > maxMemoryTokens)) {
    fail("INVALID_INPUT", `\u521B\u4F5C\u8BB0\u5FC6\u4E0A\u9650\u987B\u4E3A 0\uFF08\u4E0D\u9650\u5236\uFF09\u6216 ${minMemoryTokens.toLocaleString()}\u2013${maxMemoryTokens.toLocaleString()} \u4E4B\u95F4\u7684\u6574\u6570`);
  }
  return { maxTokens };
}
export {
  defaultMemoryPolicy2 as defaultMemoryPolicy,
  memoryPolicy
};
