import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {defaultHistoryPolicy, historyPolicy} from '../../workspace/cleanup/policy.ts';

export const historyPolicyPath = (root: string) => join(root, 'runtime', 'history-policy.json');

export async function readHistoryPolicy(root: string) {
  try {
    return historyPolicy(JSON.parse(await readFile(historyPolicyPath(root), 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return {...defaultHistoryPolicy};
  }
}
