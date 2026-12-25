export interface ComposerQuoteSummary {
  readonly label: string;
  readonly title: string;
  readonly detail?: string;
  readonly body: string;
}

export interface ComposerQuotePayload {
  readonly text: string;
  readonly summary?: ComposerQuoteSummary;
  readonly focusComposer?: boolean;
}

export type ComposerQuoteResult = 'inserted' | 'copied' | 'unavailable';

export type InsertComposerQuote = (
  payload: ComposerQuotePayload,
) => Promise<ComposerQuoteResult> | ComposerQuoteResult;

export const MAX_QUOTE_CHARS = 12_000;

function compactWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function truncateExcerpt(value: string, maxChars: number): string {
  const clean = compactWhitespace(value);
  return clean.length > maxChars ? clean.slice(0, maxChars) + '…' : clean;
}

export function formatLineRange(startLine: number, endLine: number): string {
  const start = Math.max(1, Math.floor(startLine));
  const end = Math.max(start, Math.floor(endLine));
  return start === end ? `第${start}行` : `第${start}–${end}行`;
}

export function buildChapterQuotePayload(input: {
  novelTitle?: string;
  chapterTitle?: string;
  quote: string;
  comment?: string;
  startLine: number;
  endLine: number;
  focusComposer?: boolean;
}): ComposerQuotePayload {
  const rawQuote = input.quote.replace(/\r\n?/g, '\n').trim();
  const comment = (input.comment || '').replace(/\r\n?/g, '\n').trim();
  const chapter = (input.chapterTitle || '').trim() || '未命名章节';
  const shortChapter = truncateExcerpt(chapter, 16);
  const lineLabel = formatLineRange(input.startLine, input.endLine);
  const novelPrefix = (input.novelTitle || '').trim() ? `《${input.novelTitle!.trim()}》 / ` : '';
  const locationHeader = `${novelPrefix}${chapter}（${lineLabel}）`;

  if (comment) {
    const lines = [
      `[正文批注] ${locationHeader}`,
      `原文：${rawQuote}`,
      `修改意见：${comment}`,
    ];
    return {
      text: lines.join('\n'),
      summary: {
        label: `${shortChapter} · ${lineLabel}`,
        title: locationHeader,
        detail: `原文：「${truncateExcerpt(rawQuote, 120)}」`,
        body: comment,
      },
      focusComposer: input.focusComposer ?? false,
    };
  }

  const lines = [
    `[正文引用] ${locationHeader}`,
    rawQuote,
  ];
  return {
    text: lines.join('\n'),
    summary: {
      label: `${shortChapter} · ${lineLabel}`,
      title: locationHeader,
      body: `「${truncateExcerpt(rawQuote, 240)}」`,
    },
    focusComposer: input.focusComposer ?? true,
  };
}
