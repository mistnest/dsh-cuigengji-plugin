import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {defaultMemoryPolicy, memoryPolicy} from '../../workspace/creative-memory/policy.ts';

export const memoryPolicyPath = (root: string) => join(root, 'runtime', 'memory-policy.json');

export async function readMemoryPolicy(root: string) {
  try {
    return memoryPolicy(JSON.parse(await readFile(memoryPolicyPath(root), 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return {...defaultMemoryPolicy};
  }
}
