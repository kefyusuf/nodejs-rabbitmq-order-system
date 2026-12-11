import { randomUUID } from 'node:crypto';
import { calculateOrderTotal } from '../domain/order.js';
import { publishMessage } from '../messaging/publisher.js';
import { CreateOrderInput, OrderStatus } from '../types/order.js';
import { OrderRecord, OrderStore, OutboxEventInput } from './OrderStore.js';

function clone(order: OrderRecord): OrderRecord {
  return {
    ...order,
    items: order.items.map((item) => ({ ...item })),
  };
}

/**
 * Lightweight store for the single-process beginner tier and unit tests.
 * Not shared across processes — in beginner, api + worker run in one Node
 * process so this map is shared memory.
 */
export class InMemoryOrderStore implements OrderStore {
  private readonly orders = new Map<string, OrderRecord>();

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
    this.orders.set(order.id, clone(order));
    return clone(order);
  }

  async findById(id: string): Promise<OrderRecord | null> {
    const found = this.orders.get(id);
    return found ? clone(found) : null;
  }

  async findAll(limit = 100, offset = 0): Promise<OrderRecord[]> {
    return Array.from(this.orders.values())
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(offset, offset + limit)
      .map(clone);
  }

  async updateStatus(id: string, status: OrderStatus): Promise<OrderRecord> {
    const order = this.orders.get(id);
    if (!order) {
      throw new Error(`Order not found: ${id}`);
    }
    order.status = status;
    order.updatedAt = new Date();
    return clone(order);
  }

  async updateStatusWithOutbox(
    id: string,
    status: OrderStatus,
    events: OutboxEventInput[],
  ): Promise<OrderRecord> {
    // Demo tier: no transactional store, so update then publish directly
    // (the Postgres adapter — enforced in production — is atomic).
    const order = await this.updateStatus(id, status);
    for (const event of events) {
      await publishMessage(event.type, event.payload, event.messageId);
    }
    return order;
  }
}
