class WindowPrefetch {
  cancel = new AbortController();
  values = /* @__PURE__ */ new Map();
  deadline = Date.now() + 3e3;
  timer = setTimeout(() => this.clear(), 3e3).unref();
  version;
  scope;
  current;
  constructor(scope, current) {
    this.scope = scope;
    this.current = current;
  }
  async start(dispatch) {
    const version = await this.current();
    const { sessionId, novelId, tab, libraryEpoch } = this.scope;
    if (!version || this.cancel.signal.aborted || libraryEpoch !== version.epoch) return;
    this.version = version;
    const load = async (action, args) => {
      const result = await dispatch({ sessionId, action, args: {
        ...args,
        __libraryRoot: version.root,
        __libraryEpoch: version.epoch
      } }, this.cancel.signal);
      if (!this.cancel.signal.aborted && result && typeof result === "object" && "ok" in result && result.ok === true)
        this.values.set(String(args.view ?? action), result);
    };
    await Promise.allSettled([
      load("settings.get", {}),
      load("workbench.view", { view: "library" }),
      ...tab === "chapters" && novelId ? [load("workbench.view", { view: "chapters", novelId })] : []
    ]);
  }
  async take(action, args) {
    const version = this.version;
    if (!version || !args || typeof args !== "object" || Array.isArray(args)) return;
    const input = args;
    let key;
    if (action === "settings.get" && !Object.keys(input).length) key = action;
    else if (action === "workbench.view" && input.__libraryRoot === version.root && input.__libraryEpoch === version.epoch) {
      if (input.view === "library" && Object.keys(input).length === 3) key = "library";
      else if (input.view === "chapters" && input.novelId === this.scope.novelId && Object.keys(input).length === 4) key = "chapters";
      else return;
    } else return;
    const result = this.values.get(key);
    this.values.delete(key);
    if (!result) return;
    const now = await this.current().catch(() => void 0);
    if (!now || now.root !== version.root || now.epoch !== version.epoch || now.stamp !== version.stamp || Date.now() >= this.deadline || this.cancel.signal.aborted) {
      this.clear();
      return;
    }
    return result;
  }
  clear() {
    clearTimeout(this.timer);
    this.cancel.abort();
    this.values.clear();
    this.version = void 0;
  }
}
export {
  WindowPrefetch
};
