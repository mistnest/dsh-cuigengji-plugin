import { createHash } from "node:crypto";
import { cursorKey, usageEvent } from "./events.js";
import { money, priceProvider } from "../pricing/pricing.js";
import { pricedRecord } from "./record-pricing.js";
import { summarize } from "./totals.js";
import { usageDay } from "../pricing/settings.js";
const hash = (v) => createHash("sha256").update(v).digest("hex");
function notify(meta, event) {
  if (meta.events.some((e) => e.id === event.id)) return false;
  meta.events.push(event);
  meta.events = meta.events.filter((e) => e.pending && !e.resolved || e.time > Date.now() - 7 * 864e5).slice(-300);
  return true;
}
function ledgerSource(meta, source, sessionId) {
  if (!source.startsWith("dsh:")) return source;
  const legacy = cursorKey("dsh", sessionId);
  if (!meta.cursors[legacy]) return source;
  const owners = meta.legacySessionOrigins ??= {};
  owners[legacy] ??= source;
  return owners[legacy] === source ? "dsh" : source;
}
async function foldUsage(meta, load, sessionId, events, origin, inherited, live, batchDays) {
  const source = ledgerSource(meta, origin, sessionId);
  const key = cursorKey(source, sessionId), previousCursor = meta.cursors[key], previousTitle = meta.turns?.[key]?.title;
  let cursor = previousCursor, notificationChanged = false;
  const touchedDays = /* @__PURE__ */ new Set(), summarizedInline = /* @__PURE__ */ new Set();
  for (const event of events) {
    if (event.seq < inherited) continue;
    const fold = usageEvent(source, sessionId, event, cursor);
    if (!fold) {
      if (live && foldNotification(meta, sessionId, event, source, origin)) notificationChanged = true;
      continue;
    }
    cursor = fold.cursor;
    if (fold.record && meta.settings.enabled) {
      const day = cursor.day, page = await load(day), old = page.records[fold.record.id];
      let record = fold.record;
      if (old) {
        record.time = old.time;
        if (!record.tokens && old.tokens) record = { ...record, tokens: old.tokens, partial: old.partial };
      }
      record.source = old?.source || (source === "dsh" || source.startsWith("dsh:") ? meta.sources.find((s) => s.enabled && s.template !== "codex" && !!s.provider && priceProvider(s.provider) === priceProvider(record.provider) && (!s.models?.length || s.models.includes(record.model || "")))?.id || source : source);
      record = pricedRecord(meta, record, old);
      const currency = record.reportCurrency;
      page.records[record.id] = record;
      if (!meta.days.includes(day)) meta.days.push(day);
      touchedDays.add(day);
      summarizedInline.delete(day);
      const turns = meta.turns ??= {}, turn = turns[key];
      if (!turn || turn.turn !== record.turn) turns[key] = { turn: record.turn, title: cursor.title, records: {} };
      turns[key].records[record.id] = record;
      turns[key].title = cursor.title;
      const budget = money(meta.settings.dailyBudget);
      if (live && budget > 0n && day === usageDay()) {
        const cost = Object.values(page.records).reduce((n, r) => n + (r.reportCurrency === currency && r.reportCost ? money(r.reportCost) : 0n), 0n);
        if (cost >= budget && notify(meta, { id: "budget:" + day, kind: "budget", sessionId, time: event.time || Date.now(), text: "\u4ECA\u65E5\u6A21\u578B\u4F30\u7B97\u5DF2\u8FBE\u5230\u9884\u7B97 " + meta.settings.dailyBudget + " " + currency, pending: false })) notificationChanged = true;
      }
      const selected = meta.sources.find((s) => s.id === record.source), sourceBudget = money(selected?.dailyBudget || "0");
      if (live && selected && sourceBudget > 0n && day === usageDay()) {
        meta.summaries[day] = summarize(page.records);
        summarizedInline.add(day);
        const spent = money(meta.summaries[day]?.sources?.[selected.id]?.costs?.[selected.currency] || "0");
        if (spent >= sourceBudget && notify(meta, { id: "budget:" + selected.id + ":" + day, kind: "budget", sessionId, time: event.time || Date.now(), text: selected.name + " \u4ECA\u65E5\u6A21\u578B\u4F30\u7B97\u5DF2\u8FBE\u5230\u9884\u7B97 " + selected.dailyBudget + " " + selected.currency, pending: false })) notificationChanged = true;
      }
    }
    if (live && foldNotification(meta, sessionId, event, source, origin)) notificationChanged = true;
  }
  for (const day of touchedDays) {
    if (batchDays) batchDays.add(day);
    else if (!summarizedInline.has(day)) meta.summaries[day] = summarize((await load(day)).records);
  }
  const cursorChanged = cursor !== previousCursor && JSON.stringify(cursor) !== JSON.stringify(previousCursor);
  if (cursor) {
    meta.cursors[key] = cursor;
    if (meta.turns?.[key]) meta.turns[key].title = cursor.title;
  }
  const titleChanged = meta.turns?.[key]?.title !== previousTitle;
  if (touchedDays.size) meta.days.sort();
  return { changed: !!(touchedDays.size || cursorChanged || notificationChanged), notify: !!(touchedDays.size || titleChanged || notificationChanged) };
}
function foldNotification(meta, sessionId, event, source, origin) {
  const type = event.type, d = event.data || {}, time = event.time || Date.now();
  let changed = false;
  if (type === "turn/start" || type === "user/message" || type === "approval/decided" || type === "user-questions/resolved" || type === "turn/end" && ["aborted", "error", "blocked"].includes(d.reason?.kind || d.reason)) {
    for (const e of meta.events) if (e.sessionId === sessionId && ((e.observerSource ?? "dsh") === source || e.observerSource === origin) && e.pending && (e.observerSeq === void 0 ? e.time <= time : e.observerSeq <= event.seq) && (type !== "approval/decided" || e.kind === "approval" && (!d.id || e.requestId === d.id))) {
      e.resolved = true;
      e.pending = false;
      changed = true;
    }
  }
  const kind = type === "turn/end" && (!d.reason || d.reason === "completed" || d.reason?.kind === "completed") ? "complete" : type === "approval/asked" ? "approval" : type === "user-questions/asked" ? "question" : null;
  if (kind && notify(meta, { id: hash((source === "dsh" ? "" : source + ":") + sessionId + ":" + event.seq + ":" + kind), kind, sessionId, observerSource: source, observerSeq: event.seq, time, ...kind === "approval" && typeof d.id === "string" ? { requestId: d.id } : {}, text: kind === "complete" ? "\u8FD9\u4E00\u8F6E\u5DF2\u5B8C\u6210\u3002" : kind === "approval" ? "\u6709\u4E00\u9879\u64CD\u4F5C\u7B49\u4F60\u786E\u8BA4\u3002" : "AI \u6709\u95EE\u9898\u60F3\u8BF7\u4F60\u51B3\u5B9A\u3002", pending: kind !== "complete" })) changed = true;
  return changed;
}
export {
  foldUsage,
  ledgerSource,
  notify
};
