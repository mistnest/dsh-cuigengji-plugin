import { mkdir, realpath, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { errorInfo } from "../errors.js";
const code = (error) => errorInfo(error).code;
const fail = (code2, message) => Object.assign(Error(message), { code: code2 });
async function physicalRoot(root, allowCreate) {
  let path;
  try {
    path = await realpath(root);
  } catch (error) {
    if (code(error) !== "ENOENT") throw error;
    if (!allowCreate) throw fail("DATA_ROOT_MISSING", "\u4F5C\u54C1\u5E93\u76EE\u5F55\u4E0D\u5B58\u5728\uFF0C\u8BF7\u91CD\u65B0\u5B9A\u4F4D\u539F\u4F5C\u54C1\u5E93\u6216\u9009\u62E9\u65B0\u76EE\u5F55");
    await mkdir(root, { recursive: true, mode: 448 });
    path = await realpath(root);
  }
  const info = await stat(path, { bigint: true });
  if (!info.isDirectory() || !info.ino) throw fail("UNSUPPORTED_STORAGE", "\u65E0\u6CD5\u8BC6\u522B\u4F5C\u54C1\u5E93\u7269\u7406\u76EE\u5F55");
  const key = createHash("sha256").update(info.dev + ":" + info.ino).digest("hex");
  return { path, key, birthtimeNs: info.birthtimeNs };
}
export {
  physicalRoot
};
