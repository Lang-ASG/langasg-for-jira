import type { Role } from '../contracts';
import type { Manifest } from './evidence';

export const WEEK = 7 * 24 * 60 * 60 * 1000;
export const ROUND_PREFIX = 'round:v1:';
export const ballotKey = (id: string, role: Role) => `vote:v1:${id}:${role}`;
export const reportKey = (id: string) => `report:v1:${id}`;

export interface Round {
  id: string;
  manifest: Manifest;
  opened: number;
  deadline: number;
}

// The short-lived, identity-free seal competes with a delayed round claim
// under the same key. Its zero deadline excludes it from reporting.
export type RoundRecord = Round | { sealed: true; deadline: 0 };

export interface Entry<T> {
  value: T;
  createdAt: number;
  expiresAt: number;
}

// Reads used for admission must be point lookups. The query index is eventually
// consistent and is used only for privacy discovery.
export interface Store {
  get<T>(key: string): Promise<Entry<T> | undefined>;
  put(key: string, value: object, ttlSeconds: number, policy: 'FAIL_IF_EXISTS' | 'OVERRIDE'): Promise<void>;
  remove(keys: string[]): Promise<void>;
  rounds(cursor?: string): Promise<{ keys: string[]; nextCursor?: string }>;
}

export function ttl(deadline: number, now: number): number {
  const seconds = Math.ceil((deadline - now) / 1000);
  if (seconds <= 0) throw new Error('Expired review');
  return seconds;
}
