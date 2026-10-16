import { Link } from '@/i18n/navigation';

/** Name-first rule chip; the code is a muted suffix shown only while the codes toggle is on. */
export function AcRuleChip({ name, code, showCodes, href }: { name: string; code: string; showCodes: boolean; href?: string }) {
  const className =
    'inline-flex max-w-full items-baseline gap-1 rounded border border-accent/40 bg-accent-soft px-1 align-baseline text-[0.92em] leading-snug text-accent-text';
  const body = (
    <>
      <span className="truncate">{name || code}</span>
      {showCodes && name && <span className="shrink-0 font-mono text-[0.85em] text-ink-faint">·{code}</span>}
    </>
  );
  if (!href) {
    return <span className={className}>{body}</span>;
  }
  return (
    <Link href={href} className={`${className} hover:underline`}>
      {body}
    </Link>
  );
}
