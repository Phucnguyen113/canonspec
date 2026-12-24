import type { JSX } from 'preact';

// Hand-drawn 16x16 stroke icons rather than an icon package: the viewer ships as a single
// self-contained bundle with zero network requests (see styles.ts), so a font or sprite
// sheet is not an option and a dependency would be paid for on every export.
//
// They mark the spec rows in the callout card. Each one is decoration beside a text label
// that already says the same thing, so every icon is aria-hidden and the label carries the
// meaning -- nothing here is the only way to read a field.
function Icon({ children }: { children: JSX.Element | JSX.Element[] }) {
  return (
    <svg
      className="sv-field-icon"
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** Required — a ticked circle. */
export const IconRequired = () => (
  <Icon>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M5.6 8.2 7.3 9.9l3.2-3.6" />
  </Icon>
);

/** Min — a floor the value sits on. */
export const IconMin = () => (
  <Icon>
    <path d="M8 2.75v6.5" />
    <path d="M5.2 6.6 8 9.4l2.8-2.8" />
    <path d="M3.5 12.75h9" />
  </Icon>
);

/** Max — a ceiling the value stops at. */
export const IconMax = () => (
  <Icon>
    <path d="M8 13.25v-6.5" />
    <path d="M5.2 9.4 8 6.6l2.8 2.8" />
    <path d="M3.5 3.25h9" />
  </Icon>
);

/** Default — prefilled lines of text. */
export const IconDefault = () => (
  <Icon>
    <path d="M3.25 4.5h9.5" />
    <path d="M3.25 8h6" />
    <path d="M3.25 11.5h9.5" />
  </Icon>
);

/** Format / placeholder — a pattern the value has to match. */
export const IconFormat = () => (
  <Icon>
    <path d="M6.2 2.75 5 13.25" />
    <path d="M11 2.75 9.8 13.25" />
    <path d="M2.9 6h10.2" />
    <path d="M2.9 10h10.2" />
  </Icon>
);

/** Logic — a branch, since this is the field that describes conditional behaviour. */
export const IconLogic = () => (
  <Icon>
    <circle cx="5" cy="3.9" r="1.65" />
    <circle cx="5" cy="12.1" r="1.65" />
    <circle cx="11.4" cy="8" r="1.65" />
    <path d="M5 5.55v4.9" />
    <path d="M6.55 3.9h1.6a1.8 1.8 0 0 1 1.8 1.8v.75" />
  </Icon>
);

/** Source — angle brackets. In front of the links to the source file, which carry their own labels. */
export const IconSource = () => (
  <Icon>
    <path d="M5.5 4.75 2.25 8l3.25 3.25" />
    <path d="M10.5 4.75 13.75 8l-3.25 3.25" />
  </Icon>
);

/** Copy link — two chain links. Beside the "Copy link" label, never on its own. */
export const IconLink = () => (
  <Icon>
    <path d="M6.6 9.4a2.6 2.6 0 0 0 3.7 0l2.1-2.1a2.6 2.6 0 0 0-3.7-3.7l-.6.6" />
    <path d="M9.4 6.6a2.6 2.6 0 0 0-3.7 0L3.6 8.7a2.6 2.6 0 0 0 3.7 3.7l.6-.6" />
  </Icon>
);
