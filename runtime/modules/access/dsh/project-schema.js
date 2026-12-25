import { QUERY_CAPABILITIES, queryInputSchema } from "../../workspace/queries/catalog.js";
const projectToolDescription = "\u7BA1\u7406\u4F5C\u54C1\u5E93\u548C\u5377\u3001\u7AE0\u3001\u6B63\u6587\u3002\u6240\u6709\u4F1A\u8BDD\u5305\u62EC DSH \u539F\u751F\u5B50 Agent \u4F7F\u7528\u540C\u4E00\u5957\u4F5C\u54C1\u9009\u62E9\u89C4\u5219\uFF1Anovel.list \u67E5\u770B\u4F5C\u54C1\uFF0Cnovel.focus {novelId} \u8BB0\u4F4F\u672C\u4F1A\u8BDD\u5F53\u524D\u4F5C\u54C1\uFF0C\u6216\u5728\u5355\u6B21\u64CD\u4F5C\u663E\u5F0F\u63D0\u4F9B novelId\uFF1B\u4E92\u4E0D\u5207\u6362\u5176\u4ED6\u4F1A\u8BDD\u7684\u7126\u70B9\u3002novel.create {title,description?,requestId} \u521B\u5EFA\u7A7A\u767D\u4F5C\u54C1\uFF0C\u4E0D\u6539\u53D8\u7126\u70B9\u3002novel.handoff \u8FD4\u56DE\u4F5C\u54C1\u7D22\u5F15\u548C\u6709\u9650\u76EE\u5F55\uFF0C\u4E0D\u542B\u6B63\u6587\u3002chapter.list \u9ED8\u8BA4\u8F7B\u91CF\u76EE\u5F55\uFF0CincludeMeta:true \u53D6\u5B8C\u6574\u5143\u6570\u636E\u3002list/search \u53EF\u7528 volumeId \u9650\u5377\uFF0Cnull \u67E5\u672A\u5206\u5377\u3002chapter.get \u6309 start/maxChars \u8BFB\u53D6\u3002chapter.history \u5217\u51FA\u4FDD\u7559\u7248\u672C\uFF0Cchapter.diff \u7528 fromRevision/toRevision \u6BD4\u8F83\u6B63\u6587\uFF0C\u9ED8\u8BA4\u4E0A\u4E00\u4FDD\u7559\u7248\u5230\u5F53\u524D\u7248\uFF0CmaxChanges 1\u2013100\uFF0C\u9ED8\u8BA4 40\u3002\u4FEE\u6539\u9700 expectedRevision\uFF0Cchapter.update \u7684 content/append/patch/patches \u81F3\u591A\u9009\u4E00\u3002patch \u7528 {oldText,newText}\uFF0Cpatches \u4F20 1\u201350 \u9879\uFF0C\u539F\u6587\u987B\u552F\u4E00\u4E14\u4E92\u4E0D\u91CD\u53E0\uFF0C\u6574\u6279\u539F\u5B50\u66FF\u6362\u3002\u5220\u9664 confirm:true\uFF1B\u975E\u7A7A\u5377\u8FD8\u9700 chapterPolicy:detach/delete\u3002annotation.list \u9ED8\u8BA4\u5217\u672A\u89E3\u51B3\u6279\u6CE8\uFF0C\u6309\u7AE0\u4F20 chapterId\u3002create/reanchor \u4F20 chapterRevision\u3001start/end\uFF08UTF-16 \u5DE6\u95ED\u53F3\u5F00\uFF09\u3001quote\u3002\u5199\u6279\u6CE8\u6216\u56DE\u590D\u7528 content\uFF0C\u4FEE\u6539\u3001\u56DE\u590D\u3001\u89E3\u51B3\u3001\u91CD\u65B0\u5B9A\u4F4D\u3001\u5220\u9664\u548C\u6062\u590D\u4F20 chapterId\u3001annotationId\u3001\u6279\u6CE8 expectedRevision\u3002resolve \u4F20 resolved:false \u53EF\u91CD\u5F00\u3002";
function dshSchema(input) {
  if (input.anyOf) return { oneOf: input.anyOf.map(dshSchema) };
  const output = {};
  for (const key of ["type", "description", "enum", "const"]) if (input[key] !== void 0) output[key] = input[key];
  if (input.properties) {
    output.properties = Object.fromEntries(Object.entries(input.properties).map(([key, value]) => [key, { ...dshSchema(value), ...input.required?.includes(key) ? { required: true } : {} }]));
    output.additionalProperties = input.additionalProperties === true;
  }
  if (input.items) output.items = dshSchema(input.items);
  return output;
}
function projectArgsSchema() {
  const properties = Object.fromEntries(Object.entries(Object.assign({}, ...QUERY_CAPABILITIES.filter((query) => query.tool === "cuigengji_project").map((query) => queryInputSchema(query).properties))).map(([key, value]) => [key, dshSchema(value)]));
  const replacement = { type: "object", properties: { oldText: { type: "string", required: true }, newText: { type: "string", required: true } }, additionalProperties: false };
  return { type: "object", additionalProperties: true, properties: { ...properties, chapterRevision: { type: "integer" }, end: { type: "integer" }, quote: { type: "string" }, resolved: { type: "boolean" }, title: { type: "string" }, description: { type: "string" }, volumeId: { oneOf: [{ type: "string" }, { type: "null" }] }, chapterId: { type: "string" }, order: { type: "number" }, content: { type: "string" }, append: { type: "string" }, patch: replacement, patches: { type: "array", items: replacement }, expectedRevision: { type: "integer" }, targetRevision: { type: "integer" }, requestId: { type: "string" }, confirm: { type: "boolean" }, chapterPolicy: { type: "string", enum: ["detach", "delete"] }, includeContent: { type: "boolean" }, revision: { type: "integer" }, reason: { type: "string" } } };
}
export {
  projectArgsSchema,
  projectToolDescription
};
