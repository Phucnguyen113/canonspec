// In-memory presence for the realtime process. Relative imports only.
import type { PresenceMember, PresenceState } from '../src/lib/realtime/protocol';
import { userColor } from '../src/lib/realtime/user-color';

export const PRESENCE_TTL_MS = 45_000;

type Conn = { connectionId: string; userId: string; name: string; image: string | null };
type Entry = Conn & { state?: PresenceState };

const SCREEN_PREFIX = 'screen:';

export class PresenceStore {
  private rooms = new Map<string, Map<string, Entry>>();
  private lastSeen = new Map<string, number>();

  join(room: string, conn: Conn, now: number): void {
    let m = this.rooms.get(room);
    if (!m) this.rooms.set(room, (m = new Map()));
    m.set(conn.connectionId, { ...conn });
    this.lastSeen.set(conn.connectionId, now);
  }

  leave(room: string, connectionId: string): void {
    const m = this.rooms.get(room);
    if (!m) return;
    m.delete(connectionId);
    if (m.size === 0) this.rooms.delete(room);
    this.forgetIfUnused(connectionId);
  }

  /** Returns the rooms the connection was in. */
  leaveAll(connectionId: string): string[] {
    const changed: string[] = [];
    for (const [room, m] of this.rooms) {
      if (m.delete(connectionId)) changed.push(room);
      if (m.size === 0) this.rooms.delete(room);
    }
    this.lastSeen.delete(connectionId);
    return changed;
  }

  setState(room: string, connectionId: string, state: PresenceState, now: number): void {
    if (!room.startsWith(SCREEN_PREFIX)) return;
    const e = this.rooms.get(room)?.get(connectionId);
    if (!e) return;
    e.state = state;
    this.lastSeen.set(connectionId, now);
  }

  touch(connectionId: string, now: number): void {
    if (this.lastSeen.has(connectionId)) this.lastSeen.set(connectionId, now);
  }

  /** Drops connections silent for more than 45 s; returns the rooms that changed. */
  expire(now: number): string[] {
    const changed = new Set<string>();
    for (const [id, seen] of [...this.lastSeen]) {
      if (now - seen > PRESENCE_TTL_MS) for (const r of this.leaveAll(id)) changed.add(r);
    }
    return [...changed];
  }

  members(room: string): PresenceMember[] {
    const m = this.rooms.get(room);
    if (!m) return [];
    return [...m.values()].map((e) => {
      const out: PresenceMember = {
        connectionId: e.connectionId,
        userId: e.userId,
        name: e.name,
        image: e.image,
        color: userColor(e.userId),
      };
      if (e.state) out.state = e.state;
      return out;
    });
  }

  projectSummary(_projectId: string, screenRoomsOfProject: string[]): Record<string, PresenceMember[]> {
    const out: Record<string, PresenceMember[]> = {};
    for (const room of screenRoomsOfProject) {
      const members = this.members(room);
      if (members.length > 0) out[room.slice(SCREEN_PREFIX.length)] = members;
    }
    return out;
  }

  private forgetIfUnused(connectionId: string): void {
    for (const m of this.rooms.values()) if (m.has(connectionId)) return;
    this.lastSeen.delete(connectionId);
  }
}
