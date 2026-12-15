# Slim production image (~250 MB of node_modules, no Prisma CLI):
# - `prod-deps` installs production dependencies only, with peer deps
#   (@prisma/client's peers: the prisma CLI and typescript) excluded via
#   --legacy-peer-deps and install scripts skipped (the root postinstall
#   `prisma generate` is meaningless in the runner — the compiled client
#   ships in dist/ from the builder; migrations run in the migrate
#   service, see Dockerfile.migrate).
# - The runner stage starts FROM the pristine base image (no global npm
#   upgrade layer, no npm cache) and COPYs with --chown, avoiding the
#   ~450 MB copy-up layer a `chown -R` would create.
FROM node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS base
WORKDIR /app
# Standardize on npm 11 (the version that generates the lockfile): npm 10
# (bundled with Node 22) re-resolves typescript-eslint's optional
# @typescript/native nightly peer and rejects the lockfile on `npm ci`, so
# pin npm 11 explicitly even though the Node 26 base already ships npm 11+.
# See .github/workflows/ci.yml and engines.npm in package.json.
RUN npm install --global npm@11

FROM base AS deps
COPY package.json package-lock.json* ./
# The root `postinstall` runs `prisma generate`, which needs the schema and
# config present — without these the install (and the whole build) fails.
COPY prisma ./prisma
COPY prisma.config.ts ./prisma.config.ts
RUN --mount=type=cache,target=/root/.npm npm ci

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate
RUN npm run build

FROM base AS prod-deps
COPY package.json package-lock.json* ./
RUN --mount=type=cache,target=/root/.npm \
  npm ci --omit=dev --legacy-peer-deps --ignore-scripts

FROM node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS runner
WORKDIR /app
ENV NODE_ENV=production
# tini as PID 1: forwards signals to the app (graceful shutdown) and reaps
# zombies — a bare `node` PID 1 does neither reliably.
RUN apk add --no-cache tini \
  && addgroup -S nodejs \
  && adduser -S nodejs -G nodejs
COPY --from=prod-deps --chown=nodejs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nodejs:nodejs /app/dist ./dist
COPY --chown=nodejs:nodejs package.json ./
COPY --from=builder --chown=nodejs:nodejs /app/prisma ./prisma
COPY --chmod=755 docker/entrypoint.sh /entrypoint.sh

USER nodejs
EXPOSE 3000
ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
