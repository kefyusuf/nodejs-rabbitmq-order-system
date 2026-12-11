import { describe, expect, it } from 'vitest';
import { envSchema } from '../../../src/shared/config/env';

const base = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/orders',
  RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
};

describe('envSchema', () => {
  it('parses SMTP_SECURE "false" as false (no boolean coercion)', () => {
    expect(envSchema.parse({ ...base, SMTP_SECURE: 'false' }).SMTP_SECURE).toBe(
      false,
    );
    expect(envSchema.parse({ ...base, SMTP_SECURE: 'true' }).SMTP_SECURE).toBe(
      true,
    );
  });

  it('rejects malformed connection URLs', () => {
    expect(() =>
      envSchema.parse({ ...base, DATABASE_URL: 'not-a-url' }),
    ).toThrow();
    expect(() => envSchema.parse({ ...base, RABBITMQ_URL: '::bad' })).toThrow();
  });

  const productionApi = {
    ...base,
    NODE_ENV: 'production',
    SERVICE_ROLE: 'api',
    DEMO_TOKEN_PASSWORD: 'long-enough-password',
  };

  it('requires a 32+ character JWT secret in production (api only)', () => {
    expect(() =>
      envSchema.parse({ ...productionApi, JWT_SECRET: 'too-short' }),
    ).toThrow();
    expect(() =>
      envSchema.parse({
        ...productionApi,
        JWT_SECRET: 'dev-insecure-change-me',
      }),
    ).toThrow();
    expect(
      envSchema.parse({ ...productionApi, JWT_SECRET: 'a'.repeat(32) })
        .JWT_SECRET,
    ).toHaveLength(32);
    // Workers don't verify JWTs: no secret needed to boot in production.
    expect(envSchema.parse({ ...base, NODE_ENV: 'production' }).NODE_ENV).toBe(
      'production',
    );
  });

  it('requires DEMO_TOKEN_PASSWORD for the api in production', () => {
    expect(() =>
      envSchema.parse({
        ...productionApi,
        JWT_SECRET: 'a'.repeat(32),
        DEMO_TOKEN_PASSWORD: undefined,
      }),
    ).toThrow();
  });

  it('requires the postgres store in production', () => {
    expect(() =>
      envSchema.parse({
        ...productionApi,
        JWT_SECRET: 'a'.repeat(32),
        STORE: 'in-memory',
      }),
    ).toThrow();
  });

  it('parses TRUST_PROXY explicitly', () => {
    expect(envSchema.parse({ ...base, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(
      true,
    );
    expect(envSchema.parse({ ...base }).TRUST_PROXY).toBe(false);
  });

  it('requires SMTP_HOST when MAIL_MODE is smtp', () => {
    expect(() => envSchema.parse({ ...base, MAIL_MODE: 'smtp' })).toThrow();
    expect(
      envSchema.parse({ ...base, MAIL_MODE: 'smtp', SMTP_HOST: 'smtp.local' })
        .SMTP_HOST,
    ).toBe('smtp.local');
  });
});
