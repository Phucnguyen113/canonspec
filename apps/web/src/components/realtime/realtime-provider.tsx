'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useToast } from '@/components/ui/toast';
import {
  TOAST_WINDOW_MS,
  coalesceToasts,
  createRefreshScheduler,
  nextBackoff,
  type ToastSpec,
} from '@/lib/realtime/client-logic';
import type { ClientMessage, PresenceMember, PresenceState, ScreenEvent, ServerMessage } from '@/lib/realtime/protocol';

export type RealtimeStatus = 'off' | 'connecting' | 'online' | 'reconnecting';
type SaveInfo = { userId: string; name: string; at: number };

export type RealtimeApi = {
  status: RealtimeStatus;
  members: PresenceMember[];
  projectScreens: Record<string, PresenceMember[]>;
  sendPresence(state: PresenceState): void;
  lastSaveBy(nodeId: string): SaveInfo | null;
  selfUserId: string;
};

const PING_MS = 15_000;
const PRESENCE_DEBOUNCE_MS = 150;
const AUTH_CLOSE = 4401;

const RealtimeContext = createContext<RealtimeApi>({
  status: 'off',
  members: [],
  projectScreens: {},
  sendPresence: () => {},
  lastSaveBy: () => null,
  selfUserId: '',
});

export const useRealtime = () => useContext(RealtimeContext);

export function RealtimeProvider({
  url,
  room,
  selfUserId,
  describeNode,
  children,
}: {
  url: string | undefined;
  room: `screen:${string}` | `project:${string}`;
  selfUserId: string;
  describeNode?: (nodeId: string) => string | null;
  children: ReactNode;
}) {
  const t = useTranslations('Realtime');
  const toast = useToast();
  const router = useRouter();

  const [connState, setStatus] = useState<RealtimeStatus>('connecting');
  const status: RealtimeStatus = url ? connState : 'off';
  const [members, setMembers] = useState<PresenceMember[]>([]);
  const [projectScreens, setProjectScreens] = useState<Record<string, PresenceMember[]>>({});
  const [saves, setSaves] = useState<Record<string, SaveInfo>>({});

  // Latest props/callbacks for the long-lived socket handlers, so the socket is not rebuilt on every render.
  const live = useRef({ t, toast, router, describeNode, selfUserId });
  useEffect(() => {
    live.current = { t, toast, router, describeNode, selfUserId };
  });

  const socketRef = useRef<WebSocket | null>(null);
  const presenceRef = useRef<PresenceState | null>(null);
  const presenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const send = useCallback((msg: ClientMessage) => {
    const ws = socketRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);

  const sendPresence = useCallback(
    (state: PresenceState) => {
      // Only screen rooms carry presence state.
      if (!room.startsWith('screen:')) return;
      presenceRef.current = state;
      if (presenceTimer.current) clearTimeout(presenceTimer.current);
      presenceTimer.current = setTimeout(() => {
        presenceTimer.current = null;
        send({ t: 'presence', room, state });
      }, PRESENCE_DEBOUNCE_MS);
    },
    [send, room],
  );

  useEffect(() => {
    if (!url) return;
    let disposed = false;
    let attempt = 0;
    let everOpened = false;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let toastTimer: ReturnType<typeof setTimeout> | null = null;
    let toastBuffer: ScreenEvent[] = [];
    const scheduler = createRefreshScheduler(() => live.current.router.refresh());

    const showToast = (spec: ToastSpec) => {
      const { t: tr, toast: show } = live.current;
      const name = spec.name || tr('someone');
      let message: string;
      switch (spec.kind) {
        case 'item':
          message = tr('edited', { name, item: spec.item ?? tr('oneItem') });
          break;
        case 'items':
          message = tr('editedMany', { name, count: spec.count });
          break;
        case 'bulk':
          message = tr(spec.agent ? 'agentEditedBulk' : 'editedBulk', { name });
          break;
        case 'agent':
          message = tr('agentEdited', { name, count: spec.count });
          break;
        case 'review':
          message = tr('reviewChanged', { name });
          break;
        case 'comment':
          message = tr('commented', { name });
          break;
      }
      show(message, { tone: 'info' });
    };

    const flushToasts = () => {
      toastTimer = null;
      const batch = toastBuffer;
      toastBuffer = [];
      for (const spec of coalesceToasts(batch, live.current.selfUserId, live.current.describeNode)) showToast(spec);
    };

    const onEvent = (event: ScreenEvent) => {
      scheduler.schedule();
      if (event.actor.userId === live.current.selfUserId) return;
      if (event.kind === 'node.updated') {
        const at = Date.now();
        const info = { userId: event.actor.userId, name: event.actor.name, at };
        setSaves((prev) => {
          const next = { ...prev };
          for (const id of event.nodeIds ?? []) next[id] = info;
          return next;
        });
      }
      toastBuffer.push(event);
      if (!toastTimer) toastTimer = setTimeout(flushToasts, TOAST_WINDOW_MS);
    };

    const connect = () => {
      if (disposed) return;
      setStatus(everOpened ? 'reconnecting' : 'connecting');
      const ws = new WebSocket(url);
      socketRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        everOpened = true;
        setStatus('online');
        send({ t: 'join', room });
        if (presenceRef.current && room.startsWith('screen:')) send({ t: 'presence', room, state: presenceRef.current });
        pingTimer = setInterval(() => send({ t: 'ping' }), PING_MS);
      };

      ws.onmessage = (e) => {
        let msg: ServerMessage;
        try {
          msg = JSON.parse(String(e.data)) as ServerMessage;
        } catch {
          return;
        }
        if (msg.t === 'presence') {
          if (msg.room !== room) return;
          if ('members' in msg) setMembers(msg.members);
          else setProjectScreens(msg.screens);
        } else if (msg.t === 'event') {
          onEvent(msg.event);
        } else if (msg.t === 'resync') {
          scheduler.flush();
        }
      };

      ws.onclose = (e) => {
        if (socketRef.current === ws) socketRef.current = null;
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = null;
        if (disposed) return;
        setMembers([]);
        setProjectScreens({});
        if (e.code === AUTH_CLOSE) {
          setStatus('off');
          return;
        }
        setStatus('reconnecting');
        retryTimer = setTimeout(connect, nextBackoff(attempt++));
      };
    };

    connect();

    return () => {
      disposed = true;
      // A different room or url starts from a clean slate.
      setMembers([]);
      setProjectScreens({});
      setSaves({});
      if (pingTimer) clearInterval(pingTimer);
      if (retryTimer) clearTimeout(retryTimer);
      if (toastTimer) clearTimeout(toastTimer);
      if (presenceTimer.current) clearTimeout(presenceTimer.current);
      presenceTimer.current = null;
      scheduler.cancel();
      const ws = socketRef.current;
      socketRef.current = null;
      if (ws) {
        ws.onclose = null;
        ws.onmessage = null;
        ws.close();
      }
    };
  }, [url, room, send]);

  const lastSaveBy = useCallback((nodeId: string) => saves[nodeId] ?? null, [saves]);

  const value = useMemo<RealtimeApi>(
    () => ({ status, members, projectScreens, sendPresence, lastSaveBy, selfUserId }),
    [status, members, projectScreens, sendPresence, lastSaveBy, selfUserId],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}
