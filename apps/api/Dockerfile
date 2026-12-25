# ==========================================
# Stage 1 - Base
# ==========================================
FROM node:24-alpine AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable

WORKDIR /app

# ==========================================
# Stage 2 - Prune Workspace
# ==========================================
FROM base AS pruner

COPY . .

RUN pnpm dlx turbo prune --scope=api --docker

# ==========================================
# Stage 3 - Install Dependencies & Build
# ==========================================
FROM base AS installer

WORKDIR /app

COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/pnpm-lock.yaml ./pnpm-lock.yaml

RUN pnpm install --frozen-lockfile

COPY --from=pruner /app/out/full/ .
COPY turbo.json .

# Generate Prisma Client
RUN pnpm --filter api prisma:generate

# Build API
RUN pnpm exec turbo run build --filter=api...

# ==========================================
# Stage 4 - Production Dependencies Only (P-05)
# ==========================================
FROM base AS prod-deps

WORKDIR /app

COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/pnpm-lock.yaml ./pnpm-lock.yaml

# Install strictly runtime dependencies (no devDependencies/test tooling)
RUN pnpm install --frozen-lockfile --prod

# Copy generated Prisma Client artifacts from installer stage into prod-deps
COPY --from=installer /app/node_modules/.pnpm/@prisma+client* /tmp/prisma-client-gen/
RUN if [ -d /tmp/prisma-client-gen ]; then \
      for dir in /app/node_modules/.pnpm/@prisma+client*; do \
        gen="$(find /tmp/prisma-client-gen -maxdepth 4 -type d -name '.prisma' | head -n 1)"; \
        if [ -n "$gen" ] && [ -d "$dir/node_modules" ]; then \
          cp -r "$gen" "$dir/node_modules/"; \
        fi; \
      done; \
      rm -rf /tmp/prisma-client-gen; \
    fi

# ==========================================
# Stage 5 - Minimal Runtime (P-05)
# ==========================================
FROM node:24-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Create non-root user
RUN addgroup -S nodejs && \
    adduser -S nestjs -G nodejs && \
    mkdir -p /app/uploads && \
    chown -R nestjs:nodejs /app/uploads

# Copy ONLY production dependencies, compiled dist output, package metadata, and prisma schema/migrations
# (excludes apps/api/src, tests, devDependencies, and other workspace source files)
COPY --from=prod-deps --chown=nestjs:nodejs /app/package.json ./package.json
COPY --from=prod-deps --chown=nestjs:nodejs /app/node_modules ./node_modules
COPY --from=prod-deps --chown=nestjs:nodejs /app/apps/api/package.json ./apps/api/package.json
COPY --from=prod-deps --chown=nestjs:nodejs /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=installer --chown=nestjs:nodejs /app/apps/api/dist ./apps/api/dist
COPY --from=installer --chown=nestjs:nodejs /app/apps/api/prisma ./apps/api/prisma

USER nestjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget -q --spider http://localhost:3000/api/v1/health || exit 1

CMD ["node", "apps/api/dist/src/main.js"]
