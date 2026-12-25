import type {Row} from '../operations/record-reader.ts';
import {fail} from '../operations/records.ts';
import {defaultMemoryPolicy, maxMemoryTokens, minMemoryTokens, type MemoryPolicy} from './model.ts';
export {defaultMemoryPolicy, type MemoryPolicy} from './model.ts';

export function memoryPolicy(input: Row, current = defaultMemoryPolicy): MemoryPolicy {
  const {maxTokens = current.maxTokens} = input;
  if (
    typeof maxTokens !== 'number' ||
    !Number.isSafeInteger(maxTokens) ||
    (maxTokens !== 0 && (maxTokens < minMemoryTokens || maxTokens > maxMemoryTokens))
  ) {
    fail('INVALID_INPUT', `创作记忆上限须为 0（不限制）或 ${minMemoryTokens.toLocaleString()}–${maxMemoryTokens.toLocaleString()} 之间的整数`);
  }
  return {maxTokens};
}
