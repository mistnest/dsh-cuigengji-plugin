function anchor(body, start, end) {
  return {
    start,
    end,
    quote: body.slice(start, end),
    prefix: body.slice(Math.max(0, start - 48), start),
    suffix: body.slice(end, end + 48),
    anchorStatus: "attached"
  };
}
function moved(item, next, left, oldRight, delta) {
  if (item.end <= left) return item.start;
  if (item.start >= oldRight) return item.start + delta;
  let match = -1;
  for (let i = next.indexOf(item.quote); i !== -1; i = next.indexOf(item.quote, i + 1)) {
    const end = i + item.quote.length;
    const before = item.prefix.slice(-12), after = item.suffix.slice(0, 12);
    const sameLeft = before.length > 0 && next.slice(Math.max(0, i - before.length), i) === before;
    const sameRight = after.length > 0 && next.slice(end, end + after.length) === after;
    if (!sameLeft && !sameRight) continue;
    if (match !== -1) return -1;
    match = i;
  }
  return match;
}
function relocate(notes, previous, next) {
  if (!notes?.items.length || previous === next) return;
  let left = 0, right = 0;
  const len = Math.min(previous.length, next.length);
  while (left < len && previous[left] === next[left]) left++;
  while (right < len && previous[previous.length - 1 - right] === next[next.length - 1 - right]) right++;
  const overlap = Math.max(0, left + right - len);
  const safeLeft = left - overlap, safeRight = previous.length - right + overlap;
  let changed = false;
  for (const item of notes.items) {
    if (item.anchorStatus === "orphaned") continue;
    const context = item.prefix + item.quote + item.suffix;
    const duplicated = next.length > previous.length && next.indexOf(context) !== next.lastIndexOf(context) && previous.indexOf(context) === previous.lastIndexOf(context);
    const ambiguous = overlap > 0 && item.end > safeLeft && item.start < safeRight && (previous.indexOf(item.quote) !== previous.lastIndexOf(item.quote) || next.indexOf(item.quote) !== next.lastIndexOf(item.quote));
    const start = ambiguous || duplicated ? -1 : moved(item, next, safeLeft, safeRight, next.length - previous.length);
    if (start < 0 || next.slice(start, start + item.quote.length) !== item.quote) {
      item.anchorStatus = "orphaned";
      changed = true;
      continue;
    }
    const range = anchor(next, start, start + item.quote.length);
    if (start !== item.start || range.prefix !== item.prefix || range.suffix !== item.suffix) {
      Object.assign(item, range);
      changed = true;
    }
  }
  if (changed) notes.revision++;
}
export {
  anchor,
  relocate
};
