import { ROUND_PREFIX, type Store, type Entry } from '../src/review/storage';

// Atomic conditional insert and strongly consistent point reads. Expired values
// deliberately remain visible so tests can't accidentally rely on TTL deletion.
export class FakeStore implements Store {
  time = Date.parse('2026-12-19T12:00:00Z');
  data = new Map<string, Entry<unknown>>();
  pages = 0;
  writes = 0;
  now = () => this.time;
  async get<T>(key: string) {
    return structuredClone(this.data.get(key)) as Entry<T> | undefined;
  }
  async put(key: string, value: object, seconds: number, policy: 'FAIL_IF_EXISTS' | 'OVERRIDE') {
    if (policy === 'FAIL_IF_EXISTS' && this.data.has(key)) throw new Error('Occupied');
    this.data.set(key, { createdAt: this.time, expiresAt: this.time + seconds * 1000, value: structuredClone(value) });
    this.writes++;
  }
  async remove(keys: string[]) {
    for (const key of keys) this.data.delete(key);
  }
  async rounds(cursor = '0') {
    this.pages++;
    const all = [...this.data.keys()].filter(key => key.startsWith(ROUND_PREFIX));
    const start = Number(cursor);
    const keys = all.slice(start, start + 5);
    return { keys, nextCursor: start + 5 < all.length ? String(start + 5) : undefined };
  }
}
