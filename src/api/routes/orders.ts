import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createOrderSchema } from '../../shared/types/order.js';
import { orderRepository } from '../../shared/repositories/order.repository.js';
import { ordersCreatedTotal } from '../../shared/observability/metrics.js';
import { trace } from '@opentelemetry/api';

const tracer = trace.getTracer('order-api');

/** Bounded listing: `GET /orders?limit=100&offset=0` (defaults 100/0, max 1000). */
export const listOrdersQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

export async function orderRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/orders',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const parsed = createOrderSchema.safeParse(request.body);

      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation failed',
          details: parsed.error.flatten(),
        });
      }

      const order = await tracer.startActiveSpan(
        'createOrder',
        async (span) => {
          try {
            const created = await orderRepository.create(parsed.data);
            span.setAttribute('order.id', created.id);
            return created;
          } finally {
            span.end();
          }
        },
      );

      ordersCreatedTotal.inc();

      // The event is persisted in the outbox (transactional outbox pattern);
      // a separate relay service publishes it to RabbitMQ. The order stays
      // PENDING until the worker processes it.
      return reply.status(201).send({ ...order, eventStored: true });
    },
  );

  app.get(
    '/orders/:id',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const order = await orderRepository.findById(id);

      if (!order) {
        return reply.status(404).send({ error: 'Order not found' });
      }

      return reply.send(order);
    },
  );

  app.get(
    '/orders',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const parsed = listOrdersQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation failed',
          details: parsed.error.flatten(),
        });
      }
      const orders = await orderRepository.findAll(
        parsed.data.limit,
        parsed.data.offset,
      );
      return reply.send(orders);
    },
  );
}
