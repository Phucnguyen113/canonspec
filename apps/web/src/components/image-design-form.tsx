'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Link } from '@/i18n/navigation';
import { formatMessage } from '@/lib/format-message';
import { postDesignForm, uploadErrorText, type UploadLabels } from '@/lib/design-upload-client';

type Labels = UploadLabels & {
  fileLabel: string;
  fileHint: string;
  labelLabel: string;
  upload: string;
  uploading: string;
  done: string; // "{width}" / "{height}"
  noSuggestions: string;
  goToCurate: string;
};

export function ImageDesignForm({ screenId, curateHref, labels }: { screenId: string; curateHref: string; labels: Labels }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ width: number; height: number } | null>(null);
  const [inputKey, setInputKey] = useState(0);

  async function submit() {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    const form = new FormData();
    form.set('file', file);
    form.set('label', label.trim());
    const res = await postDesignForm(`/api/screens/${screenId}/designs/image`, form);
    setBusy(false);
    if (res.status === 200 && typeof res.body?.width === 'number' && typeof res.body.height === 'number') {
      setDone({ width: res.body.width, height: res.body.height });
      setFile(null);
      setLabel('');
      setInputKey((k) => k + 1);
      router.refresh();
    } else {
      setError(uploadErrorText(res, labels, formatMessage));
    }
  }

  return (
    <div className="card flex flex-col gap-3 p-5">
      <label className="field">
        {labels.fileLabel}
        <input key={inputKey} type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg" className="input" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <span className="text-xs text-ink-faint">{labels.fileHint}</span>
      </label>
      <label className="field">
        {labels.labelLabel}
        <input type="text" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} className="input" />
      </label>
      <button type="button" onClick={() => void submit()} disabled={!file || busy} className="btn btn-primary self-start">
        {busy ? labels.uploading : labels.upload}
      </button>
      <div aria-live="polite" className="flex flex-col gap-2">
        {error && <p className="rounded-lg bg-danger-soft p-3 text-sm text-danger-text">{error}</p>}
        {done && (
          <>
            <p className="text-sm text-positive-text">{formatMessage(labels.done, { width: done.width, height: done.height })}</p>
            <p className="rounded bg-warning-soft p-2 text-xs text-warning-text">{labels.noSuggestions}</p>
            <Link href={curateHref} className="link text-sm">
              {labels.goToCurate}
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
