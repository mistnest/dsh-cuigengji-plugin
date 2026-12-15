import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {publish} from '../../../platform/files/storage-head.ts';
import type {Row} from '../../workspace/operations/record-reader.ts';
import type {ReadItem, ReadKind, ReadRound} from '../../workspace/queries/read-trace-types.ts';

const supported = new Set([
  'chapter.get', 'chapter.search', 'graph.get',
  'planning.get', 'planning.node.get', 'planning.page.get',
  'creativeMemory.read', 'preset.read', 'context.get', 'context.readMany', 'variables.get', 'guidance.read',
]);
const ringSize = 128;
const maxRounds = 20;
const idleWindow = 120_000;
const maxItems = 256;

interface Event {
  action: string;
  novelId: string;
  source: string;
  sessionId: string;
  roundKey?: string;
  result: Row;
  time: number;
}
type Window = [start: number, end: number];
type TraceItem = ReadItem & {windows?: Window[]; totalLength?: number};
type StoredRound = Omit<ReadRound, 'items'> & {sessionId: string; roundKey?: string; items: TraceItem[]};
type LegacyTraceItem = TraceItem & {summaryOnly?: true};
const size = (value: unknown) => typeof value === 'string' ? value.length : 0;
const rows = (value: unknown): Row[] => Array.isArray(value) ? value : [];

function materials(action: string, result: Row): TraceItem[] {
  const items: TraceItem[] = [];
  const add = (kind: ReadKind, row: Row, fallback = '', excerpt = false) => {
    if (items.length >= maxItems || !row || row.ok === false || row.deleted) return;
    const entityId = row.id ?? row.chapterId ?? fallback;
    if (typeof entityId !== 'string' || !entityId) return;
    const title = row.title || row.name || (kind === 'guidance' ? '写作指引' : fallback);
    const chars = size(row.renderedContent ?? row.content ?? row.excerpt);
    if (!chars) return;
    const start = excerpt && typeof row.excerpt === 'string' && Number.isSafeInteger(row.start)
      ? Math.max(0, row.start - 80) : row.start;
    const window: Window | undefined = Number.isSafeInteger(start) && start >= 0 &&
      (typeof row.content === 'string' || typeof row.excerpt === 'string') ? [start, start + chars] : undefined;
    items.push({
      kind, entityId, title: String(title || entityId).slice(0, 200),
      ...(Number.isSafeInteger(row.revision) ? {revision: row.revision} : {}),
      ...(window ? {windows: [window]} : {}),
      ...(Number.isSafeInteger(row.totalLength) ? {totalLength: row.totalLength} : {}),
      chars, truncated: excerpt || row.truncated === true || row.start > 0 || row.nextStart != null,
    });
  };
  const list = rows(Array.isArray(result) ? result : result.items);
  switch (action) {
    case 'chapter.get': add('chapter', result); break;
    case 'chapter.search':
      for (const row of list) add('chapter', row, '', true);
      break;
    case 'graph.get': add('setting', result); break;
    case 'planning.node.get':
    case 'planning.get': add('planning', result.node ?? result); break;
    case 'planning.page.get':
      for (const row of rows(result.items ?? result.nodes ?? result.page?.nodes)) add('planning', row);
      break;
    case 'context.get':
    case 'context.readMany':
      for (const row of list) {
        const kind = String(row.kind);
        if (kind.includes('chapter')) add('chapter', row);
        else if (kind === 'setting' || kind === 'memory') add('setting', row);
        else if (kind === 'planning') add('planning', row);
      }
      break;
    case 'creativeMemory.read':
      add('memory', result, result.title || '创作记忆', Boolean(result.title));
      break;
    case 'preset.read':
      if (result.enabled !== false) add('preset', result, '写作预设');
      break;
    case 'variables.get':
      add('variables', {...result, content: JSON.stringify(result)}, '剧情变量');
      break;
    case 'guidance.read':
      for (const row of rows(result.modules)) add('guidance', row, row.id);
      if (result.preset?.enabled) add('preset', result.preset, '写作预设');
      break;
  }
  return items;
}

function mergeItem(previous: TraceItem, incoming: TraceItem) {
  const total = incoming.totalLength ?? previous.totalLength;
  const windows = [...previous.windows ?? [], ...incoming.windows ?? []].sort((a,b) => a[0] - b[0]);
  const joined: Window[] = [];
  for (const window of windows) {
    const last = joined.at(-1);
    if (last && window[0] <= last[1]) last[1] = Math.max(last[1], window[1]);
    else joined.push([...window]);
  }
  if (joined.length) previous.windows = joined.slice(0, 64);
  previous.chars = Math.max(previous.chars, incoming.chars, joined.reduce((sum, [start, end]) => sum + end - start, 0));
  if (total !== undefined) previous.totalLength = total;
  previous.truncated &&= incoming.truncated && (total === undefined || previous.chars < total);
}

export class ReadTraceRecorder {
  private readonly ring: (Event | undefined)[] = new Array(ringSize);
  private head = 0;
  private count = 0;
  private rounds: StoredRound[] = [];
  private timer?: NodeJS.Timeout;
  private loading?: Promise<void>;
  private writing?: Promise<void>;
  private dirty = false;

  private readonly path: string;
  private readonly debounceMs: number;

  constructor(path: string, debounceMs = 1500) {
    this.path = path;
    this.debounceMs = debounceMs;
  }

  /** No result traversal, cloning, file work or await on the tool return path. */
  record(action: string, novelId: string | undefined, source: string, sessionId: string, result: unknown, time = Date.now(), roundKey?: string) {
    if (!supported.has(action) || !novelId || !result || typeof result !== 'object') return;
    const value = result as Row;
    if (action === 'creativeMemory.read' && !size(value.content)) return;
    this.ring[this.head] = {action, novelId, source, sessionId, roundKey, result: value, time};
    this.head = (this.head + 1) % ringSize;
    this.count = Math.min(this.count + 1, ringSize);
    if (this.timer) this.timer.refresh();
    else {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.flush().catch(() => {});
      }, this.debounceMs);
      this.timer.unref();
    }
  }

  private load() {
    this.loading ??= readFile(this.path, 'utf8').then(raw => {
      const saved = JSON.parse(raw);
      if (Array.isArray(saved)) this.rounds = saved.filter(round =>
        round && typeof round.id === 'string' && typeof round.sessionId === 'string' &&
        typeof round.updatedAt === 'number' && Array.isArray(round.items) &&
        round.items.every((item: ReadItem) => item && typeof item.entityId === 'string'),
      ).map(round => ({...round, items: round.items.filter((item: LegacyTraceItem) => !item.summaryOnly)}))
        .filter(round => round.items.length).slice(0, maxRounds);
    }).catch(() => {});
    return this.loading;
  }

  private drain() {
    const first = (this.head - this.count + ringSize) % ringSize;
    for (let offset = 0; offset < this.count; offset++) {
      const index = (first + offset) % ringSize;
      const event = this.ring[index]!;
      this.ring[index] = undefined;
      const items = materials(event.action, event.result);
      if (!items.length) continue;
      let round = this.rounds.find(value => value.source === event.source &&
        value.sessionId === event.sessionId && value.novelId === event.novelId && value.roundKey === event.roundKey);
      if (!round || (!event.roundKey && (event.time - round.updatedAt > idleWindow || event.time < round.updatedAt))) {
        round = {id: randomUUID(), novelId: event.novelId, source: event.source,
          sessionId: event.sessionId, roundKey: event.roundKey, startedAt: event.time, updatedAt: event.time, items: []};
        this.rounds.unshift(round);
      }
      round.startedAt = Math.min(round.startedAt, event.time);
      round.updatedAt = Math.max(round.updatedAt, event.time);
      const merged = new Map(round.items.map(item => [JSON.stringify([item.kind, item.entityId, item.revision]), item]));
      for (const item of items) {
        const key = JSON.stringify([item.kind, item.entityId, item.revision]);
        const previous = merged.get(key);
        if (!previous) merged.set(key, item);
        else mergeItem(previous, item);
      }
      round.items = [...merged.values()].slice(0, maxItems);
      this.rounds.sort((a, b) => b.updatedAt - a.updatedAt);
      this.rounds.length = Math.min(this.rounds.length, maxRounds);
      this.dirty = true;
    }
    this.count = 0;
  }

  async flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    await this.load();
    this.drain();
    if (this.writing) await this.writing;
    if (!this.dirty) return;
    this.dirty = false;
    this.writing = publish(this.path, JSON.stringify(this.rounds)).catch(() => { this.dirty = true; });
    await this.writing;
    this.writing = undefined;
  }

  async read(novelId: string, limit: number): Promise<ReadRound[]> {
    await this.load();
    this.drain();
    return this.rounds.filter(round => round.novelId === novelId).slice(0, limit)
      .map(({sessionId, roundKey, items, ...round}) => ({
        ...round, items: items.map(({windows, totalLength, ...item}) => item),
      }));
  }
}

const recorders = new Map<string, ReadTraceRecorder>();
function traceStorageRoot() {
  return process.env.CUIGENGJI_TRACE_ROOT || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'cuigengji', 'read-traces');
}
export function readTraces(root: string) {
  const key = createHash('sha256').update(resolve(root)).digest('hex');
  const path = join(traceStorageRoot(), `${key}.json`);
  let recorder = recorders.get(path);
  if (!recorder) {
    recorder = new ReadTraceRecorder(path);
    recorders.set(path, recorder);
  }
  return recorder;
}
