import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const require2 = createRequire(import.meta.url);
const semver = require2("semver");
const { version: currentVersion, name } = require2("../../../../package.json");
const mirror = "https://registry.npmmirror.com", npm = "https://registry.npmjs.org";
const github = "https://api.github.com/repos/mistnest/dsh-cuigengji-plugin/releases";
const cdn = "https://cdn.jsdelivr.net/npm/" + name + "@";
const publicSources = [mirror, npm];
const labels = { [mirror]: "npmmirror \u955C\u50CF", [npm]: "npm \u5B98\u65B9\u6E90", github: "GitHub Releases", host: "DSH \u914D\u7F6E\u6E90", cdn: "jsDelivr" };
function runtime(anchor) {
  const resolve = anchor ? createRequire(anchor) : require2;
  for (const pkg of ["dsh-app-boot", "dsh", "dsh-base", "dsh-tools"]) {
    try {
      const version = resolve("@deepseek-ai/" + pkg + "/package.json").version;
      if (semver.valid(version)) return version;
    } catch {
    }
  }
}
function compatibility(pkg, host) {
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg) || !host || !semver.valid(host)) return null;
  const matches = (range) => typeof range === "string" && range.trim() !== "" && semver.satisfies(host, range, { includePrerelease: true });
  for (const key of ["engines", "peerDependencies"]) {
    if (!Object.hasOwn(pkg, key)) continue;
    const fields = pkg[key];
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return false;
    if (key === "engines") {
      if (Object.hasOwn(fields, "dsh")) return matches(fields.dsh);
    } else return Object.entries(fields).every(([key2, range]) => typeof range === "string" && (!/^@deepseek-ai\/dsh(?:-|$)/.test(key2) || ["workspace:*", "workspace:^", "workspace:~"].includes(range) || matches(range)));
  }
  return true;
}
const stable = (v) => typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v) && semver.valid(v) === v;
const normalize = (s) => typeof s === "string" ? s.replace(/\/+$/, "") : "";
const sourceOf = (raw) => publicSources.find((s) => normalize(raw) === s) ?? "host";
const attempt = (source, reason) => ({ source, label: labels[source], ok: !reason, ...reason ? { reason } : {} });
const reasons = {
  network: "\u7F51\u7EDC\u8FDE\u63A5\u5931\u8D25",
  timeout: "\u8FDE\u63A5\u8D85\u65F6",
  "not-found": "\u672A\u627E\u5230\u8F6F\u4EF6\u5305",
  "no-matching-version": "\u672A\u627E\u5230\u5BF9\u5E94\u7248\u672C",
  "disk-full": "\u78C1\u76D8\u7A7A\u95F4\u4E0D\u8DB3",
  permission: "\u6CA1\u6709\u5B89\u88C5\u6743\u9650",
  "build-blocked": "\u5BBF\u4E3B\u963B\u6B62\u4E86\u6784\u5EFA",
  "incompatible-version": "\u8BF7\u5148\u5347\u7EA7 DSH",
  "not-updatable": "\u5F53\u524D\u5B89\u88C5\u4E0D\u652F\u6301\u66F4\u65B0",
  integrity: "\u8F6F\u4EF6\u5305\u5B8C\u6574\u6027\u9A8C\u8BC1\u5931\u8D25",
  "pnpm-missing": "\u672A\u627E\u5230 pnpm",
  cancelled: "\u5DF2\u53D6\u6D88\u66F4\u65B0",
  unknown: "\u672A\u80FD\u8BFB\u53D6\u7248\u672C\u4FE1\u606F"
};
function failure(e) {
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return reasons.timeout;
  return reasons[e?.code] ?? (e?.status ? "HTTP " + e.status : reasons.network);
}
function demand(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { code: "UPDATE_UNAVAILABLE" });
}
function releaseSection(text, version) {
  const lines = text.replaceAll("\r", "").split("\n");
  const i = lines.findIndex((l) => /^##\s+(?:\[([^\]]+)\]|v?([\d.]+))(?=\s|$)/.exec(l)?.slice(1).includes(version));
  if (i < 0) return null;
  const rest = lines.slice(i + 1), end = rest.findIndex((l) => /^##\s/.test(l));
  return rest.slice(0, end < 0 ? void 0 : end).join("\n").trim().slice(0, 3e3) || null;
}
function createUpdates(options) {
  const request = options.fetch ?? globalThis.fetch;
  let checked;
  const key = Symbol.for("dsh-cuigengji-plugin.updateJobs");
  const scope = globalThis;
  const jobs = options.profile?.dir ? scope[key] ??= /* @__PURE__ */ new Map() : /* @__PURE__ */ new Map();
  const profile = options.profile?.dir ?? "";
  const active = () => jobs.get(profile);
  let pending, checking;
  async function channel(manager = options.manager) {
    if (!manager?.listBundles) return "local-or-unmanaged";
    const bundle = (await manager.listBundles({ names: [name] })).find((v) => v.name === name);
    if (bundle?.update === "git") return "git";
    return bundle?.update === "registry" && bundle.installed !== false && !bundle.readOnlyReason && typeof manager.listVersions === "function" && typeof manager.updateBundle === "function" ? "managed-registry" : "local-or-unmanaged";
  }
  async function get(url, ms, markdown = false) {
    const response = await request(url, { signal: AbortSignal.timeout(ms), redirect: "error", headers: {
      accept: markdown ? "text/plain" : "application/json",
      "user-agent": name + "/" + currentVersion
    } });
    if (!response.ok) throw Object.assign(new Error(), { status: response.status });
    return markdown ? response.text() : response.json();
  }
  async function check() {
    const manager = options.manager;
    const mode = await channel(manager).catch(() => "local-or-unmanaged");
    let preferred = "host", selectedRegistry;
    const attempts = [];
    const finish = (candidate) => {
      checked = candidate && { ...candidate, registry: selectedRegistry, preferred };
      return { channel: mode, currentVersion, attempts, status: candidate ? "available" : attempts.some((a) => a.ok) ? "latest" : "error", ...candidate };
    };
    if (mode === "managed-registry" && manager) {
      const config = await Promise.resolve().then(() => manager.registries?.()).catch(() => void 0);
      preferred = sourceOf(config?.registry ?? config?.resolved);
      const seen = /* @__PURE__ */ new Set();
      for (const override of [void 0, ...publicSources]) {
        if (override && seen.has(override)) continue;
        const src = override ?? preferred;
        seen.add(src);
        try {
          const list = await manager.listVersions(name, override ? { registry: override } : void 0);
          for (const tried of list.attempts ?? []) {
            const via = sourceOf(tried.registry ?? src);
            seen.add(via);
            if (tried.problem) attempts.push(attempt(via, reasons[tried.problem] ?? reasons.unknown));
          }
          if (list.status !== "listed" || !Array.isArray(list.versions)) {
            if (!list.attempts?.length) attempts.push(attempt(src, reasons[list.problem] ?? reasons.unknown));
            if (list.problem === "not-updatable") return finish();
            continue;
          }
          const source = sourceOf(list.registry ?? src);
          if (!override && preferred === "host" && !config && source !== "host") preferred = source;
          seen.add(source);
          attempts.push(attempt(source));
          const latest = list.versions.find((v) => v.tags?.includes("latest") && v.bundle !== false && !v.prerelease && stable(v.version));
          if (latest && semver.gt(latest.version, currentVersion)) {
            selectedRegistry = list.registry;
            return finish({
              source,
              label: labels[source],
              targetVersion: latest.version,
              compatible: !latest.incompatible,
              requirement: latest.incompatible?.requirements?.["engines.dsh"]
            });
          }
        } catch (e) {
          attempts.push(attempt(src, failure(e)));
        }
      }
      if (attempts.some((v) => v.ok)) return finish();
    }
    for (const source of [...publicSources, "github"]) {
      try {
        const gh = source === "github";
        const body = await get(gh ? github + "/latest" : source + "/" + name, 5e3);
        const v = gh ? body.tag_name?.replace(/^v/, "") : body["dist-tags"]?.latest;
        if (!stable(v) || body.prerelease || body.draft) {
          attempts.push(attempt(source, "\u6CA1\u6709\u53EF\u7528\u7684\u6B63\u5F0F\u7248"));
          continue;
        }
        if (!semver.gt(v, currentVersion)) {
          attempts.push(attempt(source));
          if (source === mirror) continue;
          return finish();
        }
        let pkg = gh ? void 0 : body.versions?.[v];
        if (!gh && !pkg) {
          attempts.push(attempt(source, "\u7F3A\u5C11\u7248\u672C\u4FE1\u606F"));
          continue;
        }
        if (gh) {
          const exact = await get(cdn + v + "/package.json", 5e3).catch(() => null);
          if (exact?.name === name && exact.version === v) pkg = exact;
        }
        const compatible = compatibility(pkg, options.runtimeVersion ?? runtime(options.profile?.installAnchor));
        const range = pkg?.engines?.dsh;
        attempts.push(attempt(source));
        return finish({ source, label: labels[source], targetVersion: v, compatible, requirement: range });
      } catch (e) {
        attempts.push(attempt(source, failure(e)));
      }
    }
    return finish();
  }
  async function notes(v) {
    demand(stable(v) && semver.gt(v, currentVersion), "\u7248\u672C\u53F7\u65E0\u6548");
    const attempts = [];
    for (const [source, url] of [["cdn", cdn + v + "/docs/CHANGELOG.md"], ["cdn", cdn + v + "/CHANGELOG.md"], ["github", github + "/tags/v" + v]]) {
      try {
        const body = await get(url, 4e3, source !== "github");
        const summary = source === "github" ? body.body?.trim().slice(0, 3e3) : releaseSection(body, v);
        if (summary) return { notes: summary, attempts: [...attempts, attempt(source)] };
        attempts.push(attempt(source, "\u6682\u65E0\u672C\u7248\u8BF4\u660E"));
      } catch (e) {
        attempts.push(attempt(source, failure(e)));
      }
    }
    return { notes: null, attempts };
  }
  function log(task, line) {
    task.logs.push(line.slice(0, 240));
    task.logs = task.logs.slice(-40);
  }
  function event(type, data) {
    const job = active();
    if (!job || job.status !== "running" || job.requestId !== data.requestId) return;
    if (type === "install-log") {
      for (const line of String(data.text ?? "").split(/[\r\n]+/).filter(Boolean).slice(-40)) {
        log(job, line.replace(/https?:\/\/\S+|(?:token|password|authorization)\s*[:=].*/gi, "\u2026"));
      }
    } else if (data.step || data.phase) {
      job.phase = data.step ?? data.phase;
      const steps = { checking: "\u68C0\u67E5\u517C\u5BB9\u6027", removing: "\u51C6\u5907\u5207\u6362", installing: "\u4E0B\u8F7D\u5B89\u88C5", restoring: "\u6062\u590D\u539F\u7248\u672C", cancelling: "\u6B63\u5728\u53D6\u6D88", applying: "\u5E94\u7528\u751F\u6548" };
      if (steps[job.phase]) log(job, steps[job.phase]);
    }
  }
  async function run(task, manager, queue, registry) {
    try {
      if (options.isWriting()) throw new Error("AI \u6B63\u5728\u5199\u5165\u4F5C\u54C1\uFF0C\u8BF7\u7B49\u5F85\u672C\u8F6E\u5B8C\u6210\u540E\u518D\u66F4\u65B0");
      await options.release();
      for (const [i, src] of queue.entries()) {
        if (task.cancelPending) {
          task.status = "cancelled";
          return;
        }
        if (options.isWriting()) throw new Error("AI \u6B63\u5728\u5199\u5165\u4F5C\u54C1\uFF0C\u8BF7\u7B49\u5F85\u672C\u8F6E\u5B8C\u6210\u540E\u518D\u66F4\u65B0");
        task.index = i;
        task.phase = "installing";
        log(task, (i ? "\u6B63\u5728\u5207\u6362\u5907\u7528\u6E90" : "\u6B63\u5728\u8FDE\u63A5") + " \xB7 " + labels[src]);
        let response;
        try {
          const requested = i === 0 && registry !== void 0 ? registry : src === "host" ? void 0 : src;
          response = await manager.updateBundle(name, task.targetVersion, { requestId: task.requestId, ...requested === void 0 ? {} : { registry: requested } });
        } catch (e) {
          const network = ["ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "network", "timeout"].includes(e?.code) || e?.name === "TimeoutError";
          response = { result: { application: "failed", packageResult: { kind: network ? "network" : e?.code ?? "unknown" } } };
          if (!network) task.retained = false;
        }
        const result = response.result ?? response;
        if (["applied", "restart-required"].includes(result.application)) {
          if (response.to && response.to !== task.targetVersion || result.version && result.version !== task.targetVersion) {
            task.retained = false;
            task.reason = "\u5BBF\u4E3B\u8FD4\u56DE\u7684\u7248\u672C\u4E0E\u76EE\u6807\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u5728 DSH \u63D2\u4EF6\u7BA1\u7406\u4E2D\u6838\u5BF9";
            task.attempts.push(attempt(src, task.reason));
            break;
          }
          delete task.reason;
          task.attempts.push(attempt(src));
          task.status = result.application;
          task.phase = "applying";
          return;
        }
        const restored = !response.restore || ["applied", "restart-required"].includes(response.restore.application);
        if (!restored) {
          task.retained = false;
          task.reason = "\u5BBF\u4E3B\u672A\u80FD\u6062\u590D\u539F\u7248\u672C\uFF0C\u8BF7\u5728 DSH \u63D2\u4EF6\u7BA1\u7406\u4E2D\u6838\u5BF9\u5B89\u88C5\u72B6\u6001";
          task.attempts.push(attempt(src, task.reason));
          break;
        }
        if (result.application === "cancelled") {
          task.status = "cancelled";
          return;
        }
        const preflight = response.step === "check" && result.error?.code === "operation-error" && result.changed === false && /timed out|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ERR_PNPM_(?:FETCH_(?:404|5\d\d)|NO_MATCHING_VERSION)|network/i.test(result.error.diagnostic ?? "");
        const kind = result.error?.code === "incompatible-version" || result.packageResult?.incompatible?.length ? "incompatible-version" : result.packageResult?.kind ?? result.error?.code;
        const blocked = ["incompatible-version", "disk-full", "permission", "build-blocked", "integrity", "unsupported-platform", "pnpm-missing"].includes(kind);
        const retry = !blocked && (preflight || result.failedAt === "registry" || ["network", "timeout", "not-found", "no-matching-version"].includes(kind));
        task.reason = reasons[kind] ?? "\u5BBF\u4E3B\u672A\u5B8C\u6210\u5B89\u88C5";
        task.attempts.push(attempt(src, task.reason));
        log(task, labels[src] + " \xB7 " + task.reason);
        if (task.cancelPending) {
          task.status = "cancelled";
          return;
        }
        if (!retry || response.step === "remove" || task.retained === false) break;
      }
      task.status = "failed";
    } catch (e) {
      task.status = "failed";
      task.reason = e instanceof Error ? e.message : "\u672A\u80FD\u51C6\u5907\u66F4\u65B0";
    } finally {
      if (task.status !== "applied") await options.resume?.().catch(() => log(task, "\u8BF7\u91CD\u542F DSH \u6062\u590D\u5916\u90E8\u8FDE\u63A5"));
    }
  }
  async function start(v) {
    const manager = options.manager;
    demand(!options.isWriting(), "AI \u6B63\u5728\u5199\u5165\u4F5C\u54C1\uFF0C\u8BF7\u7B49\u5F85\u672C\u8F6E\u5B8C\u6210\u540E\u518D\u66F4\u65B0");
    demand(manager && stable(v) && semver.gt(v, currentVersion), "\u8BF7\u5148\u68C0\u67E5\u53EF\u7528\u7684\u6B63\u5F0F\u7248\u672C");
    if (!checked) await dispatch("updates.check");
    demand(checked?.targetVersion === v, "\u8BF7\u91CD\u65B0\u68C0\u67E5\u53EF\u7528\u7684\u6B63\u5F0F\u7248\u672C");
    demand(checked.compatible, checked.compatible === null ? "\u517C\u5BB9\u6027\u5F85\u786E\u8BA4\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u7248\u672C" : "\u5F53\u524D DSH \u4E0E\u6B64\u7248\u672C\u4E0D\u517C\u5BB9\uFF0C\u8BF7\u5148\u5347\u7EA7 DSH");
    const candidate = checked;
    const { registry, preferred } = candidate;
    demand(await channel(manager) === "managed-registry", "\u4EC5\u652F\u6301\u66F4\u65B0\u7531 DSH \u6258\u7BA1\u7684 npm \u5B89\u88C5");
    demand(!options.isWriting(), "AI \u6B63\u5728\u5199\u5165\u4F5C\u54C1\uFF0C\u8BF7\u7B49\u5F85\u672C\u8F6E\u5B8C\u6210\u540E\u518D\u66F4\u65B0");
    const queue = [.../* @__PURE__ */ new Set([candidate.source, preferred, ...publicSources])].filter((s) => s === "host" || publicSources.includes(s));
    const task = { requestId: randomUUID(), targetVersion: v, sources: queue.map((s) => labels[s]), attempts: [], logs: ["\u68C0\u67E5\u517C\u5BB9\u6027"], status: "running", phase: "checking", index: 0, retained: true };
    jobs.set(profile, task);
    setTimeout(() => void run(task, manager, queue, registry), 0);
    return { started: true, ...structuredClone(task) };
  }
  async function dispatch(action, args = {}) {
    const job = active();
    if (action === "updates.check") {
      checking ??= check().finally(() => {
        checking = void 0;
      });
      return checking;
    }
    if (action === "updates.notes") return notes(args.targetVersion);
    if (action === "updates.status") return {
      currentVersion,
      job: job ? structuredClone(job) : null,
      channel: job ? "managed-registry" : await channel().catch(() => "local-or-unmanaged")
    };
    if (action === "updates.apply") {
      if (job && (job.status === "running" || job.status === "restart-required" || job.status === "applied" && job.targetVersion !== currentVersion)) return { started: false, ...structuredClone(job) };
      pending ??= start(args.targetVersion).finally(() => {
        pending = void 0;
      });
      return pending;
    }
    if (action === "updates.cancel") {
      demand(job?.status === "running" && args.requestId === job.requestId, "\u6CA1\u6709\u5BF9\u5E94\u7684\u66F4\u65B0\u4EFB\u52A1");
      const cancelling = job;
      const manager = options.manager;
      cancelling.cancelPending = true;
      if (manager?.cancelInstall) {
        try {
          const cancelled = await manager.cancelInstall(job.requestId);
          if (cancelled.status !== "cancelled") cancelling.cancelPending = false;
        } catch (error) {
          cancelling.cancelPending = false;
          throw error;
        }
      }
      return structuredClone(job);
    }
    throw new Error("\u672A\u77E5\u66F4\u65B0\u64CD\u4F5C");
  }
  return { dispatch, event };
}
export {
  createUpdates,
  releaseSection
};
