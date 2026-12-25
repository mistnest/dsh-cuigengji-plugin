import type { ProjectStore } from '../records/project-store.ts';
import { WorkData } from './workspace-archive.ts';
import type {
  Catalog,
  Selection,
  ExportFormat,
  TransferFile,
  ImportOptions,
  TransferPreview,
  ImportResult,
  DownloadFile,
  Workspace,
  Novel,
} from '../../workspace/transfer/types.ts';
import { catalog, copy, counts, fail, hash, checkIds, own } from '../../workspace/transfer/model.ts';
import { dataPackage, selectProjects, type Slice } from '../../workspace/transfer/packages.ts';
import { recognize, inspection, type Recognized } from '../../workspace/transfer/recognize.ts';
import { copyInto, copyWork, extractCreativeMemory } from '../../workspace/transfer/copy.ts';
import { readMemoryPolicy } from '../records/memory-policy.ts';
import { memoryItems, memoryText } from '../../workspace/creative-memory/document.ts';
import { validateSharedPlans } from '../../workspace/novels/legacy/legacy.ts';

interface Plan {
  recognized: Recognized;
  options: ImportOptions;
  slice: Slice;
  preview: TransferPreview;
  workspacePlan?: Awaited<ReturnType<WorkData['plan']>>;
}
export class TransferService {
  readonly store: WorkData['store'] &
    Pick<ProjectStore, 'readTransferIndex'> & { validateProject: (novel: Novel) => void };
  readonly workData: WorkData;
  constructor(store: TransferService['store'], workData = new WorkData(store)) {
    this.store = store;
    this.workData = workData;
  }
  private async locked<T>(fn: (state: Workspace) => Promise<T> | T): Promise<T> {
    return this.store.withLock(async () => fn((await this.store.load()) as Workspace));
  }
  private query<T>(fn: (state: Workspace) => Promise<T> | T) {
    return this.workData.locked(state => fn(state as Workspace), true);
  }
  async catalog(): Promise<Catalog> {
    return this.store.withPublishedView(async () => {
      const state = (await this.store.readTransferIndex()) as Workspace;
      return {
        ...catalog(Object.values(state.novels)),
        dataRoot: this.store.root,
        bindings: Object.keys(state.bindings).length,
      };
    });
  }
  private validate(value: Recognized) {
    if (value.workspace) this.workData.validate(value.workspace);
    value.projects = value.projects.map((n) => {
      checkIds(n);
      const validated: { novels: Record<string, Novel> } = { novels: {} };
      this.store.importNovel(validated, { backup: { format: 'cuigengji', schemaVersion: 2, novel: n } });
      for (const c of [...Object.values(n.volumes), ...Object.values(n.chapters)])
        if (typeof c.title !== 'string' || !c.title.trim() || !Number.isFinite(c.order))
          fail('章节或卷的名称与排序无效');
      return validated.novels[n.id];
    });
    validateSharedPlans({ novels: Object.fromEntries(value.projects.map((n) => [n.id, n])) });
    return value;
  }
  inspect({ file, options = {} }: { file: TransferFile; options?: ImportOptions }) {
    const value = this.validate(recognize(file, options));
    if (options.intent === 'preset')
      return inspection({ ...value, kind: 'preset', projects: value.projects.filter((n) => n.preset), restorable: false });
    if (options.intent === 'creativeMemory') {
      const projects=value.projects.filter(n=>n.memoryCollection? n.memoryCollection.items.length :
        typeof n.creativeMemory==='string'?n.creativeMemory.trim():n.preset);
      const info=inspection({...value,kind:'preset',projects,restorable:false});
      return {...info,memorySources:projects.map(n=>({id:n.id,name:n.title,items:memoryItems(n)}))};
    }
    if (options.intent === 'memory')
      return inspection({
        ...value,
        kind: 'memory',
        projects: value.projects.filter(
          (n) => Object.values(n.nodes).some((m) => !m.deleted) || Object.keys(n.memoryGroups || {}).length > 0,
        ),
        restorable: false,
      });
    if (options.intent === 'planning')
      return inspection({
        ...value,
        kind: 'planning',
        projects: value.projects.filter((n) => Boolean(n.planning || n.plan)),
        restorable: false,
      });
    if (options.intent === 'chapters')
      return inspection({
        ...value,
        kind: 'chapters',
        projects: value.projects.filter((n) => Object.values(n.chapters).some((c) => !c.deleted)),
        restorable: false,
      });
    return inspection(value);
  }
  private options(value: Recognized, input: ImportOptions): ImportOptions {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('导入选项无效');
    const intent = input.intent;
    const presetImport = intent === 'preset';
    const memoryDocImport = intent === 'creativeMemory';
    const intentKind =
      intent === 'preset' || intent === 'creativeMemory'
        ? 'preset'
        : intent === 'memory' || intent === 'planning' || intent === 'chapters'
          ? intent
          : null;
    const mode = input.mode ?? (intentKind ? 'copy' : value.restorable ? 'restore' : 'copy');
    if (
      !['copy', 'restore'].includes(mode) ||
      (input.targetId !== undefined && input.targetId !== null && typeof input.targetId !== 'string') ||
      (input.title !== undefined &&
        (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 500)) ||
      (input.presetPolicy !== undefined && !['append', 'replace'].includes(input.presetPolicy))
    )
      fail('导入方式或目标无效');
    const defaultNovel =
      intent === 'preset'
        ? value.projects.find((n) => n.preset)
        : intent === 'creativeMemory'
          ? value.projects.find((n) => n.preset || n.memoryCollection?.items.length || (typeof n.creativeMemory === 'string' && n.creativeMemory.trim()))
          : intent === 'memory'
            ? value.projects.find(
                (n) => Object.values(n.nodes).some((m) => !m.deleted) || Object.keys(n.memoryGroups || {}).length > 0,
              )
            : intent === 'planning'
              ? value.projects.find((n) => Boolean(n.planning || n.plan))
              : intent === 'chapters'
                ? value.projects.find((n) => Object.values(n.chapters).some((c) => !c.deleted))
                : value.projects[0];
    const selection = input.selection ?? {
      kind: intentKind ?? (value.kind === 'workspace' && mode === 'copy' ? 'works' : value.kind),
      novelId: defaultNovel?.id,
      includeDependencies: !(presetImport || memoryDocImport),
    };
    if (presetImport && (mode !== 'copy' || selection.kind !== 'preset' || !input.targetId))
      fail('从写作预设入口导入时，只能将预设保存到已有的目标作品。');
    if (memoryDocImport && (mode !== 'copy' || selection.kind !== 'preset'))
      fail('导入创作记忆时请选择可导入的创作记忆或写作预设内容。');
    if (intent === 'memory' && (mode !== 'copy' || selection.kind !== 'memory'))
      fail('从设定入口导入时，只能导入设定资料。');
    if (intent === 'planning' && (mode !== 'copy' || selection.kind !== 'planning'))
      fail('从规划入口导入时，只能导入规划画布。');
    if (intent === 'chapters' && (mode !== 'copy' || selection.kind !== 'chapters'))
      fail('按正文导入时，只能导入正文章节。');
    if (mode === 'restore' && !value.restorable) fail('这个文件是可复用内容，请选择添加到作品');
    if (mode === 'restore' && !['works', 'workspace'].includes(selection.kind))
      fail('恢复备份需要完整作品；局部内容请选择添加到作品');
    if (mode === 'copy' && selection.kind === 'workspace') fail('添加到作品时请选择具体内容');
    if (mode === 'restore' && input.targetId) fail('备份恢复使用原作品 ID，请不要指定目标作品');
    if (mode === 'copy' && selection.kind === 'works' && input.targetId)
      fail('完整作品会新建为作品；添加局部内容时请选择正文、设定或规划');
    return {
      mode,
      targetId: input.targetId || null,
      title: input.title?.trim(),
      selection: copy(selection),
      presetPolicy: input.presetPolicy || 'append',
      ...(intent ? { intent } : {}),
      ...(value.orderId ? { orderId: value.orderId } : {}),
    };
  }
  private async plan(state: Workspace, recognized: Recognized, options: ImportOptions): Promise<Plan> {
    if (options.mode === 'copy' && options.targetId && state.novels[options.targetId]?.archived)
      fail('目标作品在回收站，请先恢复作品', 'NOVEL_RECYCLED');
    const slice =
      options.selection!.kind === 'workspace'
        ? { projects: recognized.projects, dependencies: [], warnings: [] }
        : selectProjects(recognized.projects, options.selection!);
    const conflicts: string[] = [],
      skipped: string[] = [],
      warnings = [...recognized.warnings, ...slice.warnings];
    let target =
      options.mode === 'restore'
        ? '恢复原作品与版本'
        : options.targetId
          ? (state.novels[options.targetId]?.title ?? fail('目标作品已不存在'))
          : '新建作品';
    let workspacePlan: Plan['workspacePlan'];
    if (options.selection!.kind === 'workspace') {
      workspacePlan = await this.workData.plan(state, recognized.workspace);
      conflicts.push(...workspacePlan.report.conflicts);
      skipped.push(...workspacePlan.report.skipped);
      target = '恢复完整工作库';
    } else if (options.mode === 'restore') {
      const validated = { novels: { ...state.novels } };
      for (const n of slice.projects) {
        try {
          const result = this.store.importNovel(validated, {
            backup: { format: 'cuigengji', schemaVersion: 2, novel: n },
          });
          if (!result.imported) skipped.push(n.title);
        } catch (e) {
          if ((e as { code?: string }).code === 'IMPORT_CONFLICT')
            conflicts.push(`“${n.title}”已有不同内容，不能覆盖`);
          else throw e;
        }
      }
    } else {
      if (options.intent === 'creativeMemory') {
        const existingMemory = options.targetId ? memoryText(state.novels[options.targetId]).trim() : '';
        if (options.targetId) {
          target += ' · 创作记忆';
          warnings.push(
            existingMemory
              ? options.presetPolicy === 'replace'
                ? '当前创作记忆将被替换，旧内容保留在导入前备份中。'
                : '内容将追加到当前创作记忆末尾，保留原有条目。'
              : '内容将写入目标作品的「创作记忆」，导入后立即在「记忆」页可见并生效。',
          );
        } else {
          target = `新建作品（创作记忆）：${options.title || slice.projects.map((n) => n.title).join('、')}`;
          warnings.push('将新建作品并写入「创作记忆」，导入后在「记忆」页立即可见并生效。');
        }
      } else {
        warnings.push('导入设定需要重新确认；写作预设整体停用，核对后再启用。');
        if (slice.projects.some((n) => n.planning || n.plan))
          warnings.push('规划会加入为独立画布，保留节点、连线、讨论框和便签。');
        if (options.targetId && slice.projects.some((n) => n.preset) && state.novels[options.targetId].preset)
          warnings.push(
            options.presetPolicy === 'replace'
              ? '当前预设将被替换，旧内容保留在导入前备份中。'
              : '提示词将追加到当前预设末尾，保留原有条目和开关。',
          );
        if (
          options.targetId &&
          options.selection!.kind === 'preset' &&
          typeof state.novels[options.targetId]?.creativeMemory === 'string'
        )
          warnings.push('目标作品已启用「创作记忆」，导入到旧版预设不会注入 AI 会话；如需立即生效，请改选导入到「创作记忆」。');
        if (!options.targetId) target += `：${options.title || slice.projects.map((n) => n.title).join('、')}`;
      }
      const memoryLimit = options.intent === 'creativeMemory' ? (await readMemoryPolicy(this.store.root)).maxTokens : undefined;
      try {
        if (options.targetId) {
          const candidate = copy(state.novels[options.targetId]);
          for (const n of slice.projects) copyInto(n, candidate, options, memoryLimit);
          this.store.validateProject(candidate);
        } else for (const n of slice.projects) this.store.validateProject(copyWork(n, options, memoryLimit));
      } catch (e) {
        conflicts.push(e instanceof Error ? e.message : String(e));
      }
    }
    const local =
      options.mode === 'restore'
        ? slice.projects.map((n) => [n.id, state.novels[n.id] ?? null])
        : options.targetId
          ? state.novels[options.targetId]
          : null;
    const proof = hash(
      JSON.stringify({
        fingerprint: recognized.fingerprint,
        options,
        local,
        conflicts,
        ...(workspacePlan
          ? {
              bindings: state.bindings,
              requests: state.requests,
              files: await this.workData.files(state.activity),
            }
          : {}),
      }),
    );
    const preview: TransferPreview = {
      fingerprint: recognized.fingerprint,
      proof,
      label: recognized.label,
      counts: counts(slice.projects),
      dependencies: slice.dependencies,
      warnings: [...new Set(warnings)],
      conflicts,
      skipped,
      valid: !conflicts.length,
      target,
      samples: slice.projects
        .flatMap((n) =>
          options.selection!.kind === 'chapters'
            ? Object.values(n.chapters).map((c) => ({ title: c.title, content: c.content }))
            : options.selection!.kind === 'memory'
              ? Object.values(n.nodes).map((m) => ({ title: m.name, content: m.content }))
              : options.selection!.kind === 'planning'
                ? Object.values(n.planning?.nodes || {}).map((b) => ({
                    title: b.title,
                    content: b.content || b.summary,
                  }))
                : options.selection!.kind === 'preset'
                  ? options.intent === 'creativeMemory'
                    ? [{ title: n.preset?.name || n.title || '创作记忆', content: extractCreativeMemory(n) }].filter((s) => s.content)
                    : n.preset?.blocks.map((b) => ({ title: b.name, content: b.content })) || []
                  : [],
        )
        .slice(0, 3)
        .map((sample) => ({
          ...sample,
          content: sample.content.slice(0, 600) + (sample.content.length > 600 ? '…' : ''),
        })),
    };
    return { recognized, options, slice, preview, workspacePlan };
  }
  async preview({ file, options = {} }: { file: TransferFile; options?: ImportOptions }) {
    const recognized = this.validate(recognize(file, options));
    return this.query(
      async (state) => (await this.plan(state, recognized, this.options(recognized, options))).preview,
    );
  }
  async import(
    {
      file,
      options = {},
      proof,
      requestId,
    }: { file: TransferFile; options?: ImportOptions; proof: string; requestId: string },
    actor: { sessionId?: string } = {},
  ): Promise<ImportResult> {
    if (
      typeof proof !== 'string' ||
      !proof ||
      typeof requestId !== 'string' ||
      !requestId.trim() ||
      requestId.length > 512
    )
      fail('请先预览，再确认导入');
    return this.locked(async (state) => {
      const recognized = this.validate(recognize(file, options)),
        normalized = this.options(recognized, options);
      const signature = hash(
        JSON.stringify({
          action: 'transfer.import',
          fingerprint: recognized.fingerprint,
          options: normalized,
          sessionId: actor.sessionId || null,
        }),
      );
      const requestKey = hash(requestId),
        receiptKey = hash(`transfer:${recognized.fingerprint}:${JSON.stringify(normalized)}`);
      if (own(state.requests, requestKey)) {
        if (state.requests[requestKey].signature !== signature)
          fail('requestId 已用于其他请求', 'REQUEST_ID_REUSED');
        if (state.requests[requestKey].cleaned)
          fail('此导入结果已随清理移除，请重新预览后发起新的导入', 'REQUEST_EXPIRED');
        return { ...copy(state.requests[requestKey].result as ImportResult), repeated: true };
      }
      // A repeated click or re-selected file cannot accidentally duplicate copied content.
      if (
        normalized.mode === 'copy' &&
        own(state.requests, receiptKey) &&
        !state.requests[receiptKey].cleaned
      )
        return { ...copy(state.requests[receiptKey].result as ImportResult), repeated: true };
      const plan = await this.plan(state, recognized, normalized);
      if (!plan.preview.valid)
        fail('存在冲突，未导入：' + plan.preview.conflicts.join('；'), 'IMPORT_CONFLICT');
      if (proof !== plan.preview.proof) fail('预览后内容或目标作品已变化，请重新核对导入预览', 'CONFLICT');
      if (plan.workspacePlan) {
        const incoming = plan.workspacePlan.payload.state;
        if (own(incoming.requests, requestKey)) fail('requestId 已用于备份中的其他请求', 'REQUEST_ID_REUSED');
        const novelIds = Object.keys(incoming.novels);
        const added = novelIds
          .filter((id) => !own(state.novels, id))
          .map((id) => incoming.novels[id] as Novel);
        return this.workData.restoreLocked(state, plan.workspacePlan, 'transfer', (backupDir) => {
          const result = { novelIds, counts: counts(added), skipped: plan.preview.skipped, backupDir };
          state.requests[requestKey] = {
            signature,
            result: copy(result),
            timestamp: new Date().toISOString(),
          };
          return result;
        });
      }
      const draft = copy(state),
        imported: Novel[] = [],
        novelIds: string[] = [];
      const memoryLimit = plan.options.intent === 'creativeMemory' ? (await readMemoryPolicy(this.store.root)).maxTokens : undefined;
      if (plan.options.mode === 'restore') {
        for (const n of plan.slice.projects) {
          const result = this.store.importNovel(draft, {
            backup: { format: 'cuigengji', schemaVersion: 2, novel: n },
          });
          novelIds.push(result.id);
          if (result.imported) imported.push(draft.novels[result.id]);
        }
      } else if (plan.options.targetId) {
        const target = draft.novels[plan.options.targetId];
        for (const n of plan.slice.projects) copyInto(n, target, plan.options, memoryLimit);
        this.store.validateProject(target);
        novelIds.push(target.id);
        imported.push(...plan.slice.projects);
      } else {
        for (const source of plan.slice.projects) {
          const n = copyWork(source, plan.options, memoryLimit);
          this.store.validateProject(n);
          draft.novels[n.id] = n;
          novelIds.push(n.id);
          imported.push(source);
        }
      }
      // Everything, including references and presets, is validated before the first data mutation.
      for (const id of novelIds) this.store.validateProject(draft.novels[id]);
      const backupDir = await this.workData.backupBefore(state, 'transfer');
      const result: ImportResult = {
        novelIds,
        counts: counts(imported),
        skipped: plan.preview.skipped,
        backupDir,
      };
      draft.requests[requestKey] = { signature, result: copy(result), timestamp: new Date().toISOString() };
      if (plan.options.mode === 'copy')
        draft.requests[receiptKey] = { signature, result: copy(result), timestamp: new Date().toISOString() };
      // Reuse the loaded view; the persistence layer commits content and request receipts together.
      Object.assign(state, draft);
      await this.store.save(state);
      return result;
    });
  }
  async exportPreview({ selection, format = 'package' }: { selection: Selection; format?: ExportFormat }) {
    if (selection.kind === 'workspace')
      return this.query((state) => ({
        counts: counts(Object.values(state.novels)),
        dependencies: [],
        warnings: ['包含所有作品、回收站与历史、会话绑定、请求记录和日志。DSH 聊天与 API 配置不在此备份中。'],
      }));
    return this.query((state) => {
      this.checkFormat(selection, format);
      const slice = selectProjects(Object.values(state.novels), selection);
      return { counts: counts(slice.projects), dependencies: slice.dependencies, warnings: slice.warnings };
    });
  }
  private checkFormat(selection: Selection, format: ExportFormat) {
    if (!['package', 'txt', 'md'].includes(format)) fail('导出格式无效');
    if (format !== 'package' && selection.kind !== 'chapters') fail('这个范围请使用催更姬数据包导出');
  }
  async export({
    selection,
    format = 'package',
  }: {
    selection: Selection;
    format?: ExportFormat;
  }): Promise<DownloadFile> {
    this.checkFormat(selection, format);
    if (selection.kind === 'workspace')
      return {
        filename: `催更姬工作库-${new Date().toISOString().slice(0, 10)}.json`,
        mime: 'application/json',
        content: JSON.stringify(await this.workData.export(), null, 2),
      };
    return this.query((state) => {
      const slice = selectProjects(Object.values(state.novels), selection);
      const name = (slice.projects.length === 1 ? slice.projects[0].title : `${slice.projects.length}部作品`)
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
        .slice(0, 100);
      const label = { works: '作品', chapters: '正文', memory: '设定', planning: '规划', preset: '写作预设' }[
        selection.kind as 'works'
      ];
      if (format === 'package')
        return {
          filename: `${name}-${label}.cuigengji.json`,
          mime: 'application/json',
          content: JSON.stringify(dataPackage(slice, selection.kind as 'works'), null, 2),
        };
      const n = slice.projects[0],
        originalNovel = state.novels[n.id],
        fullEntries = originalNovel ? catalog([originalNovel]).books[0].chapters : catalog([n]).books[0].chapters,
        fullIndex = new Map(fullEntries.map((entry, idx) => [entry.id, idx + 1])),
        entries = catalog([n]).books[0].chapters;
      const sections = entries.map((entry, i) => {
        const ch = n.chapters[entry.id],
          title = ch.title.replace(/[\r\n]/g, ' '),
          number = fullIndex.get(entry.id) ?? i + 1;
        return `${format === 'md' ? '## ' + title : /^第[零〇一二三四五六七八九十百千万两\d]+[章节回]/.test(title) ? title : `第${number}章 ${title}`}\n\n${ch.content}`;
      });
      const content =
        (format === 'md' ? `# ${n.title.replace(/[\r\n]/g, ' ')}\n\n` : '') + sections.join('\n\n');
      const totalActive = fullEntries.length;
      const suffix = entries.length === 1 && totalActive > 1
        ? n.chapters[entries[0].id].title.replace(/[<>:"/\\|?*\u0000-\u001f\r\n]/g, '-').trim().slice(0, 60) || '单章正文'
        : entries.length < totalActive
          ? `正文(${entries.length}章)`
          : '正文';
      return {
        filename: `${name}-${suffix}.${format}`,
        mime: format === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8',
        content: '\uFEFF' + content + '\n',
      };
    });
  }
}
