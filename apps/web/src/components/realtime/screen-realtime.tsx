'use client';

import { useCallback, type ReactNode } from 'react';
import { realtimeUrl } from '@/lib/realtime/client-logic';
import { RealtimeProvider } from './realtime-provider';

/**
 * The screen page's realtime room. A client wrapper because the server page cannot hand
 * `describeNode` (a function) across the boundary: it sends the labels and this builds the lookup.
 */
export function ScreenRealtime({
  screenId,
  selfUserId,
  nodeLabels,
  children,
}: {
  screenId: string;
  selfUserId: string;
  /** "#12 Name" / "BR-3 Name" per node id. */
  nodeLabels: Record<string, string>;
  children: ReactNode;
}) {
  const url = realtimeUrl(process.env.NEXT_PUBLIC_REALTIME_URL, process.env.NEXT_PUBLIC_BASE_PATH);
  const describeNode = useCallback((nodeId: string) => nodeLabels[nodeId] ?? null, [nodeLabels]);
  return (
    <RealtimeProvider url={url} room={`screen:${screenId}`} selfUserId={selfUserId} describeNode={describeNode}>
      {children}
    </RealtimeProvider>
  );
}
