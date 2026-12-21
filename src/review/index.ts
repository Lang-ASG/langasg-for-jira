import { privacy } from '@forge/api';
import { kvs, MetadataField, WhereConditions } from '@forge/kvs';
import { reportRetained } from './privacy';
import { reviewService } from './service';
import { ROUND_PREFIX, type Store } from './storage';

export { revisionOf } from './evidence';

// Forge scopes all these operations to the current app installation.
const store: Store = {
  async get<T>(key: string) {
    const record = await kvs.get<T>(key, {
      metadataFields: [MetadataField.CREATED_AT, MetadataField.EXPIRE_TIME],
    });
    if (!record) return;
    const { value, createdAt, expireTime } = record;
    const expiresAt = Date.parse(expireTime ?? '');
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt) || !Number.isFinite(expiresAt)) {
      throw new Error('Missing review storage metadata');
    }
    return { value, createdAt, expiresAt };
  },
  put: (key, value, seconds, keyPolicy) =>
    kvs.set(key, value, { keyPolicy, ttl: { unit: 'SECONDS', value: seconds } }),
  async remove(keys) {
    const transaction = kvs.transact();
    for (const key of keys) transaction.delete(key);
    await transaction.execute();
  },
  async rounds(cursor) {
    const query = kvs.query().where('key', WhereConditions.beginsWith(ROUND_PREFIX)).limit(20);
    const page = await (cursor ? query.cursor(cursor) : query).getMany();
    return { keys: page.results.map(item => item.key), nextCursor: page.nextCursor };
  },
};

export const { review, cast } = reviewService(store);

export async function cleanup(): Promise<void> {
  try {
    // The Forge helper returns account updates but does not expose Cycle-Period.
    const days = Number(process.env.LANGASG_PRIVACY_CYCLE_DAYS ?? '7');
    await reportRetained(store, accounts => privacy.reportPersonalData(accounts), Date.now, days);
  } catch (error) {
    // Surface a failed invocation to operators without disclosing API bodies or account IDs.
    console.error('langasg:privacy_cleanup_failed', error instanceof Error ? error.name : 'unknown');
    throw new Error('Review privacy reporting failed. Check scopes and reporting cadence, then retry.');
  }
}
