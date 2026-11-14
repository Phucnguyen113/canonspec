'use client';

import type { ReactNode } from 'react';
import { useRealtimeUrl } from './use-realtime-url';
import { RealtimeProvider } from './realtime-provider';

/** The project page's realtime room: the screen list refreshes on events and shows who is on which screen. */
export function ProjectRealtime({ projectId, selfUserId, children }: { projectId: string; selfUserId: string; children: ReactNode }) {
  const url = useRealtimeUrl();
  return (
    <RealtimeProvider url={url} room={`project:${projectId}`} selfUserId={selfUserId}>
      {children}
    </RealtimeProvider>
  );
}
