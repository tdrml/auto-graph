# Stage 1: Build
FROM node:22-slim AS builder

WORKDIR /app

# Install pnpm
RUN npm install -g pnpm

# Copy workspace config and manifests
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/worker/package.json packages/worker/

# Install dependencies (shamefully-hoist for flat node_modules in Docker)
RUN pnpm install --frozen-lockfile --shamefully-hoist

# Copy source files
COPY packages/core/src packages/core/src
COPY packages/core/tsconfig.json packages/core/
COPY packages/worker/src packages/worker/src
COPY packages/worker/tsconfig.json packages/worker/

# Build core first, then worker
RUN pnpm --filter @auto-graph/core build && pnpm --filter @auto-graph/worker build

# Stage 2: Runtime
FROM node:22-slim AS runtime

# Install system dependencies: git, curl, ca-certificates
RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Install GitHub CLI
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | \
    dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg && \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | \
    tee /etc/apt/sources.list.d/github-cli.list > /dev/null && \
    apt-get update && \
    apt-get install -y --no-install-recommends gh && \
    rm -rf /var/lib/apt/lists/*

# Install Claude Code CLI globally
RUN npm install -g @anthropic-ai/claude-code

WORKDIR /app

# Copy built worker artifacts
COPY --from=builder /app/packages/worker/dist ./dist

# Copy node_modules needed at runtime
COPY --from=builder /app/node_modules ./node_modules

# Ensure @auto-graph/core is resolvable (pnpm symlinks may not survive COPY)
COPY --from=builder /app/packages/core/package.json ./node_modules/@auto-graph/core/package.json
COPY --from=builder /app/packages/core/dist ./node_modules/@auto-graph/core/dist

# Run as non-root user
RUN useradd -m -u 1001 worker && chown -R worker:worker /app
USER worker

ENTRYPOINT ["node", "dist/entrypoint.js"]
