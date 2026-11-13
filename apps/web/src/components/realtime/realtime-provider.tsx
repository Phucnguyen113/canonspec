'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useToast } from '@/components/ui/toast';
import {
  STABLE_AFTER_MS,
  TOAST_WINDOW_MS,
  coalesceToasts,
  createRefreshScheduler,
  decideReconnect,
  shouldRefreshOnOpen,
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
  /** "#12 Name" for an item of this screen, when the page provided labels. */
  describeNode(nodeId: string): string | null;
};

const PING_MS = 15_000;
const PRESENCE_DEBOUNCE_MS = 150;

const RealtimeContext = createContext<RealtimeApi>({
  status: 'off',
  members: [],
  projectScreens: {},
  sendPresence: () => {},
  lastSaveBy: () => null,
  selfUserId: '',
  describeNode: () => null,
});

const noLabel = () => null;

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
  // Set when the server refused this room (access revoked): no more presence until a fresh join succeeds.
  const forbiddenRef = useRef(false);

  const send = useCallback((msg: ClientMessage) => {
    const ws = socketRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);

  const sendPresence = useCallback(
    (state: PresenceState) => {
      // Only screen rooms carry presence state.
      if (!room.startsWith('screen:')) return;
      presenceRef.current = state;
      if (forbiddenRef.current) return;
      if (presenceTimer.current) clearTimeout(presenceTimer.current);
      presenceTimer.current = setTimeout(() => {
        presenceTimer.current = null;
        if (forbiddenRef.current) return;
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
    let stable = false;
    let stableTimer: ReturnType<typeof setTimeout> | null = null;
    const toasts = room.startsWith('screen:');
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
        case 'other':
          message = tr(`${spec.what}Changed${spec.agent ? 'Agent' : ''}` as 'acChanged', { name });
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
      // Project rooms only refresh; toasts and "saved by" belong to the screen page.
      if (!toasts) return;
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
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        // A malformed URL must not take the page down, and retrying cannot fix it.
        setStatus('off');
        return;
      }
      socketRef.current = ws;
      stable = false;
      const markStable = () => {
        stable = true;
        attempt = 0;
      };

      ws.onopen = () => {
        // Events published while the socket was down are gone for good; catch up with the server.
        if (shouldRefreshOnOpen(everOpened)) scheduler.flush();
        everOpened = true;
        forbiddenRef.current = false;
        setStatus('online');
        send({ t: 'join', room });
        if (presenceRef.current && room.startsWith('screen:')) send({ t: 'presence', room, state: presenceRef.current });
        pingTimer = setInterval(() => send({ t: 'ping' }), PING_MS);
        stableTimer = setTimeout(markStable, STABLE_AFTER_MS);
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
          markStable();
          if ('members' in msg) setMembers(msg.members);
          else setProjectScreens(msg.screens);
        } else if (msg.t === 'event') {
          onEvent(msg.event);
        } else if (msg.t === 'resync') {
          scheduler.flush();
        } else if (msg.t === 'error' && msg.code === 'forbidden') {
          // Access was revoked: stop showing and sending presence for this room, keep the socket (no retry loop).
          forbiddenRef.current = true;
          if (presenceTimer.current) clearTimeout(presenceTimer.current);
          presenceTimer.current = null;
          setMembers([]);
          setProjectScreens({});
        }
      };

      ws.onclose = (e) => {
        if (socketRef.current === ws) socketRef.current = null;
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = null;
        if (stableTimer) clearTimeout(stableTimer);
        stableTimer = null;
        if (disposed) return;
        setMembers([]);
        setProjectScreens({});
        const decision = decideReconnect(e.code, attempt, stable);
        if (decision.action === 'stop') {
          setStatus('off');
          return;
        }
        attempt = decision.attempt;
        setStatus('reconnecting');
        retryTimer = setTimeout(connect, decision.delayMs);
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
      if (stableTimer) clearTimeout(stableTimer);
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
    () => ({ status, members, projectScreens, sendPresence, lastSaveBy, selfUserId, describeNode: describeNode ?? noLabel }),
    [status, members, projectScreens, sendPresence, lastSaveBy, selfUserId, describeNode],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}
