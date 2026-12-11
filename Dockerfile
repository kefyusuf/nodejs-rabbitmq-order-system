FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS base
WORKDIR /app
# Standardize on npm 11 (the version that generates the lockfile): npm 10
# bundled with node:22-alpine re-resolves typescript-eslint's optional
# @typescript/native nightly peer and rejects the lockfile on `npm ci`.
# See .github/workflows/ci.yml and engines.npm in package.json.
RUN npm install --global npm@11

FROM base AS deps
COPY package.json package-lock.json* ./
# The root `postinstall` runs `prisma generate`, which needs the schema and
# config present — without these the install (and the whole build) fails.
COPY prisma ./prisma
COPY prisma.config.ts ./prisma.config.ts
# Reproducible install from the lockfile (never float on `npm install`).
RUN npm ci

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate
RUN npm run build

FROM base AS runner
ENV NODE_ENV=production
# tini as PID 1: forwards signals to the app (graceful shutdown) and reaps
# zombies — a bare `node` PID 1 does neither reliably.
RUN apk add --no-cache tini
COPY package.json package-lock.json* ./
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
# Install only production dependencies (prisma is a runtime dep so migrations
# still work via the entrypoint). This keeps dev tooling out of the image.
RUN npm ci --omit=dev \
  && npx prisma generate
COPY --from=builder /app/dist ./dist
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh \
  && addgroup -S nodejs \
  && adduser -S nodejs -G nodejs \
  && chown -R nodejs:nodejs /app /entrypoint.sh

USER nodejs
EXPOSE 3000
ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
