import React, {useEffect, useRef} from 'react';
import type {ManuscriptQuoteController} from './useManuscriptQuote.ts';

function QuoteMarkIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.8 3.2L3.2 3.8C2.4 4.3 1.9 5 1.6 5.9H3V9.3H0V7.1C0 5.3 0.9 3.6 2.4 2.6L2.8 3.2ZM7.5 3.2L7.9 3.8C7.1 4.3 6.6 5 6.3 5.9H7.7V9.3H4.7V7.1C4.7 5.3 5.6 3.6 7.1 2.6L7.5 3.2Z"
        transform="translate(4 2)"
        fill="currentColor"
      />
    </svg>
  );
}

function CommentPenIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M11.6 2.2a1.5 1.5 0 0 1 2.1 2.1L6.2 11.8l-3 .9.9-3 7.5-7.5Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ManuscriptQuoteOverlay({
  quote: q,
  chapterTitle,
}: {
  quote: ManuscriptQuoteController;
  chapterTitle: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const mark = q.marks[0];

  useEffect(() => {
    if (q.stage === 'comment') {
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    }
  }, [q.stage, q.selection?.passage.start, q.selection?.passage.end]);

  if (q.stage === 'idle' || !q.selection) return null;

  const firstBox = mark?.boxes[0];
  const lastBox = mark?.boxes.at(-1);
  const scroll = q.scroll.current;
  const surface = q.editor.current?.parentElement;
  const surfaceWidth = surface?.clientWidth || 420;
  const surfaceTop = surface?.getBoundingClientRect().top ?? 0;
  const viewportBottom = scroll?.getBoundingClientRect().bottom ?? window.innerHeight;

  const anchorX = q.selection.contextMenu && q.selection.pointer
    ? q.selection.pointer.x
    : lastBox
      ? lastBox.left + lastBox.width / 2
      : surfaceWidth / 2;

  const belowTop = q.selection.contextMenu && q.selection.pointer
    ? q.selection.pointer.y + 8
    : lastBox
      ? lastBox.top + lastBox.height + 8
      : 48;

  const aboveAnchor = firstBox ? firstBox.top : belowTop;

  const estimatedHeight = q.stage === 'comment' ? 96 : 44;
  const fitsBelow = surfaceTop + belowTop + estimatedHeight < viewportBottom - 8;
  const top = fitsBelow ? belowTop : Math.max(6, aboveAnchor - estimatedHeight - 6);

  const boxWidth = q.stage === 'comment'
    ? Math.min(400, Math.max(240, surfaceWidth - 16))
    : Math.min(q.selection.contextMenu ? 264 : 212, Math.max(196, surfaceWidth - 16));
  const half = boxWidth / 2;
  const left = Math.max(half + 8, Math.min(surfaceWidth - half - 8, anchorX));

  const shortChapter = (chapterTitle || '').trim().slice(0, 14) || '当前章节';

  return (
    <>
      {q.stage === 'comment' && mark && (
        <div className="passage-marks" aria-hidden="true">
          {mark.boxes.map((box, index) => (
            <i key={index} style={box} data-active="true" data-mark="selection" />
          ))}
        </div>
      )}

      <div
        ref={q.overlayRef}
        className="quote-float"
        data-stage={q.stage}
        style={{ left: `${left}px`, top: `${top}px` }}
      >
        {q.stage === 'pill' && (
          <div
            className="quote-pill"
            role="toolbar"
            aria-label="引用选中正文"
            onMouseDown={e => e.preventDefault()}
          >
            <button
              type="button"
              className="quote-pill-btn"
              disabled={q.submitting}
              onClick={q.insertDirect}
              title="直接把选中正文塞进对话输入框"
            >
              <QuoteMarkIcon />
              <span>引用到对话</span>
            </button>
            <span className="quote-pill-sep" aria-hidden="true" />
            <button
              type="button"
              className="quote-pill-btn is-accent"
              disabled={q.submitting}
              onClick={() => q.openComment()}
              title="写一句意见并塞进对话 · Ctrl+Alt+M"
            >
              <CommentPenIcon />
              <span>带意见塞入</span>
            </button>
            {q.selection.contextMenu && (
              <>
                <span className="quote-pill-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="quote-pill-btn is-muted"
                  disabled={q.submitting}
                  onClick={() => void q.copySelection()}
                >
                  复制
                </button>
              </>
            )}
          </div>
        )}

        {q.stage === 'comment' && (
          <div
            className="quote-inline-box"
            role="dialog"
            aria-label="带意见塞入对话"
            style={{ width: `${boxWidth}px` }}
          >
            <div className="quote-inline-head">
              <div className="quote-inline-anchor">
                <span className="quote-inline-loc">
                  {shortChapter} · {q.selection.lineLabel}
                </span>
                <span className="quote-inline-excerpt">“{q.selection.excerptPreview}”</span>
              </div>
              <button
                type="button"
                className="quote-inline-close"
                aria-label="取消"
                disabled={q.submitting}
                onClick={() => q.dismiss(true)}
              >
                ×
              </button>
            </div>
            <form
              className="quote-inline-form"
              onSubmit={e => {
                e.preventDefault();
                q.submitComment();
              }}
            >
              <input
                ref={inputRef}
                type="text"
                aria-label="修改意见"
                maxLength={2000}
                disabled={q.submitting}
                value={q.comment}
                placeholder="写一句意见，回车塞进对话…"
                onChange={e => q.setComment(e.target.value)}
                onKeyDown={e => {
                  e.stopPropagation();
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    q.dismiss(true);
                  }
                }}
              />
              <button
                type="submit"
                className="quote-inline-submit"
                disabled={q.submitting}
              >
                {q.submitting ? '塞入中…' : '塞入 ↵'}
              </button>
            </form>
            {q.error && <p className="quote-inline-error" role="alert">{q.error}</p>}
          </div>
        )}
      </div>
    </>
  );
}
