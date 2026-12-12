import { randomBytes } from 'node:crypto';

export type IdPrefix = 'usr' | 'key' | 'ep' | 'evt' | 'dlv' | 'att';

/**
 * Prefixed, time-sortable IDs, e.g. `evt_m4x9k2p0a1b2c3d4e5f6a7b8`.
 * The base36 millisecond timestamp keeps IDs roughly ordered by creation,
 * so `_id` works as a pagination cursor. 12 random bytes make collisions negligible.
 */
export function newId(prefix: IdPrefix): string {
  const time = Date.now().toString(36).padStart(9, '0');
  return `${prefix}_${time}${randomBytes(12).toString('hex')}`;
}

export function hasPrefix(id: string, prefix: IdPrefix): boolean {
  return id.startsWith(`${prefix}_`);
}
