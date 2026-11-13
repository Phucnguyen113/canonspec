'use client';

import { useState, type ReactNode } from 'react';

export type DesignSourceTab = 'figma' | 'html' | 'image';

/** Tab switcher over the three "add a design" forms. The panels are rendered by the page and
 * passed in; every panel stays mounted so a half-filled form survives a tab switch. */
export function DesignSourceTabs({
  defaultTab,
  labels,
  panels,
}: {
  defaultTab: DesignSourceTab;
  labels: Record<DesignSourceTab, string>;
  panels: Record<DesignSourceTab, ReactNode>;
}) {
  const [tab, setTab] = useState<DesignSourceTab>(defaultTab);
  const order: DesignSourceTab[] = ['figma', 'html', 'image'];
  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" className="flex gap-2">
        {order.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`design-source-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`design-source-panel-${id}`}
            onClick={() => setTab(id)}
            className={tab === id ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm'}
          >
            {labels[id]}
          </button>
        ))}
      </div>
      {order.map((id) => (
        <div key={id} role="tabpanel" id={`design-source-panel-${id}`} aria-labelledby={`design-source-tab-${id}`} hidden={tab !== id}>
          {panels[id]}
        </div>
      ))}
    </div>
  );
}
