import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { isPdf, type CompressLevel } from '~/lib/pdfTools';
import { compressToTargetSmart, compressByLevelSmart } from '~/lib/compressClient';
import { formatBytes } from '~/lib/format';
import type { CompressAttempt, CompressProgress, CompressStage } from '~/lib/compressProgress';
import { isChunkLoadError, reloadOnceForStaleChunk } from '~/lib/staleChunk';
import {
  SIZE_TARGETS,
  customTargetBytes,
  describeTradeoff,
  type SizeUnit,
} from '~/lib/compressCopy';

/**
 * Compress PDF — the hero tool, single file at a time.
 *
 * UX: drop → confirm (target size / quality) → processing (live phases) →
 * done (the "shrink reveal": the size counts down, delta pops, download slides
 * in). All wired to the real off-thread engine (compressClient); the reveal
 * uses the real original/final byte sizes.
 */

type Phase = 'idle' | 'confirm' | 'processing' | 'done' | 'error';
type Mode = 'size' | 'quality';
type ErrorKind = 'already-under' | 'not-pdf' | 'stale-update' | 'generic';

const ERROR_TITLES: Record<ErrorKind, string> = {
  'already-under': 'Already under your target',
  'not-pdf': 'That file isn’t a PDF',
  'stale-update': 'This tool was updated',
  generic: 'Something went wrong',
};

/** Index into SIZE_TARGETS meaning "the custom size input is selected". */
const CUSTOM_IDX = SIZE_TARGETS.length;
/** Default preset when no page-specific target is given: 2 MB. */
const DEFAULT_SIZE_IDX = SIZE_TARGETS.findIndex((t) => t.label === '2 MB');
const QUALITY_LEVELS: { label: string; level: CompressLevel }[] = [
  { label: 'Light', level: 'low' },
  { label: 'Balanced', level: 'medium' },
  { label: 'Strong', level: 'high' },
];
// Macro stages of the pipeline, in order — drives the honest stage pips.
const STAGES: CompressStage[] = ['read', 'recompress', 'render', 'encode', 'finalize'];
const STAGE_IDX: Record<CompressStage, number> = {
  read: 0,
  recompress: 1,
  render: 2,
  encode: 3,
  finalize: 4,
};

const ease = (t: number) => 1 - Math.pow(1 - t, 3);
const prefersReduced = () =>
  typeof window !== 'undefined' &&
  window.matchMedia &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Props {
  /**
   * Preselect a size target (bytes). Landing pages like /compress-pdf-to-200kb
   * pass this so the tool opens on the limit the visitor searched for.
   */
  defaultTargetBytes?: number;
}

export default function CompressPdfConverter({ defaultTargetBytes }: Props = {}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [mode, setMode] = useState<Mode>('size');
  const presetIdx = SIZE_TARGETS.findIndex((t) => t.bytes === defaultTargetBytes);
  const [sizeIdx, setSizeIdx] = useState(presetIdx >= 0 ? presetIdx : DEFAULT_SIZE_IDX);
  const [levelIdx, setLevelIdx] = useState(1); // default Balanced
  const [procMsg, setProcMsg] = useState('Working…');
  const [procStage, setProcStage] = useState(0);
  const [procFraction, setProcFraction] = useState<number | null>(null);
  const [procAttempts, setProcAttempts] = useState<CompressAttempt[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [errorText, setErrorText] = useState('');
  const [errorKind, setErrorKind] = useState<ErrorKind>('generic');
  const [customValue, setCustomValue] = useState(300);
  const [customUnit, setCustomUnit] = useState<SizeUnit>('KB');
  const [tradeoff, setTradeoff] = useState<string | null>(null);
  // done / reveal
  const [origBytes, setOrigBytes] = useState(0);
  const [finalBytes, setFinalBytes] = useState(0);
  const [displayBytes, setDisplayBytes] = useState(0);
  const [showDelta, setShowDelta] = useState(false);
  const [showDownload, setShowDownload] = useState(false);
  const [metTarget, setMetTarget] = useState(true);

  const inputRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<string | null>(null);
  const nameRef = useRef<string>('compressed.pdf');
  const rafRef = useRef<number | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearTimers = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  const revokeUrl = () => {
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
  };
  useEffect(
    () => () => {
      clearTimers();
      revokeUrl();
    },
    [],
  );

  // Elapsed-seconds ticker while processing — a quiet liveness signal even if
  // the engine goes briefly silent between progress events.
  useEffect(() => {
    if (phase !== 'processing') return;
    setElapsed(0);
    const t0 = performance.now();
    const iv = setInterval(() => setElapsed(Math.floor((performance.now() - t0) / 1000)), 1000);
    return () => clearInterval(iv);
  }, [phase]);

  const reset = () => {
    clearTimers();
    revokeUrl();
    setTradeoff(null);
    setPhase('idle');
    setFile(null);
    setDrag(false);
    setProcStage(0);
    setProcFraction(null);
    setProcAttempts([]);
    setShowDelta(false);
    setShowDownload(false);
  };

  const stage = (f: File) => {
    revokeUrl();
    setFile(f);
    setPhase('confirm');
    setProcStage(0);
    setProcFraction(null);
    setProcAttempts([]);
    setShowDelta(false);
    setShowDownload(false);
  };

  const onPick = (files: FileList | null) => {
    if (files && files[0]) stage(files[0]);
  };

  const isCustom = sizeIdx === CUSTOM_IDX;
  const customBytes = customTargetBytes(customValue, customUnit);
  const targetValid = mode !== 'size' || !isCustom || customBytes !== null;
  const targetBytes = isCustom ? (customBytes ?? 0) : SIZE_TARGETS[sizeIdx].bytes;
  const targetLabel = isCustom ? `${customValue} ${customUnit}` : SIZE_TARGETS[sizeIdx].label;

  const start = async () => {
    if (!file || !targetValid) return;
    if (!(await isPdf(file))) {
      setErrorKind('not-pdf');
      setErrorText(`${file.name} isn’t a PDF. Choose a PDF file to compress.`);
      setPhase('error');
      return;
    }
    // "Already under target": nothing to shrink.
    if (mode === 'size' && targetBytes >= file.size) {
      setErrorKind('already-under');
      setErrorText(
        `This PDF is ${formatBytes(file.size)} — it already fits your ${targetLabel} limit. Pick a smaller target to shrink it further.`,
      );
      setPhase('error');
      return;
    }

    clearTimers();
    setProcStage(0);
    setProcFraction(null);
    setProcAttempts([]);
    setProcMsg('Reading document…');
    setPhase('processing');

    // Map real engine progress onto the readout: message, honest stage pips,
    // determinate fraction when the engine knows it, and the attempt log.
    const onProgress = (p: CompressProgress) => {
      setProcMsg(p.message);
      setProcFraction(p.fraction ?? null);
      if (p.stage) setProcStage(STAGE_IDX[p.stage]);
      if (p.attempt) setProcAttempts((a) => [...a.slice(-2), p.attempt!]);
    };

    try {
      const stem = file.name.replace(/\.pdf$/i, '');
      let oBytes: number;
      let fBytes: number;
      let blob: Blob;
      let met = true;
      let note: string | null = null;

      if (mode === 'size') {
        const r = await compressToTargetSmart(file, targetBytes, onProgress);
        oBytes = r.originalSize;
        fBytes = r.finalSize;
        blob = r.blob;
        met = r.metTarget;
        note = describeTradeoff(r);
      } else {
        const r = await compressByLevelSmart(file, QUALITY_LEVELS[levelIdx].level, onProgress);
        oBytes = r.originalSize;
        fBytes = r.finalSize;
        blob = r.blob;
        met = true;
        // Strong flattens at a fixed 144 dpi (pdfTools.compressViaRasterize).
        note = describeTradeoff({
          strategy: r.strategy,
          dpiUsed: r.strategy === 'rasterize' ? 144 : undefined,
        });
      }

      revokeUrl();
      urlRef.current = URL.createObjectURL(blob);
      nameRef.current = fBytes < oBytes ? `${stem}-compressed.pdf` : `${stem}.pdf`;
      setOrigBytes(oBytes);
      setFinalBytes(fBytes);
      setMetTarget(met);
      setTradeoff(fBytes < oBytes ? note : null);
      setPhase('done');
      revealShrink(oBytes, fBytes);
    } catch (e) {
      // A failed chunk import usually means a new deploy replaced the
      // fingerprinted assets while this page was open — reload once to pick
      // up the fresh page; if we already tried, tell the user to refresh.
      if (isChunkLoadError(e)) {
        if (reloadOnceForStaleChunk()) return;
        setErrorKind('stale-update');
        setErrorText(
          'This tool was updated while your page was open. Refresh to load the new version — your file stays on your device.',
        );
        setPhase('error');
        return;
      }
      setErrorKind('generic');
      setErrorText(e instanceof Error ? e.message : 'Compression failed.');
      setPhase('error');
    }
  };

  const revealShrink = (o: number, f: number) => {
    if (prefersReduced()) {
      setDisplayBytes(f);
      setShowDelta(true);
      setShowDownload(true);
      return;
    }
    setDisplayBytes(o);
    setShowDelta(false);
    setShowDownload(false);
    const dur = 720;
    const startT = performance.now();
    let done = false;
    const complete = () => {
      if (done) return;
      done = true;
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      setDisplayBytes(f);
      setShowDelta(true);
      timers.current.push(setTimeout(() => setShowDownload(true), 160));
    };
    const tick = (now: number) => {
      const p = Math.min(1, (now - startT) / dur);
      setDisplayBytes(o + (f - o) * ease(p));
      if (p < 1) rafRef.current = requestAnimationFrame(tick);
      else complete();
    };
    rafRef.current = requestAnimationFrame(tick);
    timers.current.push(setTimeout(complete, dur + 400)); // fallback for a throttled tab
  };

  const download = () => {
    if (!urlRef.current) return;
    const a = document.createElement('a');
    a.href = urlRef.current;
    a.download = nameRef.current;
    a.click();
  };

  const deltaPct = origBytes > 0 ? Math.round((1 - finalBytes / origBytes) * 100) : 0;

  return (
    <div style={cardStyle}>
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        style={{ display: 'none' }}
        onChange={(e) => onPick(e.target.files)}
      />

      {phase === 'idle' && (
        <div
          role="button"
          tabIndex={0}
          aria-label="Drop a PDF here, or click to choose a file"
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (!drag) setDrag(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            setDrag(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            onPick(e.dataTransfer.files);
          }}
          style={dropStyle(drag)}
        >
          <div
            style={{ display: 'flex', justifyContent: 'center', marginBottom: 14, color: 'var(--faint)' }}
          >
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></svg>
          </div>
          <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--ink)', marginBottom: 4 }}>Drop a PDF here</div>
          <div style={{ fontSize: 13.5, color: 'var(--muted)', marginBottom: 18 }}>it’s processed right here, on your device</div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              inputRef.current?.click();
            }}
            style={secondaryBtn}
          >
            Choose a file
          </button>
        </div>
      )}

      {phase === 'confirm' && file && (
        <div style={{ animation: 'rise 240ms var(--ease-out-quad) both', display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={fileRow}>
            <div style={fileIcon}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></svg>
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14.5, fontWeight: 600, color: 'var(--ink)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{file.name}</div>
              <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>{formatBytes(file.size)} · PDF</div>
            </div>
            <button type="button" onClick={reset} aria-label="Remove file" style={removeBtn}>×</button>
          </div>

          <div>
            <div style={optLabel}>Target</div>
            <div style={segTrack}>
              <div style={segIndicator(mode)} />
              <button type="button" onClick={() => setMode('size')} style={segBtn(mode === 'size')}>Fit under a size</button>
              <button type="button" onClick={() => setMode('quality')} style={segBtn(mode === 'quality')}>By quality level</button>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {mode === 'size' ? (
                <>
                  {SIZE_TARGETS.map((t, i) => (
                    <button key={t.label} type="button" onClick={() => setSizeIdx(i)} style={chip(i === sizeIdx)}>≤ {t.label}</button>
                  ))}
                  <label
                    style={{ ...chip(isCustom), display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    onClick={() => setSizeIdx(CUSTOM_IDX)}
                  >
                    Custom
                    <input
                      type="number"
                      min={1}
                      step="any"
                      value={Number.isFinite(customValue) ? customValue : ''}
                      onFocus={() => setSizeIdx(CUSTOM_IDX)}
                      onChange={(e) => setCustomValue(parseFloat(e.target.value))}
                      aria-label={`Custom target size in ${customUnit === 'KB' ? 'kilobytes' : 'megabytes'}`}
                      style={customInput}
                    />
                    <select
                      value={customUnit}
                      onFocus={() => setSizeIdx(CUSTOM_IDX)}
                      onChange={(e) => setCustomUnit(e.target.value as SizeUnit)}
                      aria-label="Custom target unit"
                      style={unitSelect}
                    >
                      <option value="KB">KB</option>
                      <option value="MB">MB</option>
                    </select>
                  </label>
                </>
              ) : (
                QUALITY_LEVELS.map((l, i) => (
                  <button key={l.label} type="button" onClick={() => setLevelIdx(i)} style={chip(i === levelIdx)}>{l.label}</button>
                ))
              )}
            </div>
          </div>

          <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.45 }}>
            {mode === 'size' && !targetValid
              ? 'Enter a size of at least 10 KB.'
              : mode === 'size'
              ? 'We’ll aim just under your limit and keep text selectable.'
              : 'Light/Balanced keep everything; Strong flattens pages to images for the biggest savings (text stays selectable).'}
          </div>

          <button
            type="button"
            className="nudge"
            onClick={start}
            disabled={!targetValid}
            style={{ ...primaryBtn, opacity: targetValid ? 1 : 0.5, cursor: targetValid ? 'pointer' : 'not-allowed' }}
          >
            <span>Compress PDF</span>
            <span className="nudge-arrow">&#8594;</span>
          </button>
        </div>
      )}

      {phase === 'processing' && (
        <div style={{ animation: 'rise 240ms var(--ease-out-quad) both', padding: '10px 2px 6px' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 16 }}>
            <div style={eyebrow}>Working locally</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--faint)', fontVariantNumeric: 'tabular-nums' }}>
              {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 16, color: 'var(--ink)', minHeight: 26 }}>
            {/* Heartbeat: re-ticks on stage change, pulses gently in between so it never looks frozen. */}
            <span key={`hb${procStage}`} style={{ display: 'inline-block', color: 'var(--accent)', fontWeight: 700, fontSize: 17, animation: 'tick 420ms var(--ease-out-quad), idlepulse 1.6s ease-in-out 1s infinite' }}>&#8594;</span>
            <span key={`m${procStage}`} style={{ display: 'inline-block', fontWeight: 500, animation: 'fadeup 260ms var(--ease-out-quad) both' }}>{procMsg}</span>
          </div>

          {/* Progress bar: determinate (real fraction) when the engine knows it, sweeping when it doesn't. */}
          <div style={barTrack} role="progressbar" aria-label="Compression progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={procFraction !== null ? Math.round(procFraction * 100) : undefined}>
            {procFraction !== null ? (
              <div style={{ ...barFill, transform: `scaleX(${Math.max(0.02, Math.min(1, procFraction))})` }} />
            ) : (
              <div style={{ ...barFill, width: '28%', animation: 'shimmer 1.3s var(--ease-in-out) infinite' }} />
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 16 }}>
            {STAGES.map((s, i) => (
              <div key={s} style={pip(i, procStage)} />
            ))}
          </div>

          {/* The attempt log: the search converging on the target, in real sizes. */}
          {procAttempts.length > 0 && (
            <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 5 }} aria-live="off">
              {procAttempts.map((a, i) => {
                const latest = i === procAttempts.length - 1;
                return (
                  <div key={`${a.label}-${i}`} style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontVariantNumeric: 'tabular-nums', color: latest ? 'var(--ink-soft)' : 'var(--faint)', animation: latest ? 'fadeup 220ms var(--ease-out-quad) both' : 'none' }}>
                    {a.label} &#8594; {formatBytes(a.bytes)}{' '}
                    <span style={{ marginLeft: 8, color: a.over ? 'var(--faint)' : 'var(--accent)', fontWeight: a.over ? 400 : 700 }}>{a.over ? '· over target' : '· fits'}</span>
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ fontSize: 12.5, color: 'var(--faint)', marginTop: 18 }}>No data leaves your device — check the Network tab.</div>
        </div>
      )}

      {phase === 'error' && (
        <div style={{ animation: 'rise 260ms var(--ease-out-quad) both' }}>
          <div style={dangerPanel}>
            <div style={{ flexShrink: 0, marginTop: 1, color: 'var(--danger)' }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4" /><path d="M12 17h.01" /></svg>
            </div>
            <div>
              <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--danger-title)', marginBottom: 4 }}>{ERROR_TITLES[errorKind]}</div>
              <div style={{ fontSize: 13.5, color: 'var(--ink-soft)', lineHeight: 1.5 }}>{errorText}</div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 18, marginTop: 20 }}>
            {errorKind === 'already-under' && (
              <button type="button" className="nudge" onClick={() => setPhase('confirm')} style={errorPrimaryBtn}>
                <span>Pick a smaller target</span><span className="nudge-arrow">&#8594;</span>
              </button>
            )}
            {errorKind === 'stale-update' && (
              <button type="button" className="nudge" onClick={() => window.location.reload()} style={errorPrimaryBtn}>
                <span>Refresh page</span><span className="nudge-arrow">&#8594;</span>
              </button>
            )}
            {errorKind === 'not-pdf' && (
              <button type="button" className="nudge" onClick={reset} style={errorPrimaryBtn}>
                <span>Choose another file</span><span className="nudge-arrow">&#8594;</span>
              </button>
            )}
            {errorKind === 'generic' && (
              <button type="button" className="nudge" onClick={reset} style={errorPrimaryBtn}>
                <span>Start over</span><span className="nudge-arrow">&#8594;</span>
              </button>
            )}
            {errorKind !== 'generic' && errorKind !== 'not-pdf' && (
              <button type="button" onClick={reset} style={linkBtn}>Start over</button>
            )}
          </div>
        </div>
      )}

      {phase === 'done' && (
        <div style={{ animation: 'rise 240ms var(--ease-out-quad) both' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--ink-soft)', marginBottom: 18 }}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
            Done — and it never left your device.
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 18, color: 'var(--faint)', fontWeight: 500 }}>{formatBytes(origBytes)}</span>
            <span style={{ fontSize: 20, color: 'var(--accent)', fontWeight: 700 }}>&#8594;</span>
            <span style={{ fontSize: 42, letterSpacing: '-0.02em', color: 'var(--ink)', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{formatBytes(displayBytes)}</span>
            {showDelta && deltaPct > 0 && (
              <span style={{ display: 'inline-flex', alignItems: 'center', background: 'var(--accent-soft-bg)', color: 'var(--accent-soft-text)', padding: '5px 11px', borderRadius: 999, fontSize: 13, fontWeight: 700, animation: 'pulse 460ms var(--ease-out-quad)' }}>&minus;{deltaPct}% smaller</span>
            )}
          </div>
          <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 12 }}>
            {metTarget ? `${file?.name ?? 'Your PDF'} · ready to save` : 'Smallest we could reach — a bit over your target'}
          </div>
          {tradeoff && (
            <div data-testid="compress-tradeoff" style={{ fontSize: 13, color: 'var(--muted)', marginTop: 6, lineHeight: 1.45 }}>
              {tradeoff}
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 18, marginTop: 26 }}>
            <button type="button" onClick={download} style={downloadStyle(showDownload)}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12" /><path d="M7 11l5 4 5-4" /><path d="M5 20h14" /></svg>
              Download
            </button>
            <button type="button" onClick={reset} style={linkBtn}>Compress another &#8594;</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Styles ──
const cardStyle: CSSProperties = {
  margin: '22px 0 8px',
  borderRadius: 16,
  padding: 22,
  background: 'var(--card)',
  border: '1px solid var(--hair)',
  boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
};
const eyebrow: CSSProperties = {
  fontSize: 11.5,
  fontWeight: 600,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--muted)',
};
const optLabel: CSSProperties = { ...eyebrow, letterSpacing: '0.06em', marginBottom: 10 };
const secondaryBtn: CSSProperties = {
  padding: '9px 16px',
  borderRadius: 10,
  border: '1px solid var(--hair-2)',
  background: 'var(--card)',
  color: 'var(--ink)',
  fontSize: 13.5,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  whiteSpace: 'nowrap',
};
const primaryBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 8,
  width: '100%',
  background: 'var(--accent)',
  color: '#fff',
  border: 'none',
  borderRadius: 12,
  padding: '13px 18px',
  fontSize: 15,
  fontWeight: 600,
  cursor: 'pointer',
  boxShadow: '0 2px 10px rgba(249,115,22,0.28)',
  fontFamily: 'inherit',
};
const linkBtn: CSSProperties = {
  background: 'none',
  border: 'none',
  fontSize: 14,
  color: 'var(--muted)',
  cursor: 'pointer',
  fontFamily: 'inherit',
  padding: 0,
};
const fileRow: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  background: 'var(--field)',
  border: '1px solid var(--hair-soft)',
  borderRadius: 12,
  padding: '12px 14px',
};
const fileIcon: CSSProperties = {
  width: 38,
  height: 38,
  flexShrink: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'var(--accent-soft-bg)',
  borderRadius: 9,
  color: 'var(--accent-soft-text)',
};
const removeBtn: CSSProperties = {
  width: 28,
  height: 28,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 8,
  border: 'none',
  background: 'transparent',
  color: 'var(--faint)',
  fontSize: 20,
  lineHeight: 1,
  cursor: 'pointer',
};
const segTrack: CSSProperties = {
  position: 'relative',
  display: 'flex',
  background: 'var(--field)',
  borderRadius: 12,
  padding: 4,
  marginBottom: 14,
};
const barTrack: CSSProperties = {
  position: 'relative',
  height: 3,
  borderRadius: 999,
  background: 'var(--track)',
  overflow: 'hidden',
  marginTop: 14,
};
const barFill: CSSProperties = {
  position: 'absolute',
  inset: 0,
  borderRadius: 999,
  background: 'var(--accent)',
  transformOrigin: 'left',
  transition: 'transform 200ms var(--ease-out-quad)',
};
const dangerPanel: CSSProperties = {
  display: 'flex',
  gap: 12,
  background: 'var(--danger-bg)',
  border: '1px solid var(--danger-border)',
  borderRadius: 12,
  padding: 16,
};
const errorPrimaryBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  background: 'var(--accent)',
  color: '#fff',
  border: 'none',
  borderRadius: 12,
  padding: '12px 18px',
  fontSize: 14.5,
  fontWeight: 600,
  cursor: 'pointer',
  boxShadow: '0 2px 10px rgba(249,115,22,0.28)',
  fontFamily: 'inherit',
  whiteSpace: 'nowrap',
};
const unitSelect: CSSProperties = {
  font: 'inherit',
  fontSize: 13,
  color: 'inherit',
  background: 'transparent',
  border: 'none',
  padding: 0,
  cursor: 'pointer',
};
const customInput: CSSProperties = {
  width: 64,
  padding: '3px 6px',
  borderRadius: 6,
  border: '1px solid var(--hair-2)',
  background: 'var(--card)',
  color: 'var(--ink)',
  font: 'inherit',
  fontSize: 13,
  fontWeight: 600,
};
function segIndicator(mode: Mode): CSSProperties {
  return {
    position: 'absolute',
    top: 4,
    bottom: 4,
    left: 4,
    width: 'calc(50% - 4px)',
    background: 'var(--card)',
    borderRadius: 9,
    boxShadow: '0 1px 2px rgba(0,0,0,0.08)',
    transform: mode === 'size' ? 'translateX(0)' : 'translateX(100%)',
    transition: 'transform 240ms var(--ease-in-out)',
  };
}
function segBtn(active: boolean): CSSProperties {
  return {
    position: 'relative',
    zIndex: 1,
    flex: 1,
    background: 'transparent',
    border: 'none',
    padding: '9px 8px',
    fontSize: 13.5,
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'inherit',
    color: active ? 'var(--ink)' : 'var(--muted)',
    transition: 'color 240ms',
  };
}
function chip(sel: boolean): CSSProperties {
  return {
    flex: '0 0 auto',
    textAlign: 'center',
    padding: '10px 14px',
    borderRadius: 10,
    fontSize: 13.5,
    fontWeight: 600,
    cursor: 'pointer',
    background: sel ? 'var(--accent-soft-bg)' : 'var(--card)',
    border: sel ? '1px solid var(--accent)' : '1px solid var(--hair-2)',
    color: sel ? 'var(--accent-soft-text)' : 'var(--ink-soft)',
    fontFamily: 'inherit',
    transition: 'background 160ms, border-color 160ms, color 160ms',
    animation: sel ? 'overshoot 240ms var(--ease-out-quad)' : 'none',
  };
}
function pip(i: number, step: number): CSSProperties {
  const cur = i === step;
  const done = i < step;
  return {
    width: cur ? 22 : 6,
    height: 6,
    borderRadius: 999,
    background: done || cur ? 'var(--accent)' : 'var(--line-strong)',
    transition: 'width 240ms var(--ease-in-out), background 240ms',
  };
}
function dropStyle(drag: boolean): CSSProperties {
  return {
    border: drag ? '1.5px dashed var(--accent)' : '1.5px dashed var(--hair-3)',
    borderRadius: 14,
    padding: '40px 24px',
    textAlign: 'center',
    cursor: 'pointer',
    outline: 'none',
    background: drag ? 'var(--accent-wash)' : 'var(--card)',
    boxShadow: drag ? 'inset 0 0 0 2px rgba(249,115,22,0.22)' : 'inset 0 0 0 2px rgba(249,115,22,0)',
    transform: drag ? 'scale(1.01)' : 'scale(1)',
    transition:
      'transform 160ms var(--ease-out-quad), border-color 160ms, background 160ms, box-shadow 160ms',
  };
}
function downloadStyle(show: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    background: 'var(--ink-btn-bg)',
    color: 'var(--ink-btn-text)',
    border: 'none',
    borderRadius: 12,
    padding: '12px 18px',
    fontSize: 15,
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'inherit',
    boxShadow: '0 2px 8px rgba(0,0,0,0.14)',
    transition: 'transform 420ms var(--ease-out-quad), opacity 420ms var(--ease-out-quad)',
    transform: show ? 'translateX(0)' : 'translateX(28px)',
    opacity: show ? 1 : 0,
    pointerEvents: show ? 'auto' : 'none',
  };
}
