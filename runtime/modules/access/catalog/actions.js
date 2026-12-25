import { actionCapability } from "./capabilities.js";
import { TOOL_ACTIONS } from "./tool-groups.js";
import { TOOL_ACTIONS as TOOL_ACTIONS2, HUMAN_ACTIONS } from "./tool-groups.js";
const isReadAction = (action) => actionCapability(action)?.effect === "read";
const changesSingleProse = (action, args) => ["chapter.restore", "chapter.delete", "chapter.replace"].includes(action) || action === "volume.delete" && args.chapterPolicy === "delete" || ["chapter.create", "chapter.update"].includes(action) && ["content", "append", "patch", "patches"].some((key) => args[key] !== void 0);
const changesProse = (action, args) => action === "context.commitBatch" ? Array.isArray(args.items) && args.items.some((item) => item?.args && changesSingleProse(item.action, item.args)) : changesSingleProse(action, args);
const MEMORY_ACTIONS = Object.freeze([...TOOL_ACTIONS.cuigengji_memory, ...TOOL_ACTIONS.cuigengji_variables, ...TOOL_ACTIONS.cuigengji_context.filter((action) => action.startsWith("preset.") || action.startsWith("creativeMemory.")), "context.get", "context.readMany", "guidance.read"]);
export {
  HUMAN_ACTIONS,
  MEMORY_ACTIONS,
  TOOL_ACTIONS2 as TOOL_ACTIONS,
  changesProse,
  isReadAction
};
