# Contributing

## Prerequisites

- Node.js `^22.22.0 || ^24.0.0 || >=26.0.0` with **npm ≥ 11** (see `engines`
  in `package.json`; Node 22 bundles npm 10, which rejects the lockfile —
  run `npm install --global npm@11` first). Node 22 LTS is what CI and the
  Docker images use.
- Docker (Compose + Testcontainers) for the full stack and e2e tests.

## Setup

```bash
cp .env.example .env   # adjust hosts for local (non-Docker) development
npm install            # runs `prisma generate` via postinstall
docker compose up -d postgres rabbitmq
npx prisma migrate dev
npm run dev:api        # plus dev:worker / dev:inventory / dev:notification / dev:relay
```

Or run everything under Docker: `docker compose up -d --build`
(see [README.md](./README.md) for the port map).

## Checks (must pass before opening a PR)

```bash
npm run lint           # ESLint
npm run format:check   # Prettier (run `npm run format` to fix)
npm run build          # TypeScript -> dist/
npm test               # unit tests
npm run test:e2e       # Testcontainers end-to-end (needs Docker)
```

## Conventions

- **Commits/PRs:** Conventional Commits (`feat:`, `fix:`, `chore:`, `security:`).
  Branches: `fix/<slug>`, `feat/<slug>`, `chore/<slug>`.
- **Code style:** TypeScript strict mode, Prettier (80 cols, single quotes),
  structured logging via the shared pino `logger` (no `console.*` in `src/`).
- **Boundaries:** runtime payloads crossing a process boundary (HTTP bodies,
  RabbitMQ messages) are validated with zod schemas; errors follow the
  existing shapes (`{ error, details }` for validation failures).
- **Dependencies:** prefer updating the lockfile over hand-editing it; run
  `npm audit` and keep production dependencies at zero known vulnerabilities.
  New `overrides` entries need a justification (upstream pin vs. patched
  version) in the PR description.

## Security

Please report vulnerabilities privately — see [SECURITY.md](./SECURITY.md).
Never commit real secrets; `.env.example` placeholders only.
