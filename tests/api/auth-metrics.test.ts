import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { queryRawMock } = vi.hoisted(() => ({ queryRawMock: vi.fn() }));

vi.mock('../../src/shared/db/prisma', () => ({
  prisma: { $queryRaw: queryRawMock, $disconnect: vi.fn() },
  disconnectPrisma: vi.fn(),
}));
vi.mock('../../src/shared/repositories/order.repository', () => ({
  orderRepository: { create: vi.fn(), findById: vi.fn(), findAll: vi.fn() },
}));
vi.mock('../../src/shared/repositories/inventory.repository', () => ({
  inventoryRepository: { list: vi.fn(), getBySku: vi.fn() },
}));

type BuildApp = typeof import('../../src/api/app').buildApp;

let buildApp: BuildApp;

describe('auth/metrics hardening (env-gated)', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    queryRawMock.mockResolvedValue([{ ok: 1 }]);
    vi.stubEnv('DEMO_TOKEN_PASSWORD', 'correct-horse-9');
    vi.stubEnv('METRICS_TOKEN', 'metrics-secret-1');
    ({ buildApp } = await import('../../src/api/app'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('requires the configured password at POST /auth/token', async () => {
    const app = await buildApp({ logger: false });

    const missing = await app.inject({
      method: 'POST',
      url: '/auth/token',
      payload: { username: 'tester' },
    });
    expect(missing.statusCode).toBe(401);

    const wrong = await app.inject({
      method: 'POST',
      url: '/auth/token',
      payload: { username: 'tester', password: 'nope-nope-nope' },
    });
    expect(wrong.statusCode).toBe(401);

    const ok = await app.inject({
      method: 'POST',
      url: '/auth/token',
      payload: { username: 'tester', password: 'correct-horse-9' },
    });
    expect(ok.statusCode).toBe(200);
    expect(typeof ok.json().token).toBe('string');
    await app.close();
  });

  it('requires the metrics token at GET /metrics', async () => {
    const app = await buildApp({ logger: false });

    const open = await app.inject({ method: 'GET', url: '/metrics' });
    expect(open.statusCode).toBe(401);

    const wrong = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer wrong-token-value' },
    });
    expect(wrong.statusCode).toBe(401);

    const ok = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer metrics-secret-1' },
    });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });
});
