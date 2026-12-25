import { z } from "zod";
import { id } from "../../../platform/tools/query-fields.js";
import { READER_MODULES } from "../../workspace/queries/reader-modules.js";
import { batchSchema, contentWrites } from "../../workspace/operations/batch-input.js";
function writesFor(reads, writable = []) {
  if (!writable.length) return [];
  const enabled = (batch) => contentWrites(batch, true, reads).filter((s) => writable.includes(s.module) && reads.includes(s.module));
  const writes = enabled(false).map(({ action, description, fields }) => ({
    action,
    description,
    input: z.strictObject({ novelId: id, requestId: id, reason: z.string().optional(), ...fields })
  }));
  const members = enabled(true);
  if (members.length) writes.push({
    action: "context.commitBatch",
    description: '\u540C\u4E00\u4F5C\u54C1\u6309\u5E8F\u5408\u5199 1\u201320 \u9879\uFF0C\u5931\u8D25\u6574\u6279\u4E0D\u4FDD\u5B58\u3002\u6BCF\u9879\u586B action\u3001args\uFF0C\u53EF\u7528 ref \u547D\u540D\u5355\u4E2A\u7ED3\u679C\uFF0C\u5728\u540E\u7EED ID \u5B57\u6BB5\u7528 {"$ref":"\u540D\u5B57"} \u5F15\u7528\u3002\u4FEE\u6539\u5DF2\u6709\u5BF9\u8C61\u9700\u5F53\u524D\u7248\u672C\uFF1B\u91CD\u8BD5\u6CBF\u7528\u540C\u4E00 requestId\u3002',
    input: batchSchema(members, true)
  });
  return writes;
}
const grantWrites = writesFor(READER_MODULES, READER_MODULES);
export {
  grantWrites,
  writesFor
};
