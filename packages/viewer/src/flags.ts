import { safeStorage } from './show-codes';

// On/off choices of one reader (the `Chữ Nhật` switch, `Mở hết`), kept like the codes switch:
// blocked storage (private mode, sandboxed iframe) leaves them off and working for the session.

export function readFlag(key: string): boolean {
  try {
    return safeStorage()?.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function persistFlag(key: string, on: boolean): void {
  try {
    safeStorage()?.setItem(key, on ? '1' : '0');
  } catch {
    // the switch still works for this session
  }
}
