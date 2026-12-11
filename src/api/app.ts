import Fastify, { FastifyHttpOptions } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { orderRoutes } from './routes/orders';
import { inventoryRoutes } from './routes/inventory';
import authPlugin from './plugins/auth';
import {
  httpRequestDurationSeconds,
  registry,
} from '../shared/observability/metrics';
import { loggerOptions } from '../shared/observability/logger';
import { env } from '../shared/config/env';
import { prisma } from '../shared/db/prisma';
import { initTracing } from '../shared/observability/tracing';
import { z } from 'zod';

export interface BuildAppOptions {
  logger?: FastifyHttpOptions<never>['logger'];
}

async function checkDatabase(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export async function buildApp(options: BuildAppOptions = {}) {
  initTracing('order-api');

  const app = Fastify({
    // 1 MiB request body cap (orders never exceed this).
    bodyLimit: 1_048_576,
    logger: options.logger ?? loggerOptions,
  });

  // Baseline security headers on every response (the API serves JSON only,
  // so a deny-all CSP / framing policy costs nothing).
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'",
    );
    if (env.NODE_ENV === 'production') {
      reply.header(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains',
      );
    }
    return payload;
  });

  app.addHook('onResponse', (request, reply, done) => {
    const duration = reply.elapsedTime / 1000;
    httpRequestDurationSeconds.observe(
      {
        method: request.method,
        route: request.routeOptions.url ?? 'unknown',
        status: reply.statusCode,
      },
      duration,
    );
    done();
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'order-api',
    timestamp: new Date().toISOString(),
  }));

  // Prometheus scrape endpoint (public, no auth).
  app.get('/metrics', async (_request, reply) => {
    reply.header('Content-Type', registry.contentType);
    return registry.metrics();
  });

  // Liveness: the process is up. Readiness: the database is reachable.
  // The API only persists orders (the outbox relay owns broker publishing),
  // so readiness deliberately does not depend on RabbitMQ — otherwise this
  // process, which never opens a broker channel, would always report 503.
  app.get('/ready', async (_request, reply) => {
    const dbOk = await checkDatabase();
    if (!dbOk) {
      reply.code(503);
      return {
        status: 'error',
        database: false,
        timestamp: new Date().toISOString(),
      };
    }
    return {
      status: 'ok',
      service: 'order-api',
      database: true,
      timestamp: new Date().toISOString(),
    };
  });

  await app.register(cors, {
    // No CORS by default; browsers are blocked unless CORS_ORIGIN is set.
    origin: env.CORS_ORIGIN
      ? env.CORS_ORIGIN.split(',')
          .map((origin) => origin.trim())
          .filter(Boolean)
      : false,
  });
  // Global request cap so a runaway client can't saturate the API.
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
  });

  // `authPlugin` is wrapped with fastify-plugin, so its decorators (`jwt`,
  // `authenticate`) leak to the root app and are visible to the order routes.
  await app.register(authPlugin);

  // Demo token issuer. In production, exchange real credentials here.
  // Tokens expire after one hour; the body is validated like every other
  // route instead of trusting an arbitrary `sub`.
  const tokenRequestSchema = z.object({
    username: z.string().trim().min(1).max(64),
  });
  app.post('/auth/token', async (request, reply) => {
    const parsed = tokenRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
    }
    const token = app.jwt.sign(
      { sub: parsed.data.username },
      { expiresIn: '1h' },
    );
    return { token, expiresIn: 3600 };
  });

  await app.register(orderRoutes);
  await app.register(inventoryRoutes);

  return app;
}
