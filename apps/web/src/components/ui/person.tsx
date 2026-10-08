import { useTranslations } from 'next-intl';

type Who = { name: string | null; githubLogin: string | null };

/** First letter of whichever identity a person has, for the avatar tile. */
export function initialOf(text: string | null | undefined): string {
  return text?.trim().slice(0, 1).toUpperCase() || '?';
}

export function Avatar({
  text,
  size = 'md',
  square = false,
  tone = 'neutral',
}: {
  text: string | null | undefined;
  size?: 'sm' | 'md';
  square?: boolean;
  /** `accent` where the avatar sits on a surface-2 hover background and would vanish into it. */
  tone?: 'neutral' | 'accent';
}) {
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center font-semibold ${tone === 'accent' ? 'bg-accent-soft text-accent-text' : 'bg-surface-2 text-ink-muted'} ${size === 'sm' ? 'h-6 w-6 text-[11px]' : 'h-8 w-8 text-xs'} ${
        square ? 'rounded-md' : 'rounded-full'
      }`}
    >
      {initialOf(text)}
    </span>
  );
}

/**
 * How a person is shown everywhere: name first, GitHub login quieter underneath. The old tables
 * showed whichever one the row happened to have, so the same person read as "tuanla" on one
 * screen and "Lê Anh Tuấn" on the next.
 */
export function Person({ user, isSelf = false, badge }: { user: Who; isSelf?: boolean; badge?: React.ReactNode }) {
  const t = useTranslations('Common');
  const primary = user.name ?? user.githubLogin ?? '—';
  const secondary = user.name && user.githubLogin && user.name !== user.githubLogin ? `@${user.githubLogin}` : null;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar text={primary} />
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          <span className="truncate">{primary}</span>
          {isSelf && <span className="tag tag-neutral">{t('you')}</span>}
          {badge}
        </p>
        {secondary && <p className="truncate text-xs text-ink-faint">{secondary}</p>}
      </div>
    </div>
  );
}
