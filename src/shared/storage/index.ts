import { env } from '../config/env.js';
import type { OrderStore } from './OrderStore.js';
import { InMemoryOrderStore } from './in-memory.js';
import { RedisOrderStore } from './redis.js';
import { PostgresOrderStore } from './postgres.js';

/**
 * Selects the adapter based on the STORE env value.
 *
 *  in-memory  : beginner (single process)
 *  redis      : mid      (ioredis, multi-process)
 *  postgres   : hero     (Prisma, default)
 */
export function createOrderStore(): OrderStore {
  switch (env.STORE) {
    case 'redis':
      return new RedisOrderStore(env.REDIS_URL);
    case 'postgres':
      return new PostgresOrderStore();
    case 'in-memory':
    default:
      return new InMemoryOrderStore();
  }
}

export const orderStore: OrderStore = createOrderStore();

export type { OrderRecord, OrderStore } from './OrderStore.js';
