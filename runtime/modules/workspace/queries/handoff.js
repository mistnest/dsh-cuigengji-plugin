import { memoryRead, resolveEffectiveCreativeMemory } from "../creative-memory/document.js";
import { chapterCounts } from "../chapters/metadata.js";
import { orderedDirectory } from "../chapters/order.js";
const live = (values) => Object.values(values ?? {}).filter((value) => !value.deleted);
const ordered = (values) => live(values).sort((a, b) => a.order - b.order);
const excerpt = (value, limit) => typeof value === "string" && value.length > limit ? `${value.slice(0, limit)}\u2026` : typeof value === "string" ? value : "";
function createHandoff(novel, sessionBinding, { chapterLimit = 20, includeCreativeMemory = true, includeEffective = false, memoryLimit } = {}) {
  const binding = sessionBinding?.novelId === novel.id ? sessionBinding : null;
  const volumes = ordered(novel.volumes);
  const chapters = orderedDirectory(Object.values(novel.chapters ?? {}), volumes);
  const byVolume = new Map(volumes.map(({ id, title, order }) => [id, { id, title: excerpt(title, 120), order, chapterCount: 0 }]));
  let unassignedChapterCount = 0;
  for (const { volumeId } of chapters) {
    const volume = volumeId && byVolume.get(volumeId);
    if (volume) volume.chapterCount++;
    else unassignedChapterCount++;
  }
  const limit = Math.min(Number.isSafeInteger(chapterLimit) ? Math.max(chapterLimit, 0) : 20, 30);
  const indexed = chapters.slice(Math.max(chapters.length - limit, 0));
  const current = chapters.find((chapter) => chapter.id === binding?.chapterId);
  if (current && !indexed.includes(current)) indexed.unshift(current);
  const outline = includeCreativeMemory ? memoryRead(novel, {}, memoryLimit) : void 0;
  return {
    ...includeCreativeMemory && includeEffective ? { effectiveMemory: resolveEffectiveCreativeMemory(novel, void 0, memoryLimit) } : {},
    ...outline && "headings" in outline && outline.headings.length ? { creativeMemory: { headings: outline.headings.slice(0, 20).map((h) => ({ ...h, title: excerpt(h.title, 96) })), total: outline.headings.length, contentHash: outline.contentHash } } : {},
    novel: {
      id: novel.id,
      title: excerpt(novel.title, 120),
      revision: novel.revision,
      updatedAt: novel.updatedAt,
      description: excerpt(novel.description, 500)
    },
    binding: binding ? {
      scope: "library",
      chapterId: binding.chapterId,
      stage: binding.stage,
      goal: excerpt(binding.goal, 500),
      updatedAt: binding.updatedAt
    } : null,
    currentChapterStatus: current ? "available" : binding?.chapterId ? "unavailable" : "unselected",
    volumes: [...byVolume.values()].slice(0, 20),
    volumeCount: volumes.length,
    unassignedChapterCount,
    chapterCount: chapters.length,
    chapters: indexed.map((chapter) => ({
      id: chapter.id,
      title: excerpt(chapter.title, 120),
      revision: chapter.revision,
      order: chapter.order,
      volumeId: chapter.volumeId,
      volumeTitle: chapter.volumeId ? byVolume.get(chapter.volumeId)?.title ?? null : null,
      charCount: chapterCounts(chapter).charCount
    })),
    available: {
      preset: includeCreativeMemory && !Object.hasOwn(novel, "creativeMemory") && Boolean(novel.preset?.enabled),
      planning: novel.planning ? live(novel.planning.nodes).length : novel.plan ? 1 : 0,
      memory: live(novel.nodes).length
    }
  };
}
export {
  createHandoff
};
