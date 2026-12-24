// The download control of both export pages. A plain <a> or GET form, not the i18n Link: the
// target is a route handler returning a file, so it must be a real navigation -- which is also
// why `href` arrives with the basePath already added (Next only prefixes Link/router.push/next-image).

type Props = {
  href: string;
  label: string;
  buttonClassName?: string;
  /** The dev/QA reading copy option; left out when there is no source layer to read. `warning`:
   * what the copy holds that the customer file does not, and that it is not for the customer. */
  reading?: { label: string; hint: string; warning: string };
};

export function ExportDownload({ href, label, buttonClassName, reading }: Props) {
  const className = ['btn btn-primary self-start', buttonClassName].filter(Boolean).join(' ');
  if (!reading) {
    return (
      <a href={href} className={className}>
        {label}
      </a>
    );
  }
  // Unticked, the form requests `href` with a bare "?"; ticked, `?reading=1`. No client JS.
  return (
    <form method="get" action={href} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="reading" value="1" className="mt-1" aria-describedby="export-reading-hint export-reading-warning" />
          <span>{reading.label}</span>
        </label>
        <p id="export-reading-hint" className="text-xs text-ink-faint">
          {reading.hint}
        </p>
        <p id="export-reading-warning" className="text-xs text-warning-text">
          {reading.warning}
        </p>
      </div>
      <button type="submit" className={className}>
        {label}
      </button>
    </form>
  );
}
