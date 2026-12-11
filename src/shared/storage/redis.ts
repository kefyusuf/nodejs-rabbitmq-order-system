import { randomUUID } from 'node:crypto';
import IORedis from 'ioredis';
import type { Redis as RedisInstance } from 'ioredis';

// ioredis ships CJS with `module.exports = Redis`: the default import is the
// constructor at runtime, but under NodeNext its types describe the module
// namespace. Bind the typed constructor explicitly (type-only named import
// is erased, so no runtime named-export lookup happens).
const RedisCtor = IORedis as unknown as new (url: string) => RedisInstance;
import { calculateOrderTotal } from '../domain/order.js';
import { publishMessage } from '../messaging/publisher.js';
import { CreateOrderInput, OrderStatus } from '../types/order.js';
import { OrderRecord, OrderStore, OutboxEventInput } from './OrderStore.js';

const INDEX_KEY = 'orders:index';
const ORDER_KEY = (id: string) => `order:${id}`;

function serialize(order: OrderRecord): string {
  return JSON.stringify(order);
}

function deserialize(raw: string | null): OrderRecord | null {
  if (!raw) return null;
  const parsed = JSON.parse(raw) as Omit<
    OrderRecord,
    'createdAt' | 'updatedAt'
  > & {
    createdAt: string;
    updatedAt: string;
  };
  return {
    ...parsed,
    createdAt: new Date(parsed.createdAt),
    updatedAt: new Date(parsed.updatedAt),
  };
}

/**
 * Mid-tier persistence backed by Redis (ioredis).
 * Multi-process safe: api and worker can run in separate processes because
 * state lives in an external store.
 */
export class RedisOrderStore implements OrderStore {
  private readonly client: RedisInstance;

  constructor(url: string) {
    this.client = new RedisCtor(url);
  }

  async create(input: CreateOrderInput): Promise<OrderRecord> {
    const now = new Date();
    const order: OrderRecord = {
      id: randomUUID(),
      customerName: input.customerName,
      items: input.items,
      totalAmount: calculateOrderTotal(input.items),
      status: 'PENDING',
      createdAt: now,
      updatedAt: now,
    };
    const pipe = this.client.multi();
    pipe.set(ORDER_KEY(order.id), serialize(order));
    pipe.zadd(INDEX_KEY, now.getTime(), order.id);
    await pipe.exec();
    return order;
  }

  async findById(id: string): Promise<OrderRecord | null> {
    const raw = await this.client.get(ORDER_KEY(id));
    return deserialize(raw);
  }

  async findAll(limit = 100, offset = 0): Promise<OrderRecord[]> {
    const ids = await this.client.zrevrange(
      INDEX_KEY,
      offset,
      offset + limit - 1,
    );
    if (ids.length === 0) return [];
    const raws = await this.client.mget(...ids.map(ORDER_KEY));
    return raws
      .map((raw): OrderRecord | null =>
        raw !== null ? deserialize(raw) : null,
      )
      .filter((o): o is OrderRecord => o !== null);
  }

  async updateStatus(id: string, status: OrderStatus): Promise<OrderRecord> {
    const key = ORDER_KEY(id);
    const raw = await this.client.get(key);
    const order = deserialize(raw);
    if (!order) {
      throw new Error(`Order not found: ${id}`);
    }
    order.status = status;
    order.updatedAt = new Date();
    await this.client.set(key, serialize(order));
    return order;
  }

  async updateStatusWithOutbox(
    id: string,
    status: OrderStatus,
    events: OutboxEventInput[],
  ): Promise<OrderRecord> {
    // Demo tier: update then publish directly (see in-memory adapter).
    const order = await this.updateStatus(id, status);
    for (const event of events) {
      await publishMessage(event.type, event.payload, event.messageId);
    }
    return order;
  }
}
