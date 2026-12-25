import { jsonSchema, nativeValueSchema } from "./schema-format.js";
const readItemsSchema = {
  type: "array",
  minItems: 1,
  maxItems: 12,
  description: "\u540C\u4E00\u4F5C\u54C1\u4E2D\u5DF2\u77E5\u7684\u8D44\u6599 ID\uFF0C\u6309\u586B\u5199\u987A\u5E8F\u8FD4\u56DE\u539F\u6587\u7247\u6BB5\u3002",
  items: { type: "object", additionalProperties: false, required: ["kind", "id"], properties: {
    kind: { type: "string", enum: ["chapter", "setting", "planning"] },
    id: { type: "string" },
    start: { type: "integer", minimum: 0 },
    maxChars: { type: "integer", minimum: 1, maximum: 48e3 },
    expectedRevision: { type: "integer", minimum: 1 }
  } }
};
const presetToolDescription = "binding.get \u67E5\u770B\u672C\u4F1A\u8BDD\u5F53\u524D\u4F5C\u54C1\u3002\u521B\u4F5C\u8BB0\u5FC6\u81EA\u52A8\u63D0\u4F9B\uFF0CcreativeMemory.read view=effective \u83B7\u53D6\u751F\u6548\u6B63\u6587\uFF0Clist \u5217\u8BB0\u5FC6\uFF0Citem \u6309 itemId \u8BFB\u5355\u6761\uFF0Cfull \u4F9B\u7EF4\u62A4\u3002\u9ED8\u8BA4\u5217\u6807\u9898\uFF0Cquery \u641C\u7D22\uFF0Csection \u8BFB\u4E00\u6BB5\uFF0Cfull:true \u8BFB\u5168\u6587\u3002creativeMemory.update \u4EC5\u6309\u4F5C\u8005\u660E\u786E\u8981\u6C42\u7EF4\u62A4\uFF0C\u5E26 expectedRevision\u3001expectedHash\u3001requestId\u3001reason\u3002operations \u7528 op:create/update/patch/move\u3001itemId\u3001title\u3001level\uFF081\u20133\uFF0C\u9ED8\u8BA4 2\uFF09\u3001content\u3001before\uFF0C\u5220\u9664\u548C\u542F\u505C\u7531\u4F5C\u8005\u786E\u8BA4\u3002preset.* \u4F9B\u65E7\u683C\u5F0F\u517C\u5BB9\u3002\u4F5C\u8005\u8981\u6C42\u5BFC\u5165/\u4FEE\u6539\u9884\u8BBE\u65F6\uFF1Apreset.get {identifier?} \u8BFB\u6700\u65B0\u4FDD\u5B58\u7684\u53EF\u7F16\u8F91\u7ED3\u6784\u548C revision\uFF08\u542B\u505C\u7528\u6761\u76EE\uFF0C\u65E0\u5BFC\u5165\u539F\u4EF6\uFF09\uFF1Bpreset.preview {input,fileName?,orderId?} \u53EA\u9884\u89C8\uFF1Bpreset.import {input,policy:append/replace,expectedRevision,requestId,fileName?,orderId?,enabled?} \u5BFC\u5165\u76EE\u6807\u4F5C\u54C1\u9884\u8BBE\uFF0C\u8FFD\u52A0\u4FDD\u7559\u539F\u5F00\u5173\uFF0C\u9996\u6B21\u5BFC\u5165\u6216\u66FF\u6362\u9ED8\u8BA4\u505C\u7528\uFF1Bpreset.update {expectedRevision,requestId,name?,enabled?,operations?} \u4FEE\u6539\uFF0Coperations \u7528 op:create/update/delete/move\u3001identifier \u5B9A\u4F4D\u6761\u76EE\uFF0Cupdate \u7684 content/patch:{oldText,newText} \u4E8C\u9009\u4E00\uFF0Cmove \u7684 before \u4E3A\u76EE\u6807\u6807\u8BC6\u6216 null\uFF08\u672B\u5C3E\uFF09\u3002\u4FDD\u7559\u5176\u4ED6\u6761\u76EE\u548C\u5143\u6570\u636E\uFF0C\u51B2\u7A81\u91CD\u8BFB\u3002\u4E34\u65F6\u5199\u6CD5\u4E0D\u81EA\u52A8\u4FDD\u5B58\u4E3A\u9884\u8BBE\u3002\u5DF2\u77E5\u591A\u6761\u8D44\u6599 ID \u65F6\uFF0Ccontext.readMany {novelId,items:[{kind,id}]} \u5408\u8BFB\u7AE0\u8282\u3001\u8BBE\u5B9A\u4E0E\u89C4\u5212\uFF1B\u9010\u9879\u8FD4\u56DE\u539F\u6587\u3001\u72B6\u6001\u548C\u7248\u672C\u3002context.get \u6309\u9700\u8BFB\u53D6\u6B63\u6587\u53C2\u8003\u3002context.commitBatch {novelId,requestId,items:[{action,ref?,args}]} \u6309\u5E8F\u539F\u5B50\u5408\u5199\u6B63\u6587\u3001\u8BBE\u5B9A\u3001\u89C4\u5212\u3001\u521B\u4F5C\u8BB0\u5FC6\u548C\u6279\u6CE8\u3002\u5B50\u9879\u4E0D\u4F20\u4F5C\u54C1\u548C\u8BF7\u6C42 ID\uFF0C\u5DF2\u6709\u5BF9\u8C61\u5148\u8BFB\u7248\u672C\uFF0C\u540E\u9879\u53EF\u7528 {$ref:\u524D\u9879\u5F15\u7528\u540D} \u4EE3\u66FF ID\u3002";
function nativeReadProperties() {
  return nativeValueSchema(readItemsSchema.items.properties);
}
const presetArgsSchema = { type: "object", additionalProperties: true, properties: {
  items: {
    type: "array",
    description: "readMany \u4F7F\u7528 {kind,id,start?,maxChars?,expectedRevision?}\u3002commitBatch \u7528 {action,ref?,args}\uFF0C\u6700\u591A20\u9879\u3002",
    items: { type: "object", additionalProperties: false, properties: { ...nativeReadProperties(), action: { type: "string" }, ref: { type: "string" }, args: { type: "json" } } }
  },
  novelId: { type: "string", description: "\u76EE\u6807\u4F5C\u54C1\uFF1B\u7701\u7565\u4F7F\u7528\u672C\u4F1A\u8BDD\u5F53\u524D\u4F5C\u54C1" },
  view: { type: "string", enum: ["list", "item", "effective", "full"] },
  itemId: { type: "string" },
  query: { type: "string" },
  section: { type: "integer" },
  full: { type: "boolean" },
  expectedHash: { type: "string", description: "\u8BFB\u53D6\u65F6\u7684 contentHash" },
  content: { type: "string", description: "\u6574\u4EFD Markdown\uFF0C\u7A7A\u6587\u672C\u6E05\u7A7A" },
  append: { type: "string", description: "\u65B0\u589E Markdown \u6BB5\u843D" },
  patch: { type: "object", additionalProperties: false, properties: { oldText: { type: "string" }, newText: { type: "string" } } },
  identifier: { type: "string", description: "preset.get \u53EF\u6307\u5B9A\u5355\u6761\u6807\u8BC6\uFF0C\u8FD4\u56DE\u8BE5\u6761\u539F\u6587\u53CA\u6574\u5957 revision\uFF1B\u7701\u7565\u8FD4\u56DE\u53EF\u7F16\u8F91\u7ED3\u6784\uFF08\u542B\u505C\u7528\u6761\u76EE\uFF09" },
  input: { type: "json", description: "preset.preview/import \u7684\u539F\u59CB JSON \u5BF9\u8C61\u6216\u6587\u4EF6\u6587\u672C\uFF1B\u76F4\u63A5\u4F20\u5185\u5BB9\uFF0C\u4E0D\u4F20\u5B58\u50A8\u8DEF\u5F84" },
  fileName: { type: "string", description: "\u8F93\u5165\u662F\u6587\u4EF6\u6587\u672C\u65F6\u63D0\u4F9B\u539F\u6587\u4EF6\u540D\uFF1B.txt/.md \u59CB\u7EC8\u4F5C\u4E3A\u63D0\u793A\u8BCD\uFF0C\u4E0D\u62C6\u6210\u7AE0\u8282" },
  orderId: { type: "string", description: "\u5BFC\u5165\u591A\u4E2A\u6392\u5217\u65B9\u6848\u65F6\u9009\u62E9\u5176 character_id" },
  sourceNovelId: { type: "string", description: "\u4ECE\u591A\u90E8\u4F5C\u54C1\u7684\u5907\u4EFD\u63D0\u53D6\u9884\u8BBE\u65F6\u9009\u62E9\u6765\u6E90\u4F5C\u54C1\uFF1BnovelId \u4ECD\u662F\u5199\u5165\u76EE\u6807" },
  policy: { type: "string", enum: ["append", "replace"], description: "preset.import \u5FC5\u987B\u660E\u786E\uFF1Aappend \u8FFD\u52A0\uFF0Creplace \u66FF\u6362" },
  expectedRevision: { type: "integer", description: "\u8BFB\u53D6\u521B\u4F5C\u8BB0\u5FC6\u6216\u65E7\u9884\u8BBE\u65F6\u8FD4\u56DE\u7684 revision\u3002\u51B2\u7A81\u540E\u91CD\u8BFB\u5408\u5E76" },
  name: { type: "string", description: "preset.update \u4FEE\u6539\u6574\u5957\u9884\u8BBE\u540D\u79F0\uFF1B\u6761\u76EE\u540D\u79F0\u653E operations \u5185" },
  enabled: { type: "boolean", description: "\u6574\u5957\u9884\u8BBE\u542F\u505C\u3002\u7701\u7565\u65F6\uFF0C\u8FFD\u52A0\u4E0E\u4FEE\u6539\u4FDD\u7559\u539F\u5F00\u5173\uFF0C\u9996\u6B21\u5BFC\u5165\u6216\u66FF\u6362\u9ED8\u8BA4\u505C\u7528" },
  operations: { type: "array", description: "creativeMemory.update \u7528 itemId \u64CD\u4F5C\u4E00\u6761\u8BB0\u5FC6\uFF0Cpreset.update \u7528 identifier \u64CD\u4F5C\u65E7\u7248\u9884\u8BBE\u3002\u4EC5\u6309\u4F5C\u8005\u660E\u786E\u8981\u6C42\u63D0\u4EA4", items: {
    type: "object",
    additionalProperties: false,
    properties: {
      op: { type: "string", enum: ["create", "update", "patch", "setEnabled", "delete", "move"] },
      itemId: { type: "string" },
      title: { type: "string" },
      level: { type: "integer", enum: [1, 2, 3] },
      expectedItemRevision: { type: "integer" },
      identifier: { type: "string", description: "\u8BFB\u53D6\u5230\u7684\u6761\u76EE\u6807\u8BC6\uFF1Bcreate \u53EF\u7701\u7565\u7531\u5DE5\u5177\u751F\u6210" },
      name: { type: "string" },
      content: { type: "string", description: "\u6761\u76EE\u5B8C\u6574\u539F\u6587\uFF1B\u5C40\u90E8\u4FEE\u6539\u53EF\u4F7F\u7528 patch" },
      enabled: { type: "boolean" },
      before: { oneOf: [{ type: "string" }, { type: "null" }], description: "create/move \u63D2\u5230\u8BE5\u6761\u76EE\u524D\uFF0Cnull \u4E3A\u672B\u5C3E\uFF1Bmove \u5FC5\u586B" },
      patch: { type: "object", additionalProperties: false, properties: { oldText: { type: "string" }, newText: { type: "string" } }, description: "\u552F\u4E00\u539F\u6587\u66FF\u6362\uFF1BnewText \u4E3A\u7A7A\u5220\u9664\u8BE5\u6BB5" }
    }
  } },
  requestId: { type: "string", description: "\u5199\u5165\u7684\u552F\u4E00\u8BF7\u6C42\u6807\u8BC6\uFF1B\u4EC5\u539F\u6837\u91CD\u8BD5\u590D\u7528" },
  reason: { type: "string" },
  chapterId: { type: "string" },
  chapterRevision: { type: "integer" },
  position: { type: "string", enum: ["start", "end"] },
  includeChapters: { type: "boolean" },
  nodeIds: { type: "array", items: { type: "string" } },
  povNodeId: { type: "string" }
} };
const presetJsonSchema = jsonSchema({ ...presetArgsSchema, properties: { ...presetArgsSchema.properties, items: readItemsSchema } });
const presetActionDescription = (action) => ({
  "creativeMemory.read": "\u9ED8\u8BA4\u5217\u51FA\u672C\u4E66\u521B\u4F5C\u8BB0\u5FC6\u7684\u6807\u9898\uFF1Bquery \u641C\u7D22\u3001section \u8BFB\u5BF9\u5E94\u6BB5\uFF0Cfull:true \u8BFB\u5168\u6587\uFF0CexpectedHash \u53EF\u56FA\u5B9A\u7248\u672C\u3002",
  "context.readMany": "\u540C\u4E00\u4F5C\u54C1\u5185\u5408\u8BFB\u5DF2\u77E5\u7AE0\u8282\u3001\u8BBE\u5B9A\u548C\u89C4\u5212\uFF1Bitems:[{kind,id,start?,maxChars?,expectedRevision?}]\u3002\u9010\u9879\u6838\u5BF9 ok\u3001revision\u3001status\uFF1BnextStart \u975E\u7A7A\u65F6\u5E26\u7248\u672C\u7EED\u8BFB\u3002",
  "creativeMemory.update": "\u4EC5\u6309\u4F5C\u8005\u660E\u786E\u8981\u6C42\u7EF4\u62A4\uFF0C\u5E26 expectedRevision\u3001expectedHash\u3001requestId\u3001reason\uFF0C\u4F7F\u7528 operations \u548C itemId\u3002",
  "preset.get": "\u7EF4\u62A4\u9884\u8BBE\u524D\u8BFB\u53D6\u53EF\u7F16\u8F91\u7ED3\u6784\u53CA revision\uFF0C\u542B\u505C\u7528\u6761\u76EE\uFF1Bidentifier \u53EF\u53EA\u53D6\u4E00\u6761\u3002\u4E0D\u8FD4\u56DE\u5BFC\u5165\u539F\u4EF6\u3002\u521B\u4F5C\u8BB0\u5FC6\u53E6\u7528 creativeMemory.read\u3002",
  "preset.read": "\u8BFB\u53D6\u672C\u4F1A\u8BDD\u9996\u6B21\u63A5\u624B\u76EE\u6807\u4F5C\u54C1\u65F6\u4F7F\u7528\u7684\u6709\u6548\u9884\u8BBE\u3002\u7EF4\u62A4\u6700\u65B0\u9884\u8BBE\u7528 preset.get\u3002",
  "preset.preview": "\u9884\u89C8\u63D0\u793A\u8BCD\u5BFC\u5165\u5E76\u8FD4\u56DE\u76EE\u6807\u9884\u8BBE revision\uFF1B\u4E0D\u4FDD\u5B58\u3002input \u662F JSON \u5BF9\u8C61\u6216\u6587\u4EF6\u6587\u672C\uFF0CTXT/Markdown \u63D0\u4F9B fileName\u3002",
  "preset.import": "\u6309\u4F5C\u8005\u8981\u6C42\u5BFC\u5165\u76EE\u6807\u4F5C\u54C1\u9884\u8BBE\uFF1Ainput\u3001policy:append/replace\u3001expectedRevision\u3001requestId\uFF1B\u53EF\u5E26 fileName/orderId/enabled\u3002\u8FFD\u52A0\u4FDD\u7559\u539F\u5F00\u5173\uFF0C\u9996\u6B21\u5BFC\u5165\u6216\u66FF\u6362\u9ED8\u8BA4\u505C\u7528\u3002",
  "preset.update": "\u6309\u4F5C\u8005\u8981\u6C42\u7EF4\u62A4\u9884\u8BBE\uFF1AexpectedRevision\u3001requestId\uFF0C\u9876\u5C42 name/enabled\uFF1Boperations \u7684 create/update/delete/move \u7BA1\u6761\u76EE\uFF0C\u7528 identifier \u5B9A\u4F4D\u3002\u4FDD\u7559\u672A\u6D89\u53CA\u6761\u76EE\u548C\u539F\u5BFC\u5165\u5143\u6570\u636E\uFF1B\u6B63\u5E38\u5199\u4F5C\u7684\u4E34\u65F6\u8981\u6C42\u4E0D\u81EA\u52A8\u4FDD\u5B58\u4E3A\u9884\u8BBE\u3002"
})[action] || action;
export {
  presetActionDescription,
  presetArgsSchema,
  presetJsonSchema,
  presetToolDescription,
  readItemsSchema
};
