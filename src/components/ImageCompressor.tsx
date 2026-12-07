import { useRef, useState, type CSSProperties } from 'react';
import FileDrop from './FileDrop';
import PendingFilesConfirmation from './PendingFilesConfirmation';
import ResultList from './ui/ResultList';
import DownloadRow from './ui/DownloadRow';
import ErrorText from './ui/ErrorText';
import { compressImage, type CompressFormat } from '~/lib/imageCompress';
import { newFilename } from '~/lib/imageCodec';
import { detectImageType, SUPPORTED_INPUT } from '~/lib/fileTypes';
import { formatBytes, sizeDelta } from '~/lib/format';
import { useObjectUrls } from '~/lib/useObjectUrls';
import { KB, MB } from '~/lib/compressCopy';


type Status = 'pending' | 'working' | 'done' | 'error';

interface Item {
  id: string;
  originalName: string;
  originalSize: number;
  status: Status;
  newName?: string;
  newSize?: number;
  blobUrl?: string;
  note?: string;
  error?: string;
}

const FORMATS: { id: CompressFormat; label: string }[] = [
  { id: 'keep', label: 'Same format' },
  { id: 'jpeg', label: 'JPG' },
  { id: 'webp', label: 'WebP' },
];

const SIZES: { label: string; px?: number }[] = [
  { label: 'Original size' },
  { label: '2560 px', px: 2560 },
  { label: '1920 px', px: 1920 },
  { label: '1280 px', px: 1280 },
];

const TARGETS: { label: string; bytes?: number }[] = [
  { label: 'Smaller, same look' },
  { label: 'Under 100 KB', bytes: 100 * KB },
  { label: 'Under 200 KB', bytes: 200 * KB },
  { label: 'Under 500 KB', bytes: 500 * KB },
  { label: 'Under 1 MB', bytes: 1 * MB },
];

/** Quality for "smaller, same look": visually lossless for photos with mozjpeg/libwebp. */
const SAME_LOOK_QUALITY = 78;

export default function ImageCompressor() {
  const [format, setFormat] = useState<CompressFormat>('keep');
  const [sizeIdx, setSizeIdx] = useState(0);
  const [targetIdx, setTargetIdx] = useState(0);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const urls = useObjectUrls();
  /** Bumped by Clear: a running batch sees the change and stops (no two batches at once). */
  const runId = useRef(0);

  const reset = () => {
    runId.current++;
    urls.revokeAll();
    setItems([]);
  };

  const handleConfirm = async () => {
    if (pendingFiles.length === 0) return;
    // Snapshot settings at confirm time so later changes don't affect this batch.
    const opts = {
      format,
      maxDim: SIZES[sizeIdx].px,
      targetBytes: TARGETS[targetIdx].bytes,
      quality: SAME_LOOK_QUALITY,
    };
    const files = pendingFiles;
    setPendingFiles([]);
    const run = runId.current;

    const initial: Item[] = files.map((file) => ({
      id: crypto.randomUUID(),
      originalName: file.name,
      originalSize: file.size,
      status: 'pending',
    }));
    setItems((prev) => [...prev, ...initial]);

    // Sequential keeps memory low for big batches of phone photos.
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const id = initial[i].id;
      if (run !== runId.current) return; // cleared: stop this batch
      setItems((prev) => prev.map((it) => (it.id === id ? { ...it, status: 'working' } : it)));
      try {
        const type = await detectImageType(file);
        if (!SUPPORTED_INPUT.includes(type)) {
          throw new Error('Not a recognised image (need JPG, PNG, WebP or HEIC).');
        }
        const r = await compressImage(file, opts);
        if (run !== runId.current) return;
        const newName = r.keptOriginal
          ? file.name
          : newFilename(file.name, r.format, '-compressed');
        const blobUrl = urls.track(r.blob);
        const notes: string[] = [];
        if (r.keptOriginal) notes.push('already as small as it gets — kept the original');
        else notes.push(`${r.width}×${r.height}`);
        if (r.largerThanInput) notes.push(`larger than the original — the ${r.format === 'jpeg' ? 'JPG' : r.format.toUpperCase()} version can’t beat it`);
        if (!r.metTarget) notes.push('couldn’t reach the target — this is the smallest');
        setItems((prev) =>
          prev.map((it) =>
            it.id === id
              ? {
                  ...it,
                  status: 'done',
                  newName,
                  newSize: r.blob.size,
                  blobUrl,
                  note: notes.join(' · '),
                }
              : it,
          ),
        );
      } catch (err) {
        if (run !== runId.current) return;
        setItems((prev) =>
          prev.map((it) =>
            it.id === id
              ? {
                  ...it,
                  status: 'error',
                  error: err instanceof Error ? err.message : 'Compression failed.',
                }
              : it,
          ),
        );
      }
    }
  };

  const inProgress = items.filter((it) => it.status === 'pending' || it.status === 'working').length;
  const doneCount = items.filter((it) => it.status === 'done').length;

  return (
    <div className="space-y-8">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <ChipGroup
          legend="Goal"
          options={TARGETS.map((t) => t.label)}
          value={targetIdx}
          onChange={setTargetIdx}
        />
        <ChipGroup
          legend="Max dimensions"
          options={SIZES.map((s) => s.label)}
          value={sizeIdx}
          onChange={setSizeIdx}
        />
        <ChipGroup
          legend="Format"
          options={FORMATS.map((f) => f.label)}
          value={FORMATS.findIndex((f) => f.id === format)}
          onChange={(i) => setFormat(FORMATS[i].id)}
        />
        <p className="text-sm" style={{ color: 'var(--color-muted)', margin: 0 }}>
          Photo location and other hidden metadata are removed. iPhone HEIC photos are saved as
          JPG.
        </p>
      </div>

      {pendingFiles.length === 0 ? (
        <FileDrop
          accept="image/png,image/jpeg,image/webp,image/heic,image/heif,.heic,.heif"
          multiple
          onFiles={(files) => {
            if (files.length) setPendingFiles((prev) => [...prev, ...files]);
          }}
        >
          <p className="mb-2 text-lg font-medium">Drop images here</p>
          <p className="text-sm" style={{ color: 'var(--color-muted)' }}>
            or click to select · JPG · PNG · WebP · HEIC · multiple files OK
          </p>
        </FileDrop>
      ) : (
        <PendingFilesConfirmation
          files={pendingFiles}
          verb="compress"
          badge={TARGETS[targetIdx].label}
          hint="Change the options above before confirming if you want different settings."
          disabled={inProgress > 0}
          onConfirm={handleConfirm}
          onCancel={() => setPendingFiles([])}
        />
      )}

      {items.length > 0 && (
        <ResultList
          heading={
            <>
              Results
              <span className="ml-2 text-sm font-normal" style={{ color: 'var(--color-muted)' }}>
                {inProgress > 0
                  ? `· compressing ${inProgress}…`
                  : `· ${doneCount} of ${items.length} ready`}
              </span>
            </>
          }
          onClear={reset}
        >
          {items.map((it) => (
            <DownloadRow
              key={it.id}
              name={it.status === 'done' ? (it.newName ?? it.originalName) : it.originalName}
              meta={
                <>
                  {it.status === 'pending' && 'Queued…'}
                  {it.status === 'working' && 'Compressing…'}
                  {it.status === 'done' &&
                    it.newSize !== undefined &&
                    `${formatBytes(it.originalSize)} → ${formatBytes(it.newSize)} (${sizeDelta(it.originalSize, it.newSize)})${it.note ? ` · ${it.note}` : ''}`}
                  {it.status === 'error' && <ErrorText inline>{it.error}</ErrorText>}
                </>
              }
              href={it.status === 'done' ? it.blobUrl : undefined}
              filename={it.status === 'done' ? it.newName : undefined}
            />
          ))}
        </ResultList>
      )}
    </div>
  );
}

function ChipGroup({
  legend,
  options,
  value,
  onChange,
}: {
  legend: string;
  options: string[];
  value: number;
  onChange: (i: number) => void;
}) {
  return (
    <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
      <legend style={legendStyle}>{legend}</legend>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {options.map((label, i) => (
          <button
            key={label}
            type="button"
            aria-pressed={i === value}
            onClick={() => onChange(i)}
            style={chip(i === value)}
          >
            {label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

const legendStyle: CSSProperties = {
  fontSize: 11.5,
  fontWeight: 600,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: 'var(--color-muted)',
  marginBottom: 10,
};
const chip = (on: boolean): CSSProperties => ({
  padding: '7px 13px',
  borderRadius: 999,
  border: `1px solid ${on ? 'var(--color-accent)' : 'var(--color-border)'}`,
  background: on ? 'var(--color-accent-soft)' : 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 14,
  fontWeight: on ? 600 : 400,
  cursor: 'pointer',
});
