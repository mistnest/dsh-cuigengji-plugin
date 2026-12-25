import {useCallback,useEffect,useMemo,useRef,useState,type MouseEvent as ReactMouseEvent,type RefObject} from 'react';
import {
  buildChapterQuotePayload,
  formatLineRange,
  MAX_QUOTE_CHARS,
  truncateExcerpt,
  type InsertComposerQuote,
} from '../../shared/composer-quote.ts';
import {selectionOf,useMarkLayout,type Passage} from './annotation-layout.ts';
import {domOffset} from './search-editor.ts';
import {manuscriptLineAt,manuscriptLineStarts} from './lines.ts';

export type QuoteStage = 'idle' | 'pill' | 'comment';

export interface ActiveQuoteSelection {
  readonly passage: Passage;
  readonly startLine: number;
  readonly endLine: number;
  readonly lineLabel: string;
  readonly excerptPreview: string;
  readonly contextMenu: boolean;
  readonly pointer?: { readonly x: number; readonly y: number };
}

interface Options {
  editor: RefObject<HTMLTextAreaElement>;
  scroll: RefObject<HTMLDivElement>;
  content: string;
  novelTitle?: string;
  chapterTitle: string;
  active: boolean;
  disabled: boolean;
  appearance: string;
  onInsertQuote?: InsertComposerQuote;
}

function lineSpanOf(el: HTMLTextAreaElement, content: string, passage: Passage) {
  const starts = manuscriptLineStarts(el.value);
  const start = domOffset(content, passage.start);
  const end = Math.max(start, domOffset(content, passage.end) - 1);
  const startLine = manuscriptLineAt(starts, start);
  const endLine = manuscriptLineAt(starts, end);
  return { startLine, endLine, lineLabel: formatLineRange(startLine, endLine) };
}

export function useManuscriptQuote({
  editor,
  scroll,
  content,
  novelTitle,
  chapterTitle,
  active,
  disabled,
  appearance,
  onInsertQuote,
}: Options) {
  const [stage, setStage] = useState<QuoteStage>('idle');
  const [selection, setSelection] = useState<ActiveQuoteSelection | null>(null);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const overlayRef = useRef<HTMLDivElement>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    setError('');
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 2200);
  }, []);

  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);

  const dismiss = useCallback((restoreFocus = false) => {
    setStage('idle');
    setSelection(null);
    setComment('');
    setError('');
    if (restoreFocus) {
      requestAnimationFrame(() => editor.current?.focus({ preventScroll: true }));
    }
  }, [editor]);

  // Clear overlays whenever prose changes, chapter hides, or editor disables.
  useEffect(() => {
    dismiss(false);
  }, [content, active, disabled, dismiss]);

  // Close overlays on click outside.
  useEffect(() => {
    if (stage === 'idle') return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (overlayRef.current?.contains(target)) return;
      if (stage === 'pill' && editor.current?.contains(target)) return;
      dismiss(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [stage, editor, dismiss]);

  const buildSelection = useCallback((
    passage: Passage,
    contextMenu = false,
    pointer?: { x: number; y: number },
  ): ActiveQuoteSelection | null => {
    const el = editor.current;
    if (!el) return null;
    const lines = lineSpanOf(el, content, passage);
    return {
      passage,
      ...lines,
      excerptPreview: truncateExcerpt(passage.quote, 26),
      contextMenu,
      pointer,
    };
  }, [editor, content]);

  const inspect = useCallback(() => {
    const el = editor.current;
    if (!el || disabled || !active) return;
    const passage = selectionOf(el, content);
    if (!passage) {
      if (stage === 'pill') dismiss(false);
      return;
    }
    const next = buildSelection(passage, false);
    if (!next) return;
    setSelection(next);
    setComment('');
    setError('');
    setStage('pill');
  }, [editor, disabled, active, content, stage, dismiss, buildSelection]);

  const onContextMenu = useCallback((event: ReactMouseEvent<HTMLTextAreaElement>) => {
    const el = editor.current;
    if (!el || disabled || !active) return;
    const passage = selectionOf(el, content);
    if (!passage) return;
    event.preventDefault();
    const surface = el.parentElement;
    const pointer = surface
      ? {
          x: event.clientX - surface.getBoundingClientRect().left,
          y: event.clientY - surface.getBoundingClientRect().top,
        }
      : undefined;
    const next = buildSelection(passage, true, pointer);
    if (!next) return;
    setSelection(next);
    setComment('');
    setError('');
    setStage('pill');
  }, [editor, disabled, active, content, buildSelection]);

  const openComment = useCallback((passage?: Passage | null) => {
    const el = editor.current;
    if (!el || disabled || !active) return;
    const resolved = passage
      ? buildSelection(passage, false)
      : selection ?? (() => {
          const current = selectionOf(el, content);
          return current ? buildSelection(current, false) : null;
        })();
    if (!resolved) return;
    if (resolved.passage.quote.length > MAX_QUOTE_CHARS) {
      setError(`一次最多引用 ${MAX_QUOTE_CHARS.toLocaleString('zh-CN')} 个字符。`);
      return;
    }
    setSelection(resolved);
    setComment('');
    setError('');
    setStage('comment');
  }, [editor, disabled, active, selection, content, buildSelection]);

  const copySelection = useCallback(async () => {
    if (!selection) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(selection.passage.quote);
        showNotice('已复制选中正文');
      }
    } catch {
      setError('未能写入剪贴板，请使用 Ctrl+C 复制。');
    }
    dismiss(true);
  }, [selection, showNotice, dismiss]);

  const commit = useCallback(async (rawComment: string, focusComposer: boolean) => {
    if (!selection || submitting) return;
    if (selection.passage.quote.length > MAX_QUOTE_CHARS) {
      setError(`一次最多引用 ${MAX_QUOTE_CHARS.toLocaleString('zh-CN')} 个字符。`);
      return;
    }
    const trimmedComment = rawComment.trim();
    const payload = buildChapterQuotePayload({
      novelTitle,
      chapterTitle,
      quote: selection.passage.quote,
      comment: trimmedComment,
      startLine: selection.startLine,
      endLine: selection.endLine,
      focusComposer,
    });
    const endCaret = domOffset(content, selection.passage.end);
    setSubmitting(true);
    setError('');
    try {
      let result: 'inserted' | 'copied' | 'unavailable' = 'unavailable';
      if (onInsertQuote) {
        result = await onInsertQuote(payload);
      } else if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(payload.text);
          result = 'copied';
        } catch {
          result = 'unavailable';
        }
      }
      if (result === 'unavailable') {
        setError('当前无法直接塞入对话，请允许剪贴板权限或先打开 DSH 对话窗口。');
        return;
      }
      setStage('idle');
      setSelection(null);
      setComment('');
      if (result === 'inserted') {
        showNotice(trimmedComment ? '已带意见塞进对话' : '已引用到对话');
      } else {
        showNotice('已复制引用，可直接粘贴到对话');
      }
      // Keep reading flow uninterrupted when stacking commented quotes.
      if (!focusComposer) {
        const restore = () => {
          const el = editor.current;
          if (!el || !el.isConnected) return;
          el.focus({ preventScroll: true });
          try { el.setSelectionRange(endCaret, endCaret); } catch { /* Ignore */ }
        };
        restore();
        requestAnimationFrame(restore);
      }
    } finally {
      setSubmitting(false);
    }
  }, [selection, submitting, novelTitle, chapterTitle, content, onInsertQuote, showNotice, editor]);

  const markers = useMemo(
    () => (selection && stage !== 'idle' ? [{ id: 'selection', ...selection.passage }] : []),
    [selection, stage],
  );
  const marks = useMarkLayout(editor, content, markers, appearance);

  return {
    stage,
    selection,
    comment,
    setComment,
    submitting,
    notice,
    error,
    clearError: () => setError(''),
    marks,
    editor,
    scroll,
    overlayRef,
    inspect,
    onContextMenu,
    openComment,
    copySelection,
    insertDirect: () => void commit('', true),
    submitComment: () => void commit(comment, false),
    dismiss,
  };
}

export type ManuscriptQuoteController = ReturnType<typeof useManuscriptQuote>;
