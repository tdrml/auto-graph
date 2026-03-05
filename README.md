# Auto-Graph

Autonomous AI writing orchestration platform that coordinates AI agents to produce complete long-form manuscripts — novels, novellas, short story collections, and non-fiction books — without human intervention.

Auto-Graph manages the full pipeline from premise to finished manuscript: outlining, chapter planning, prose writing, editorial review, revision, continuity checking, and final assembly. All prose lives in a GitHub repository as markdown files, with the platform managing the entire lifecycle through issues, branches, and pull requests.

## How It Works

A user creates a "kickoff" issue on the orchestration repo containing a YAML configuration (premise, genre, style, word count targets, etc.). From there, the pipeline runs autonomously:

```
Kickoff Issue → Bootstrap Project → Create Repo → Generate Outline → Plan Chapters
    → Create Issues → Write Chapters (parallel batches) → Editorial Review
    → Revise (if needed) → Merge → Continuity Check → Next Chapters → Final Review
```

Each chapter goes through a writing loop:

1. **Writer** agent drafts the chapter as a PR
2. **Word count gate** validates compliance
3. **Editor** agent reviews against editorial criteria
4. If rejected: **Reviser** agent incorporates feedback (up to 5 rounds)
5. If approved: PR is merged
6. **Continuity checker** audits cross-chapter consistency
7. Next chapter batch is triggered (respecting narrative dependencies)

Continuity state (character positions, timeline, plot threads, established facts) propagates forward across chapters to maintain narrative coherence at scale.

## Architecture

AWS-native serverless architecture:

- **14 Lambda handlers** — one per pipeline stage, event-driven via SQS FIFO
- **6 ECS Fargate workers** — long-running Claude Code CLI tasks (outliner, planner, writer, editor, reviser, continuity-checker)
- **Step Functions** — orchestrates async ECS polling without busy-wait
- **DynamoDB** — 5 tables (projects, task-graphs, agent-runs, task-outputs, repo-locks)
- **SQS FIFO** — work-item queue with per-project ordering
- **API Gateway** — GitHub webhook ingress
- **EventBridge** — scheduled sweep for stalled agent runs

```
packages/
  core/       # Shared library: config, DynamoDB services, GitHub client, prompts, queue, writing utilities
  lambdas/    # 14 Lambda handlers + integration tests
  worker/     # ECS worker entrypoint + 6 worker types (Docker)
  cdk/        # AWS CDK infrastructure stack
```

## Tech Stack

- **Runtime**: Node.js 22, TypeScript 5.x (strict mode, ESM)
- **Monorepo**: pnpm workspaces
- **Cloud**: AWS Lambda, ECS Fargate, DynamoDB, SQS FIFO, Step Functions, API Gateway, EventBridge, ECR
- **IaC**: AWS CDK v2
- **AI Agent**: Claude Code CLI
- **Testing**: Vitest
- **Validation**: Zod
- **GitHub**: Octokit

## Prerequisites

- Node.js 22+
- pnpm 9+
- Docker (for worker image builds)
- AWS CDK CLI (for deployment)

## Getting Started

```bash
# Install dependencies, build, typecheck, lint, and test
./bootstrap.sh

# Or manually:
pnpm install --frozen-lockfile
pnpm -r run build
```

## Development

```bash
pnpm test                          # Run all tests
pnpm exec vitest --watch           # Watch mode
pnpm lint                          # Lint all packages
cd packages/cdk && cdk diff        # Preview infrastructure changes
cd packages/cdk && cdk deploy      # Deploy to AWS
```

## Documentation

- [High-Level Design](docs/HLD.md) — core purpose, components, data flow, use cases
- [Architecture](docs/ARCHITECTURE.md) — tech stack, data models, API specs, deployment strategy
