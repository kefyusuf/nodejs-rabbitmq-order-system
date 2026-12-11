FROM node:25-alpine AS base
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json* ./
# The root `postinstall` runs `prisma generate`, which needs the schema and
# config present — without these the install (and the whole build) fails.
COPY prisma ./prisma
COPY prisma.config.ts ./prisma.config.ts
# Reproducible install from the lockfile (never float on `npm install`).
# --legacy-peer-deps: typescript-eslint carries an *optional* peer on the
# TypeScript 7 nightly (`@typescript/native@>=7.1.0-dev...`), while this
# repo pins the stable 7.0.2 native compiler in the lockfile. npm 10 (the
# one bundled with node:22-alpine) re-resolves that peer edge and rejects
# the lockfile; npm 11 tolerates it. Harmless here: the install is exactly
# the locked tree, and the runner stage below uses strict `npm ci`.
RUN npm ci --legacy-peer-deps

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
# --legacy-peer-deps for the same typescript-eslint optional-peer reason as
# the deps stage above (npm 10 validates the full locked tree even here).
RUN npm ci --omit=dev --legacy-peer-deps \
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
