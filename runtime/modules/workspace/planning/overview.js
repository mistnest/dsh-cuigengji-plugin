async function readPlanningSnapshot(call, novelId, scope = {}) {
  let offset = 0, items = [], result, sequence;
  do {
    result = await call("planning.list", { novelId, ...scope, offset, limit: 200 });
    if (sequence !== void 0 && result.sequence !== sequence)
      throw new Error("\u8BFB\u53D6\u671F\u95F4\u89C4\u5212\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u8BD5\u3002\u5DF2\u6709\u753B\u5E03\u548C\u8349\u7A3F\u4ECD\u4FDD\u7559\u3002");
    sequence = result.sequence;
    items.push(...result.items);
    offset = result.nextOffset;
  } while (offset !== null);
  return { ...result, items };
}
async function readDecorations(call, novelId, pageId) {
  let offset = 0, items = [], sequence;
  do {
    const result = await call("planning.decorations", { novelId, pageId, offset, limit: 200 });
    if (sequence !== void 0 && sequence !== result.sequence) throw new Error("\u8BFB\u53D6\u671F\u95F4\u6279\u6CE8\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u8BD5");
    sequence = result.sequence;
    items.push(...result.items);
    offset = result.nextOffset;
  } while (offset !== null);
  return items;
}
export {
  readDecorations,
  readPlanningSnapshot
};
