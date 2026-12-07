import { useEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import FileDrop from './FileDrop';
import ErrorText from './ui/ErrorText';
import { isPdf, reorderPdf, renderPageThumbnails } from '~/lib/pdfTools';
import { movePage, removePage } from '~/lib/pageOrder';
import { formatBytes } from '~/lib/format';

type Phase = 'idle' | 'editing' | 'saving' | 'done' | 'error';

/** Thumbnail width in CSS px (rendered at 2× for sharp retina tiles). */
const THUMB_CSS_PX = 120;

/**
 * Reorder or delete the pages of one PDF. Pages show as thumbnails; move them
 * with drag-and-drop (desktop) or the ← → buttons (touch and keyboard), drop
 * pages with ×, then save. Everything runs in this tab.
 */
export default function ReorderPdfConverter() {
  const [phase, setPhase] = useState<Phase>('idle');
  const [file, setFile] = useState<File | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [order, setOrder] = useState<number[]>([]);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ url: string; name: string; size: number } | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [announce, setAnnounce] = useState('');
  const thumbUrls = useRef<string[]>([]);
  const resultUrl = useRef<string | null>(null);
  /** Bumped by every new file, reset and unmount: stale async work checks it and bows out. */
  const loadId = useRef(0);
  const listRef = useRef<HTMLOListElement>(null);
  /** After a removal, which tile's × button should take focus (keyboard users). */
  const focusRemoveAt = useRef<number | null>(null);

  const revokeAll = () => {
    thumbUrls.current.forEach((u) => URL.revokeObjectURL(u));
    thumbUrls.current = [];
    if (resultUrl.current) URL.revokeObjectURL(resultUrl.current);
    resultUrl.current = null;
  };
  // Free object URLs when the component goes away, and stop late thumbnails
  // from re-adding any.
  useEffect(
    () => () => {
      loadId.current++;
      revokeAll();
    },
    [],
  );

  useEffect(() => {
    const at = focusRemoveAt.current;
    if (at === null) return;
    focusRemoveAt.current = null;
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-remove]');
    buttons?.[Math.min(at, buttons.length - 1)]?.focus();
  }, [order]);

  const clearResult = () => {
    if (resultUrl.current) URL.revokeObjectURL(resultUrl.current);
    resultUrl.current = null;
    setResult(null);
    setError('');
    setPhase((p) => (p === 'done' || p === 'error' ? 'editing' : p));
  };

  const reset = () => {
    loadId.current++;
    revokeAll();
    setPhase('idle');
    setFile(null);
    setPageCount(0);
    setOrder([]);
    setThumbs({});
    setResult(null);
    setError('');
  };

  const load = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    reset();
    const id = ++loadId.current;
    if (!(await isPdf(f))) {
      if (id !== loadId.current) return; // a newer file was picked meanwhile
      setError(`${f.name} isn’t a PDF. Choose a PDF to reorder.`);
      setPhase('error');
      return;
    }
    if (id !== loadId.current) return;
    setFile(f);
    setPhase('editing');
    try {
      const { PDFDocument } = await import('pdf-lib');
      const count = (await PDFDocument.load(await f.arrayBuffer())).getPageCount();
      if (id !== loadId.current) return;
      setPageCount(count);
      setOrder(Array.from({ length: count }, (_, i) => i));
      await renderPageThumbnails(f, THUMB_CSS_PX * 2, (index, url) => {
        if (id !== loadId.current) {
          URL.revokeObjectURL(url);
          return false; // another file, reset or unmount: stop rendering this one
        }
        thumbUrls.current.push(url);
        setThumbs((t) => ({ ...t, [index]: url }));
        return true;
      });
    } catch (e) {
      if (id !== loadId.current) return;
      setFile(null);
      setError(
        e instanceof Error && /encrypt/i.test(e.message)
          ? 'This PDF is password-protected. Remove the password first, then try again.'
          : 'Couldn’t read this PDF. It may be damaged.',
      );
      setPhase('error');
    }
  };

  const saving = phase === 'saving';

  // Announcements name the page and position so repeated actions are never
  // the same string (an unchanged live region is not re-read).
  const move = (from: number, to: number) => {
    if (saving || to < 0 || to >= order.length || from === to) return;
    setOrder((o) => movePage(o, from, to));
    clearResult();
    setAnnounce(`Original page ${order[from] + 1} moved to position ${to + 1} of ${order.length}.`);
  };
  const drop = (at: number) => {
    if (saving || order.length <= 1) return;
    focusRemoveAt.current = at;
    setOrder((o) => removePage(o, at));
    clearResult();
    setAnnounce(`Original page ${order[at] + 1} removed. ${order.length - 1} pages left.`);
  };

  const onDragStart = (i: number) => (e: DragEvent) => {
    setDragFrom(i);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(i)); // Firefox won't start a drag without data
  };
  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };
  const onDropOn = (i: number) => (e: DragEvent) => {
    e.preventDefault();
    if (dragFrom !== null) move(dragFrom, i);
    setDragFrom(null);
  };

  // Edit controls are disabled while saving, so `order` can't change under us;
  // the loadId check covers "Choose another", a new file and unmount.
  const save = async () => {
    if (!file || saving) return;
    const id = loadId.current;
    setPhase('saving');
    try {
      const blob = await reorderPdf(file, order);
      if (id !== loadId.current) return;
      if (resultUrl.current) URL.revokeObjectURL(resultUrl.current);
      const url = URL.createObjectURL(blob);
      resultUrl.current = url;
      const stem = file.name.replace(/\.pdf$/i, '');
      setResult({ url, name: `${stem}-reordered.pdf`, size: blob.size });
      setPhase('done');
    } catch {
      if (id !== loadId.current) return;
      setError('Couldn’t save this PDF. Try again, or reload the page if it keeps failing.');
      setPhase('error');
    }
  };

  const unchanged = order.length === pageCount && order.every((p, i) => p === i);
  const removed = pageCount - order.length;

  if (!file) {
    return (
      <div className="space-y-4">
        <FileDrop accept="application/pdf,.pdf" onFiles={load}>
          <p className="mb-2 text-lg font-medium">Drop a PDF here</p>
          <p className="text-sm" style={{ color: 'var(--color-muted)' }}>
            or click to select · one file
          </p>
        </FileDrop>
        {phase === 'error' && <ErrorText>{error}</ErrorText>}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div style={toolbar}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {file.name}
          </div>
          <div style={{ fontSize: 13, color: 'var(--color-muted)' }}>
            {pageCount ? `${order.length} of ${pageCount} pages` : 'Reading pages…'}
            {removed > 0 && ` · ${removed} removed`}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            style={secondaryBtn}
            onClick={() => {
              setOrder((o) => [...o].reverse());
              clearResult();
              setAnnounce(`Order reversed. ${order.length} pages.`);
            }}
            disabled={order.length < 2 || saving}
          >
            Reverse
          </button>
          <button
            type="button"
            style={secondaryBtn}
            onClick={() => {
              setOrder(Array.from({ length: pageCount }, (_, i) => i));
              clearResult();
              setAnnounce(`Back to the original order. ${pageCount} pages.`);
            }}
            disabled={unchanged || saving}
          >
            Reset
          </button>
          <button type="button" style={secondaryBtn} onClick={reset} disabled={saving}>
            Choose another
          </button>
        </div>
      </div>

      <p className="text-sm" style={{ color: 'var(--color-muted)' }}>
        Drag pages to reorder them, or use the arrows. × removes a page.
      </p>

      <ol ref={listRef} style={grid} aria-label="Pages in their new order">
        {order.map((src, i) => {
          // aria-disabled (not disabled) on the edge arrows: a disabled button
          // drops keyboard focus to <body> the moment a page reaches the end.
          const atStart = i === 0 || saving;
          const atEnd = i === order.length - 1 || saving;
          const cantRemove = order.length <= 1 || saving;
          return (
            <li
              key={src}
              draggable={!saving}
              onDragStart={onDragStart(i)}
              onDragOver={onDragOver}
              onDrop={onDropOn(i)}
              onDragEnd={() => setDragFrom(null)}
              style={tile(dragFrom === i)}
              data-testid="reorder-tile"
              data-source-page={src + 1}
            >
              <span className="sr-only">
                Page {i + 1}
                {src !== i ? `, originally page ${src + 1}` : ''}
              </span>
              <div style={thumbBox}>
                {thumbs[src] ? (
                  <img
                    src={thumbs[src]}
                    alt=""
                    style={{ maxWidth: '100%', maxHeight: '100%', display: 'block' }}
                    draggable={false}
                  />
                ) : (
                  <span style={{ fontSize: 12, color: 'var(--color-muted)' }}>…</span>
                )}
                <button
                  type="button"
                  data-remove
                  style={removeBtn(cantRemove)}
                  onClick={() => drop(i)}
                  aria-disabled={cantRemove}
                  aria-label={`Remove page ${i + 1}`}
                >
                  ×
                </button>
              </div>
              <div style={tileFooter}>
                <button
                  type="button"
                  style={iconBtn(atStart)}
                  onClick={() => move(i, i - 1)}
                  aria-disabled={atStart}
                  aria-label={`Move page ${i + 1} earlier`}
                >
                  ←
                </button>
                <span
                  aria-hidden="true"
                  style={{ fontSize: 13, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
                >
                  {i + 1}
                </span>
                <button
                  type="button"
                  style={iconBtn(atEnd)}
                  onClick={() => move(i, i + 1)}
                  aria-disabled={atEnd}
                  aria-label={`Move page ${i + 1} later`}
                >
                  →
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      <div aria-live="polite" className="sr-only">
        {announce}
      </div>

      {phase === 'error' && <ErrorText>{error}</ErrorText>}

      <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
        <button
          type="button"
          style={primaryBtn(unchanged || phase === 'saving')}
          onClick={save}
          disabled={unchanged || phase === 'saving' || pageCount === 0}
        >
          {phase === 'saving' ? 'Saving…' : 'Save new order'}
        </button>
        {result && (
          <a href={result.url} download={result.name} style={downloadLink}>
            Download {result.name} · {formatBytes(result.size)}
          </a>
        )}
      </div>
    </div>
  );
}

// ── Styles ──
const toolbar: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  flexWrap: 'wrap',
};
const grid: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gridTemplateColumns: `repeat(auto-fill, minmax(${THUMB_CSS_PX + 16}px, 1fr))`,
  gap: 12,
};
const tile = (dragging: boolean): CSSProperties => ({
  border: '1px solid var(--color-border)',
  borderRadius: 10,
  padding: 8,
  opacity: dragging ? 0.5 : 1,
  cursor: 'grab',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
});
const thumbBox: CSSProperties = {
  position: 'relative',
  height: Math.round(THUMB_CSS_PX * 1.3),
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'var(--color-border)',
  borderRadius: 6,
  overflow: 'hidden',
};
const tileFooter: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 4,
};
/** 40px touch targets (close to the 44px iOS guideline, fits a 120px tile). */
const iconBtn = (inactive: boolean): CSSProperties => ({
  minWidth: 40,
  minHeight: 40,
  borderRadius: 8,
  border: '1px solid var(--color-border)',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  opacity: inactive ? 0.35 : 1,
  cursor: inactive ? 'default' : 'pointer',
});
const removeBtn = (inactive: boolean): CSSProperties => ({
  position: 'absolute',
  top: 4,
  right: 4,
  width: 36,
  height: 36,
  borderRadius: 999,
  border: '1px solid var(--color-border)',
  background: 'var(--color-bg)',
  color: 'inherit',
  font: 'inherit',
  fontSize: 18,
  lineHeight: 1,
  opacity: inactive ? 0.35 : 0.92,
  cursor: inactive ? 'default' : 'pointer',
});
const secondaryBtn: CSSProperties = {
  padding: '7px 14px',
  borderRadius: 10,
  border: '1px solid var(--color-border)',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 14,
  cursor: 'pointer',
};
const primaryBtn = (disabled: boolean): CSSProperties => ({
  padding: '11px 20px',
  borderRadius: 12,
  border: 'none',
  background: 'var(--color-accent)',
  color: '#fff',
  font: 'inherit',
  fontWeight: 600,
  opacity: disabled ? 0.5 : 1,
  cursor: disabled ? 'not-allowed' : 'pointer',
});
const downloadLink: CSSProperties = { color: 'var(--color-accent)', fontWeight: 600 };
