import { config as loadEnv } from 'dotenv';
import { z } from 'zod';

loadEnv();

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'production', 'test'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.url(),
    RABBITMQ_URL: z.url(),
    RABBITMQ_EXCHANGE: z.string().trim().min(1).default('orders'),
    STORE: z.enum(['in-memory', 'redis', 'postgres']).default('postgres'),
    REDIS_URL: z.url().default('redis://localhost:6379'),
    // Which process this is. Auth-related production checks below are
    // scoped to the API: workers never verify JWTs, and requiring the
    // secret there would crash otherwise-healthy consumers.
    SERVICE_ROLE: z.string().optional(),
    // Hero: JWT auth + optional OpenTelemetry export.
    JWT_SECRET: z.string().min(1).default('dev-insecure-change-me'),
    // When set, the demo token issuer requires this password (constant-time
    // compared). Required in production for the API service — a real
    // deployment swaps the demo issuer for credential verification.
    DEMO_TOKEN_PASSWORD: z.string().min(8).optional(),
    // When set, GET /metrics requires `Authorization: Bearer <token>`.
    METRICS_TOKEN: z.string().min(1).optional(),
    // Set true only behind a trusted reverse proxy (rate-limit client IPs).
    TRUST_PROXY: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
    // Optional, comma-separated allow-list for browser (CORS) clients. When unset
    // no origins are allowed (API-only).
    CORS_ORIGIN: z.string().optional(),
    // Hero: real email delivery behind the notification worker.
    // `console` logs the message without sending (default, dev/demo).
    // `smtp` sends via a generic SMTP server; `resend` via Resend's SMTP relay.
    MAIL_MODE: z.enum(['console', 'smtp', 'resend']).default('console'),
    MAIL_FROM: z.email().default('orders@example.com'),
    MAIL_TO: z.email().default('customer@example.com'),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    // Parse "true"/"false" explicitly: z.coerce.boolean() would turn the
    // string "false" into true (Boolean("false") === true).
    SMTP_SECURE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    RESEND_API_KEY: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === 'production') {
      if (value.SERVICE_ROLE === 'api') {
        if (
          value.JWT_SECRET === 'dev-insecure-change-me' ||
          value.JWT_SECRET.length < 32
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['JWT_SECRET'],
            message:
              'JWT_SECRET must be at least 32 characters when NODE_ENV is "production"',
          });
        }
        if (!value.DEMO_TOKEN_PASSWORD) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['DEMO_TOKEN_PASSWORD'],
            message:
              'DEMO_TOKEN_PASSWORD must be set when NODE_ENV is "production" (the demo token issuer must not mint tokens for arbitrary usernames)',
          });
        }
      }
      if (value.STORE !== 'postgres') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['STORE'],
          message:
            'STORE must be "postgres" when NODE_ENV is "production" (in-memory/redis adapters are for development tiers)',
        });
      }
    }
    if (value.MAIL_MODE === 'smtp' && !value.SMTP_HOST) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SMTP_HOST'],
        message: 'SMTP_HOST is required when MAIL_MODE is "smtp"',
      });
    }
    if (value.MAIL_MODE === 'resend' && !value.RESEND_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['RESEND_API_KEY'],
        message: 'RESEND_API_KEY is required when MAIL_MODE is "resend"',
      });
    }
  });

export const env = envSchema.parse(process.env);
