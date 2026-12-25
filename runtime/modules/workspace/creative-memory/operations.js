import { z } from "zod";
import { defineOperations, readerQuery, write } from "../../../platform/tools/definition.js";
import { novel, query } from "../../../platform/tools/query-fields.js";
const creativeMemoryOperations = defineOperations("creativeMemory", [
  readerQuery("creativeMemory.read", "guidance", "view=effective \u83B7\u53D6\u5B8C\u6574\u751F\u6548\u8BB0\u5FC6\uFF0Clist \u5217\u51FA\u8BB0\u5FC6\uFF0Citem \u6309 itemId \u8BFB\u53D6\uFF0Cfull \u7528\u4E8E\u7EF4\u62A4\u3002\u9ED8\u8BA4\u5217\u6807\u9898\u3002query \u641C\u7D22\uFF0Csection \u8BFB\u5BF9\u5E94\u6BB5\uFF0Cfull \u8BFB\u5168\u6587\u3002\u53EF\u7528 expectedHash \u56FA\u5B9A\u7248\u672C\u3002", {
    ...novel,
    query,
    view: z.enum(["list", "item", "effective", "full"]).optional(),
    itemId: z.string().optional(),
    section: z.number().int().nonnegative().optional(),
    full: z.boolean().optional(),
    expectedHash: z.string().optional()
  }),
  write("creativeMemory.update")
], "cuigengji_context");
export {
  creativeMemoryOperations
};
