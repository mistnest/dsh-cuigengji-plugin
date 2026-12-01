import { dirname, join } from "node:path";
import { unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { assertWritableHead, barrier, checksum, damaged, nextStamp, shardDigests, optionalText, phase, publish, publishHead, sharingRetry } from "./storage-head.js";
import { parseJsonFile } from "./json-file.js";
const journalPath = (root) => join(root, "runtime", "json-transaction.json");
const allowed = (path) => path === "store.json" || /^ledger\/(\d{4})\/\1-\d\d-\d\d\/store\.json$/.test(path);
function check(journal) {
  if (!journal?.files || !Object.hasOwn(journal.files, "store.json") || Object.keys(journal.files).some((p) => !allowed(p) || typeof journal.files[p] !== "string") || journal.stamp?.kind !== "json" || journal.stamp.digest !== checksum(JSON.stringify(journal.files))) throw damaged("\u8BB0\u8D26\u6216\u914D\u7F6E\u4E8B\u52A1\u6821\u9A8C\u5931\u8D25");
}
async function jsonPostImage(root, head) {
  const text = await optionalText(journalPath(root));
  if (!text) throw damaged("\u7F3A\u5C11\u6B63\u5728\u5B89\u88C5\u7684 JSON \u4E8B\u52A1");
  const journal = parseJsonFile(text, "json-transaction.json");
  check(journal);
  if (phase(head, journal.stamp) !== "installing") throw damaged("JSON \u4E8B\u52A1\u4EE3\u6B21\u4E0D\u4E00\u81F4");
  return journal.files;
}
async function finish(root, journal, head, install) {
  const state = phase(head, journal.stamp);
  if (state !== "clean") {
    if (state === "prepared") await publishHead(root, journal.stamp, "installing");
    if (install) await install();
    else for (const [path, content] of Object.entries(journal.files)) await publish(join(root, path), content);
    for (const path of Object.keys(journal.files)) {
      const pending = join(root, path.replace(/store\.json$/, "store.pending.json"));
      const removed = await unlink(pending).then(() => true, (e) => {
        if (e.code !== "ENOENT") throw e;
        return false;
      });
      if (removed) await barrier(dirname(pending));
    }
    await publishHead(root, journal.stamp, "clean");
  }
  await sharingRetry(() => unlink(journalPath(root)));
  await barrier(join(root, "runtime"));
}
async function recoverJson(root) {
  const head = await assertWritableHead(root), text = await optionalText(journalPath(root));
  if (text === null) {
    if (head?.state === "installing" || await optionalText(join(root, "transaction.pending.json")) !== null) throw damaged("\u9700\u8981\u5148\u6062\u590D\u5BF9\u5E94\u7684\u6839\u4E8B\u52A1");
    return head;
  }
  const journal = parseJsonFile(text, "json-transaction.json");
  check(journal);
  await finish(root, journal, head);
  return { ...journal.stamp, state: "clean" };
}
async function commitJson(root, files, install) {
  const head = await recoverJson(root);
  if (head) for (const path of Object.keys(files)) {
    if (await optionalText(join(root, path.replace(/store\.json$/, "store.pending.json"))) !== null) throw damaged("\u5DF2\u53D1\u5E03\u4EE3\u6B21\u4E2D\u5B58\u5728\u672A\u6807\u8BB0\u7684\u65E7\u5FEB\u7167\uFF0C\u5DF2\u4FDD\u7559\u539F\u6587\u4EF6");
  }
  const stamp = await nextStamp(root, head, randomUUID(), "json", checksum(JSON.stringify(files)), shardDigests(head, [["store.json", checksum(files["store.json"])]]));
  const journal = { stamp, files };
  check(journal);
  await publish(journalPath(root), JSON.stringify(journal));
  await finish(root, journal, head, install);
}
export {
  commitJson,
  jsonPostImage,
  recoverJson
};
