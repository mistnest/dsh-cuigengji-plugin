import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { WindowPrefetch } from "./standalone-prefetch.js";
const imageRoot = "../../../../src/modules/author-ui/workbench/assets/";
const resources = /* @__PURE__ */ new Map([
  ["/standalone.js", "../../../../lib/standalone.js"],
  ["/icon.png", imageRoot + "plugin-icon.png"],
  ["/avatar.png", imageRoot + "avatar.png"],
  ["/haoye.png", imageRoot + "haoye.png"]
]);
const loopback = "127.0.0.1";
const secret = () => randomBytes(32).toString("hex");
const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
};
function browserCandidates() {
  if (process.platform === "win32") {
    const roots = [process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", process.env.ProgramFiles || "C:\\Program Files", process.env.LOCALAPPDATA];
    return ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"].flatMap((path) => roots.flatMap((root) => root ? [join(root, path)] : []));
  }
  if (process.platform === "darwin") return ["Microsoft Edge", "Google Chrome"].map((name) => "/Applications/" + name + ".app/Contents/MacOS/" + name);
  return ["microsoft-edge", "microsoft-edge-stable", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].map((name) => "/usr/bin/" + name);
}
async function initializeProfile(profileDir) {
  const dir = join(profileDir, "Default");
  await mkdir(dir, { recursive: true, mode: 448 });
  const preferences = {
    edge_mouse_gesture: { enabled: false },
    edge_quick_search: { show_mini_menu: false },
    edge_super_drag_drop: { enabled: false }
  };
  try {
    await writeFile(join(dir, "Preferences"), JSON.stringify(preferences), { flag: "wx", mode: 384 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}
async function launch(url, args) {
  const start = async (command, args2) => {
    const child = spawn(command, args2, { detached: true, stdio: "ignore", windowsHide: false });
    await once(child, "spawn");
    child.unref();
  };
  const installed = browserCandidates().filter(existsSync);
  for (const exe of installed) {
    try {
      await start(exe, args);
      return;
    } catch {
    }
  }
  if (installed.length) throw new Error("\u65E0\u6CD5\u542F\u52A8\u72EC\u7ACB\u6D4F\u89C8\u5668\u914D\u7F6E");
  if (process.platform === "win32") await start("rundll32.exe", ["url.dll,FileProtocolHandler", url]);
  else await start(process.platform === "darwin" ? "open" : "xdg-open", [url]);
}
function page(session) {
  const { sessionId, theme, tokens, novelId, chapterId, tab, preferences } = session.boot;
  const dark = theme === "dark";
  const boot = { sessionId, theme, tokens, windowId: session.id, ...session.fresh ? { novelId, chapterId, tab, preferences } : {} };
  session.fresh = false;
  const json = JSON.stringify(boot).replaceAll("<", "\\u003c");
  const color = (name, fallback) => {
    const value = tokens?.["--dsw-alias-" + name];
    return typeof value === "string" && /^(?:#[a-f0-9]{3,8}|rgba?\([\d.,% /]+\))$/i.test(value) ? value : fallback;
  };
  const family = tokens?.["--dsw-font-family"];
  const font = typeof family === "string" && /^[\p{L}\p{N} "'_,.-]{1,512}$/u.test(family) ? family : "system-ui,sans-serif";
  return '<!doctype html><html lang="zh-CN" data-theme="' + (dark ? "dark" : "light") + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>\u50AC\u66F4\u59EC</title><link rel="icon" href="/icon.png"><style>html,body,#root,.cuigengji{overscroll-behavior:none}html,body,#root{height:100%;margin:0}html{color-scheme:' + (dark ? "dark" : "light") + ";background:" + color("bg-base", dark ? "#151517" : "#fff") + "}.startup{display:grid;place-items:center;height:100%;font:14px/1.6 " + font + ";color:" + color("label-secondary", dark ? "#cfd3d6" : "#61666b") + "}</style></head><body" + (dark ? ' class="dark" data-ds-dark-theme' : "") + '><div id="root"><div class="startup" role="status">\u50AC\u66F4\u59EC \xB7 \u6B63\u5728\u6253\u5F00\u5DE5\u4F5C\u53F0\u2026</div></div><script id="boot" type="application/json">' + json + '</script><script defer src="/standalone.js"></script></body></html>';
}
class StandaloneWindowServer {
  dispatch;
  launcher;
  tickets = /* @__PURE__ */ new Map();
  sessions = /* @__PURE__ */ new Map();
  server;
  starting;
  closed = false;
  sweep;
  assets = /* @__PURE__ */ new Map();
  pending = /* @__PURE__ */ new Set();
  timeoutMs;
  version;
  readAsset;
  constructor(dispatch, { launcher, profileDir, timeoutMs = 1e4, version, readAsset = readFile } = {}) {
    this.timeoutMs = timeoutMs;
    this.version = version;
    this.readAsset = readAsset;
    this.dispatch = dispatch;
    const dir = resolve(profileDir ?? join(process.env.DSH_HOME || join(homedir(), ".dsh"), "cuigengji", "standalone-profile"));
    let ready;
    this.launcher = async (url) => {
      if (!launcher || profileDir) await (ready ??= initializeProfile(dir).catch((error) => {
        ready = void 0;
        throw error;
      }));
      await (launcher ?? launch)(url, [
        "--app=" + url,
        "--user-data-dir=" + dir,
        "--window-size=1280,860",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-sync",
        "--disable-features=OverscrollHistoryNavigation,msEdgeMouseGestureSupported,msEdgeMouseGesture,msEdgeMiniMenu,msEdgeSuperDragDrop"
      ]);
    };
  }
  async listen() {
    const server = createServer((req, res) => {
      for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
      this.handle(req, res).catch(() => {
        if (res.headersSent) res.destroy();
        else res.writeHead(500).end();
      });
    });
    for (let port = 38741; port <= 38751; port++) {
      if (this.closed) break;
      try {
        server.listen({ host: loopback, port: port === 38751 ? 0 : port, exclusive: true });
        await once(server, "listening");
      } catch (error) {
        if (["EADDRINUSE", "EACCES"].includes(error.code || "")) continue;
        throw error;
      }
      this.server = server;
      server.unref();
      const address = server.address();
      if (!address || typeof address === "string") break;
      this.sweep = setInterval(() => {
        const now = Date.now();
        for (const [key, t] of this.tickets) if (t.expires <= now) {
          this.tickets.delete(key);
          t.fail("\u72EC\u7ACB\u7A97\u53E3\u7968\u636E\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u8BD5");
        }
        for (const [key, s] of this.sessions) if (now - s.lastUsed > 864e5) this.sessions.delete(key);
      }, 6e4).unref();
      return "http://" + loopback + ":" + address.port;
    }
    throw new Error("\u65E0\u6CD5\u542F\u52A8\u72EC\u7ACB\u7A97\u53E3\u670D\u52A1");
  }
  asset(path) {
    const cached = this.assets.get(path);
    if (cached) return cached;
    const file = resources.get(path);
    if (!file) throw new Error("\u672A\u77E5\u7684\u72EC\u7ACB\u7A97\u53E3\u8D44\u6E90");
    const pending = this.readAsset(new URL(file, import.meta.url)).catch((error) => {
      this.assets.delete(path);
      throw error;
    });
    this.assets.set(path, pending);
    return pending;
  }
  async open(sessionId, { novelId, chapterId, tab, theme, preferences, tokens, libraryEpoch } = {}, signal) {
    if (this.closed || !sessionId.trim()) throw new Error("\u65E0\u6CD5\u6253\u5F00\u72EC\u7ACB\u7A97\u53E3");
    const origin = await (this.starting ??= this.listen().catch((error) => {
      this.starting = void 0;
      throw error;
    }));
    if (this.closed) throw new Error("\u72EC\u7ACB\u7A97\u53E3\u670D\u52A1\u5DF2\u5173\u95ED\uFF0C\u8BF7\u91CD\u8BD5");
    signal?.throwIfAborted();
    const ticket = secret(), id = randomBytes(12).toString("hex");
    const boot = { sessionId, novelId, chapterId, tab, theme, preferences, tokens, libraryEpoch };
    const prefetch = this.version && new WindowPrefetch(boot, this.version);
    let redeem, fail;
    const ready = new Promise((resolve2) => {
      redeem = resolve2;
    });
    const failure = new Promise((_, reject) => {
      fail = (message) => reject(new Error(message));
    });
    const cancel = () => fail("\u72EC\u7ACB\u7A97\u53E3\u542F\u52A8\u5DF2\u53D6\u6D88\uFF0C\u8BF7\u91CD\u8BD5");
    signal?.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(() => fail("\u7B49\u5F85\u6D4F\u89C8\u5668\u63A5\u7BA1\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5"), this.timeoutMs);
    const pending = {
      id,
      boot,
      expires: Date.now() + Math.min(6e4, this.timeoutMs),
      prefetch,
      redeem,
      fail
    };
    this.tickets.set(ticket, pending);
    this.pending.add(pending);
    try {
      for (const path of resources.keys()) void this.asset(path).catch(() => {
      });
      const launch2 = this.launcher(origin + "/open?ticket=" + ticket).catch(() => {
        throw new Error("\u672A\u80FD\u542F\u52A8\u6D4F\u89C8\u5668\uFF0C\u8BF7\u68C0\u67E5\u9ED8\u8BA4\u6D4F\u89C8\u5668\u8BBE\u7F6E\u540E\u91CD\u8BD5");
      });
      void prefetch?.start(this.dispatch).catch(() => prefetch.clear());
      await Promise.race([Promise.all([launch2, ready]), failure]);
      if (this.closed || signal?.aborted) throw new Error("\u72EC\u7ACB\u7A97\u53E3\u542F\u52A8\u5DF2\u53D6\u6D88\uFF0C\u8BF7\u91CD\u8BD5");
    } catch (error) {
      this.sessions.delete(id);
      prefetch?.clear();
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
      this.tickets.delete(ticket);
      this.pending.delete(pending);
    }
  }
  async handle(req, res) {
    const host = loopback + ":" + req.socket.localPort;
    const deny = () => res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end("\u8BF7\u4ECE DSH \u91CD\u65B0\u6253\u5F00\u72EC\u7ACB\u7A97\u53E3\u3002");
    if (this.closed || req.headers.host !== host || req.headersDistinct.host?.length !== 1) return deny();
    const path = req.url || "";
    const prefix = "cg_" + req.socket.localPort + "_";
    const ticket = req.method === "GET" && /^\/open\?ticket=([a-f0-9]{64})$/.exec(path)?.[1];
    if (ticket) {
      const pending = this.tickets.get(ticket);
      this.tickets.delete(ticket);
      if (!pending) return deny();
      if (pending.expires <= Date.now()) {
        pending.fail("\u72EC\u7ACB\u7A97\u53E3\u7968\u636E\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u8BD5");
        return deny();
      }
      const { id, boot, prefetch } = pending;
      const key = secret();
      this.sessions.set(id, { id, secret: key, boot, lastUsed: Date.now(), fresh: true, prefetch });
      res.once("finish", () => pending.redeem());
      return res.writeHead(302, { "Set-Cookie": prefix + id + "=" + key + "; HttpOnly; SameSite=Strict; Path=/", "Location": "/" }).end();
    }
    if (path.startsWith("/open")) return deny();
    const cookies = new Set(req.headers.cookie?.split(/;\s*/));
    const requested = req.headers["x-cuigengji-window"];
    let session;
    for (const s of this.sessions.values()) {
      if ((requested === void 0 || requested === s.id) && cookies.has(prefix + s.id + "=" + s.secret)) session = s;
    }
    if (!session) return deny();
    session.lastUsed = Date.now();
    const json = (value) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (req.method === "GET") {
      if (path === "/") return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page(session));
      if (path === "/health") return json({ ok: true });
      if (resources.has(path)) {
        const script = path === "/standalone.js";
        const bytes = await this.asset(path);
        return res.writeHead(200, { "Content-Type": script ? "text/javascript; charset=utf-8" : "image/png" }).end(bytes);
      }
    }
    if (req.method !== "POST" || path !== "/dispatch") return res.writeHead(404).end();
    if (req.headers.origin !== "http://" + host || req.headers["x-cuigengji-standalone"] !== "1" || req.headersDistinct["content-type"]?.length !== 1 || req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return deny();
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 64 * 1024 * 1024) return res.writeHead(413).end();
      chunks.push(chunk);
    }
    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return res.writeHead(400).end();
    }
    if (!payload || typeof payload.action !== "string") return res.writeHead(400).end();
    if (payload.action === "standalone.open") return deny();
    const prepared = requested === session.id ? await session.prefetch?.take(payload.action, payload.args) : void 0;
    if (prepared) return json(prepared);
    return json(await this.dispatch({ action: payload.action, args: payload.args, sessionId: session.boot.sessionId }, controller.signal));
  }
  async close() {
    this.closed = true;
    for (const ticket of this.pending) ticket.fail("\u72EC\u7ACB\u7A97\u53E3\u670D\u52A1\u5DF2\u5173\u95ED\uFF0C\u8BF7\u91CD\u8BD5");
    for (const session of this.sessions.values()) session.prefetch?.clear();
    this.assets.clear();
    await this.starting?.catch(() => {
    });
    clearInterval(this.sweep);
    this.sessions.clear();
    this.tickets.clear();
    const server = this.server;
    this.server = void 0;
    if (server) {
      await new Promise((resolve2) => {
        server.close(() => resolve2());
        server.closeAllConnections();
      });
    }
  }
}
export {
  StandaloneWindowServer
};
