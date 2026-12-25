import { groupRows, groupMatches } from "../directory/groups.js";
import { objectBox } from "./model.js";
function folderSize(value, code = "INVALID_INPUT") {
  const result = {};
  for (const key of ["width", "height"]) {
    const v = value[key], min = key === "width" ? 280 : 176;
    if (v === void 0) continue;
    if (v !== null && (typeof v !== "number" || !Number.isFinite(v) || v < min || v > 4e3))
      throw Object.assign(new Error("\u6587\u4EF6\u5939\u5C3A\u5BF8\u8D85\u51FA\u8303\u56F4"), { code });
    result[key] = v;
  }
  return result;
}
function resizeFolder(box, dir, dx, dy, content) {
  const right = box.x + box.width, bottom = box.y + box.height;
  const x = dir.includes("w") ? Math.max(right - 4e3, Math.min(box.x + dx, right - 280, content?.x ?? Infinity)) : box.x;
  const y = dir.includes("n") ? Math.max(bottom - 4e3, Math.min(box.y + dy, bottom - 176, content?.y ?? Infinity)) : box.y;
  const r = dir.includes("e") ? Math.max(right + dx, x + 280, content ? content.x + content.width : -Infinity) : right;
  const b = dir.includes("s") ? Math.max(bottom + dy, y + 176, content ? content.y + content.height : -Infinity) : bottom;
  return { x, y, width: Math.min(4e3, Math.max(280, r - x)), height: Math.min(4e3, Math.max(176, b - y)) };
}
function folderObjects(groups, objects, positions = {}) {
  const rows = groupRows(groups), result = /* @__PURE__ */ new Map();
  for (const { group, depth } of [...rows].reverse()) {
    const descendants = objects.filter(groupMatches(groups, group.id)), children = rows.filter((row) => row.group.parentId === group.id).map((row) => result.get(row.group.id)), members = [...descendants.map((n) => n.id), ...rows.filter((row) => row.group.id !== group.id && groupMatches(groups, group.id)({ groupId: row.group.parentId })).map((row) => row.group.id)];
    const boxes = [...descendants.map((n) => objectBox(n, positions)), ...children.map((n) => objectBox(n))];
    const fallback = positions[group.id] || group.position || { x: 40 + rows.indexOf(rows.find((row) => row.group.id === group.id)) * 300, y: 60 + depth * 36 };
    const left = boxes.length ? Math.min(...boxes.map((b) => b.x)) - 24 : fallback.x;
    const top = boxes.length ? Math.min(...boxes.map((b) => b.y)) - 64 : fallback.y;
    const right = boxes.length ? Math.max(...boxes.map((b) => b.x + b.width)) + 24 : left;
    const bottom = boxes.length ? Math.max(...boxes.map((b) => b.y + b.height)) + 24 : top;
    const limits = boxes.length ? { x: left, y: top, width: right - left, height: bottom - top } : void 0;
    const live = positions[group.id];
    const width = live?.width === void 0 ? group.width : live.width;
    const height = live?.height === void 0 ? group.height : live.height;
    const manual = !live?.resetSize && width != null && height != null ? { x: fallback.x, y: fallback.y, width: Math.max(280, width), height: Math.max(176, height) } : void 0;
    const x = manual ? Math.min(left, manual.x) : left, y = manual ? Math.min(top, manual.y) : top;
    result.set(group.id, {
      id: group.id,
      revision: group.revision,
      kind: "frame",
      folder: true,
      moveContents: true,
      stage: group.stage,
      title: group.name,
      content: group.summary,
      count: descendants.length,
      position: { x, y },
      manual,
      limits,
      width: Math.max(280, right - x, manual ? manual.x + manual.width - x : 0),
      height: Math.max(176, bottom - y, manual ? manual.y + manual.height - y : 0),
      members
    });
  }
  return rows.map(({ group }) => result.get(group.id));
}
export {
  folderObjects,
  folderSize,
  resizeFolder
};
