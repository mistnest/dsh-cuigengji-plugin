const memoryTokenPresets = [2e3, 4e3, 8e3, 12e3, 16e3, 32e3, 0];
const minMemoryTokens = 500;
const maxMemoryTokens = 2e5;
const defaultMemoryPolicy = { maxTokens: 4e3 };
const memoryLimit = defaultMemoryPolicy.maxTokens;
const memoryReminder = 2e3;
function memoryReminderFor(limit = memoryLimit) {
  return limit > 0 ? Math.floor(limit / 2) : 0;
}
function memoryBudgetMessage(limit = memoryLimit) {
  return `\u8BB0\u5FC6\u8D85\u8FC7\u7EA6 ${limit.toLocaleString()} Tokens\u3002\u8BF7\u7F29\u77ED\u5185\u5BB9\u3001\u505C\u7528\u90E8\u5206\u8BB0\u5FC6\uFF0C\u6216\u5728\u300C\u8BBE\u7F6E \u2192 AI\u4E0E\u5199\u4F5C\u300D\u8C03\u9AD8\u521B\u4F5C\u8BB0\u5FC6\u4E0A\u9650\u3002`;
}
const budgetMessage = memoryBudgetMessage(memoryLimit);
function estimateTokens(text) {
  let units = 0;
  for (const c of text) units += c.charCodeAt(0) < 128 ? 1 : 3;
  return Math.ceil(units / 3);
}
function effectiveText(items, render) {
  return items.filter((i) => i.enabled).map((i) => {
    if (i.legacyTemplate && i.content.trim()) return render?.(i.content) ?? i.content;
    if (!i.title.trim()) return i.content;
    const label = i.level === 1 ? "\u300A" + i.title.trim() + "\u300B" : i.level === 3 ? "\u3008" + i.title.trim() + "\u3009" : "\u3010" + i.title.trim() + "\u3011";
    return label + (i.content.trim() ? "\n" + i.content : "");
  }).join("\n\n");
}
function markdown(items) {
  return items.filter((i) => i.enabled).map((i) => i.title.trim() ? "#".repeat(i.level ?? 2) + " " + i.title.trim() + (i.content.trim() ? "\n\n" + i.content : "") : i.content).join("\n\n");
}
function fromPreset(preset) {
  return preset.blocks.filter((b) => b.content?.trim()).map((b) => ({
    title: (b.name || b.identifier || "").replace(/[\r\n]+/g, " "),
    content: b.content,
    enabled: preset.enabled === true && b.enabled === true,
    source: { kind: "legacy-preset", identifier: b.identifier }
  }));
}
function splitMarkdown(content) {
  const result = [];
  let fence = "";
  for (const line of content.matchAll(/^.*$/gm)) {
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line[0]);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = "";
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const heading = /^ {0,3}(#{1,3})[ \t]+(\S.*?)\s*$/.exec(line[0]);
    if (!heading) continue;
    if (result.length) result[result.length - 1].end = line.index;
    else if (content.slice(0, line.index).trim()) result.push({ title: "", start: 0, end: line.index, body: 0 });
    result.push({ level: heading[1].length, title: heading[2].replace(/[ \t]+#+\s*$/, ""), start: line.index, end: content.length, body: line.index + line[0].length });
  }
  if (!result.length && content.trim()) result.push({ title: "", start: 0, end: content.length, body: 0 });
  return result.map((p) => {
    const raw = content.slice(p.start, p.end);
    const body = content.slice(p.body, p.end).replace(/^(?:\r?\n){1,2}|(?:\r?\n){1,2}$/g, "");
    return { raw, title: p.title, ...p.level ? { level: p.level } : {}, content: body.trim() ? body : "", enabled: true };
  });
}
export {
  budgetMessage,
  defaultMemoryPolicy,
  effectiveText,
  estimateTokens,
  fromPreset,
  markdown,
  maxMemoryTokens,
  memoryBudgetMessage,
  memoryLimit,
  memoryReminder,
  memoryReminderFor,
  memoryTokenPresets,
  minMemoryTokens,
  splitMarkdown
};
