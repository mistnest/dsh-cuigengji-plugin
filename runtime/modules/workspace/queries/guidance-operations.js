import { z } from "zod";
import { defineOperations, read, write, readerQuery } from "../../../platform/tools/definition.js";
import { id } from "../../../platform/tools/query-fields.js";
const guidanceOperations = [
  ...defineOperations("guidance", [
    read("guidance.get"),
    write("guidance.set")
  ]),
  ...defineOperations("guidance", [
    readerQuery("guidance.read", "guidance", "\u6309\u5F53\u524D\u8FDE\u63A5\u7684\u6388\u6743\u8BFB\u53D6\u5916\u90E8\u5199\u4F5C\u6307\u5F15\uFF1B\u4F20 novelId \u548C section=creativeMemory \u83B7\u53D6\u6700\u65B0\u751F\u6548\u5185\u5BB9\u3002", { novelId: id.optional(), section: z.enum(["core", "project", "write", "plan", "memory", "creativeMemory", "preset", "all"]).optional() }, { loadAction: null, panel: false })
  ], "cuigengji_guidance")
];
export {
  guidanceOperations
};
