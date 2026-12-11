import { CreateOrderInput, OrderItem, OrderStatus } from '../types/order.js';

/**
 * Storage-agnostic order persistence contract.
 *
 * beginner  : InMemoryOrderStore       (single process, no external deps)
 * mid       : + RedisOrderStore        (ioredis)
 * hero      : + PostgresOrderStore     (@prisma/client)
 *
 * The `STORE` env value selects the active adapter.
 */
export interface OrderRecord {
  id: string;
  customerName: string;
  items: OrderItem[];
  totalAmount: number;
  status: OrderStatus;
  createdAt: Date;
  updatedAt: Date;
}

/** An event to persist in the transactional outbox with a status change. */
export interface OutboxEventInput {
  type: string;
  payload: unknown;
  /** Deterministic outbox row id / broker messageId (dedupes redeliveries). */
  messageId: string;
}

export interface OrderStore {
  create(input: CreateOrderInput): Promise<OrderRecord>;
  findById(id: string): Promise<OrderRecord | null>;
  /** Bounded listing (newest first); adapters must honour limit/offset. */
  findAll(limit?: number, offset?: number): Promise<OrderRecord[]>;
  updateStatus(id: string, status: OrderStatus): Promise<OrderRecord>;
  /**
   * Atomically change the order status AND enqueue the saga events.
   * The Postgres adapter writes both in one transaction (the relay then
   * publishes); demo adapters update then publish directly.
   */
  updateStatusWithOutbox(
    id: string,
    status: OrderStatus,
    events: OutboxEventInput[],
  ): Promise<OrderRecord>;
}
