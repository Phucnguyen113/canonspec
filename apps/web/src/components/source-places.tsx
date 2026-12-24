import { useTranslations } from 'next-intl';
import type { SourceFilePlaces } from '@/lib/reading/element-places';

// Up to this many places are linked one by one; a shared spec made of a whole file (dozens of
// pieces) links the file, with its places folded under it.
const INLINE = 3;

/** The source files a project part comes from, each link opening the repository at the commit. Nothing for a part with no source. */
export function SourcePlaces({ files, className = '' }: { files: SourceFilePlaces[] | undefined; className?: string }) {
  const t = useTranslations('SourcePlaces');
  if (!files?.length) return null;
  const link = (url: string, title: string, text: string) => (
    <a key={url} href={url} target="_blank" rel="noopener noreferrer" className="hover:text-accent-text hover:underline" title={title} aria-label={t('open', { place: title })}>
      {text}
    </a>
  );
  return (
    <div className={`flex flex-col gap-0.5 font-mono text-xs font-normal text-ink-faint ${className}`}>
      {files.map((f) =>
        f.places.length <= INLINE ? (
          <div key={f.path} className="flex flex-wrap items-baseline gap-x-2">
            {f.places.length === 0 ? f.url && link(f.url, f.path, f.name) : <span title={f.path}>{f.name}</span>}
            {f.places.map((p) => link(p.url, `${p.label} · ${f.path}:${p.lines}`, p.lines))}
          </div>
        ) : (
          <details key={f.path}>
            <summary className="cursor-pointer">
              {f.url ? link(f.url, f.path, f.name) : <span title={f.path}>{f.name}</span>} · {t('places', { count: f.places.length })}
            </summary>
            <ul className="mt-1 flex max-h-60 flex-col gap-0.5 overflow-y-auto pl-4">
              {f.places.map((p) => (
                <li key={`${p.label} ${p.url}`}>{link(p.url, `${p.label} · ${f.path}:${p.lines}`, `${p.lines} ${p.label}`)}</li>
              ))}
            </ul>
          </details>
        ),
      )}
    </div>
  );
}
