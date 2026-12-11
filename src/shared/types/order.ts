import { z } from 'zod';

export const orderItemSchema = z.object({
  productId: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(255),
  quantity: z.number().int().positive().max(10_000),
  unitPrice: z.number().finite().positive().max(1_000_000),
});

/**
 * Largest total the persistence layer accepts: `Decimal(10, 2)` in Prisma
 * (max 99,999,999.99). Rejecting larger totals here keeps an oversized order
 * a clean 400 instead of a database overflow 500.
 */
const MAX_STORABLE_TOTAL = 99_999_999.99;

export const createOrderSchema = z
  .object({
    customerName: z.string().trim().min(1).max(255),
    items: z.array(orderItemSchema).min(1).max(100),
  })
  .superRefine((value, ctx) => {
    const total = value.items.reduce(
      (sum, item) => sum + item.quantity * item.unitPrice,
      0,
    );
    if (total > MAX_STORABLE_TOTAL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items'],
        message: `Order total exceeds the maximum storable amount (${MAX_STORABLE_TOTAL})`,
      });
    }
  });

export type OrderItem = z.infer<typeof orderItemSchema>;
export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export type OrderStatus = 'PENDING' | 'CONFIRMED' | 'FAILED';

// --- Event contracts -----------------------------------------------------
// Wire payloads are validated at each consumer boundary (workers parse with
// these schemas before handling); malformed messages dead-letter immediately
// instead of being cast and retried as poison pills.

const orderIdSchema = z.string().trim().min(1).max(128);

export const orderCreatedEventSchema = z.object({
  orderId: orderIdSchema,
  customerName: z.string().trim().min(1).max(255),
  totalAmount: z.number().finite().nonnegative(),
  items: z.array(orderItemSchema).min(1).max(100),
  createdAt: z.string().min(1),
});

export const orderProcessedEventSchema = z.object({
  orderId: orderIdSchema,
  status: z.enum(['CONFIRMED', 'FAILED']),
  processedAt: z.string().min(1),
});

// Inventory saga events (choreography):
//  - inventory.reserved: all line items reserved successfully
//  - inventory.reservation.failed: at least one line item was out of stock
//  - inventory.release: release previously reserved stock (compensation)
export const inventoryReservedEventSchema = z.object({
  orderId: orderIdSchema,
  customerName: z.string().trim().min(1).max(255),
  totalAmount: z.number().finite().nonnegative(),
  items: z.array(orderItemSchema).min(1).max(100),
});

export const inventoryReservationFailedEventSchema = z.object({
  orderId: orderIdSchema,
  reason: z.string().trim().min(1).max(1024),
  items: z.array(orderItemSchema).min(1).max(100),
});

export const inventoryReleaseEventSchema = z.object({
  orderId: orderIdSchema,
  items: z.array(orderItemSchema).min(1).max(100),
});

export interface OrderCreatedEvent {
  orderId: string;
  customerName: string;
  totalAmount: number;
  items: OrderItem[];
  createdAt: string;
}

export interface OrderProcessedEvent {
  orderId: string;
  status: 'CONFIRMED' | 'FAILED';
  processedAt: string;
}

export interface InventoryReservedEvent {
  orderId: string;
  customerName: string;
  totalAmount: number;
  items: OrderItem[];
}

export interface InventoryReservationFailedEvent {
  orderId: string;
  reason: string;
  items: OrderItem[];
}

export interface InventoryReleaseEvent {
  orderId: string;
  items: OrderItem[];
}
