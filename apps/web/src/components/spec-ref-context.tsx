'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { refTargetPath, type RefKey, type SpecRefTarget, type UiLocale } from '@screen-spec/shared';
import { withBasePath } from '@/lib/base-path';

/** What every chip, the `@` picker and the board's broken-ref tags read. Provided by the page
 * (curate, shared-specs) around everything that edits spec logic, so an item panel and the
 * board rows agree on which refs are broken. */
export interface SpecRefsValue {
  projectId: string;
  // The screen being authored (curate); absent on project-wide pages.
  screenId?: string;
  locale: UiLocale;
  languages: readonly string[];
  // Content language for picker labels: the UI locale when the project writes in it.
  language: string;
  targets: Record<string, SpecRefTarget>;
  isBroken(key: RefKey): boolean;
  register(target: SpecRefTarget): void;
  hrefFor(target: SpecRefTarget): string;
}

const SpecRefsContext = createContext<SpecRefsValue | null>(null);

export function useSpecRefs(): SpecRefsValue | null {
  return useContext(SpecRefsContext);
}

export function SpecRefProvider({
  projectId,
  screenId,
  locale,
  languages,
  primaryLanguage,
  initialTargets,
  resolvedKeys,
  surface = 'curate',
  children,
}: {
  projectId: string;
  // The screen being authored, so the `@` picker ranks this screen's `BR-n` first.
  screenId?: string;
  locale: UiLocale;
  languages: string[];
  primaryLanguage: string;
  initialTargets: Record<string, SpecRefTarget>;
  // Keys the page tried to resolve. Only these can be called broken: a ref typed after load
  // registers its target when it is picked, and one that arrived another way (a fan-out, a
  // restore) is shown by its stored label rather than wrongly flagged.
  resolvedKeys: RefKey[];
  // Where a ref opens: authoring pages (curate, shared specs) stay on curate; reading pages
  // (guide, flows) open the viewer, falling back to curate for items the export would not show.
  surface?: 'curate' | 'view';
  children: ReactNode;
}) {
  const [targets, setTargets] = useState(initialTargets);
  const resolved = useMemo(() => new Set(resolvedKeys), [resolvedKeys]);
  const register = useCallback((target: SpecRefTarget) => {
    setTargets((prev) => (prev[target.key] ? prev : { ...prev, [target.key]: target }));
  }, []);
  const value = useMemo<SpecRefsValue>(
    () => ({
      projectId,
      screenId,
      locale,
      languages,
      language: languages.includes(locale) ? locale : primaryLanguage,
      targets,
      isBroken: (key) => resolved.has(key) && !targets[key],
      register,
      hrefFor: (target) => withBasePath(refTargetPath(target, { projectId, locale, surface })),
    }),
    [projectId, screenId, locale, languages, primaryLanguage, targets, resolved, register, surface],
  );
  return <SpecRefsContext.Provider value={value}>{children}</SpecRefsContext.Provider>;
}
