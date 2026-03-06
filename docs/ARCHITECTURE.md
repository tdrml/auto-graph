# Auto-Graph — Architecture Document

## 1. Technology Stack with Justifications

### Runtime & Language

| Technology | Choice | Justification |
|---|---|---|
| **Runtime** | Node.js Active LTS (v22) | Current Active LTS with security support through April 2027. Required for native ESM support, stable `fetch`, and modern async primitives used throughout the platform. |
| **Language** | TypeScript 5.x (strict mode, ESM) | Latest stable TypeScript with `verbatimModuleSyntax`, `noUncheckedIndexedAccess`, and full ESM emit. Provides type safety across all four monorepo packages. |
| **Module system** | ESM (`"type": "module"`) | The JavaScript standard module system. CommonJS is legacy; ESM is required by many modern packages and enables tree-shaking in bundlers. |

### Monorepo & Build

| Technology | Choice | Justification |
|---|---|---|
| **Package manager** | pnpm (latest stable v9) | Fast, disk-efficient, strict dependency resolution. Native workspace support. Actively maintained with frequent releases. |
| **Bundler** | esbuild | Used for Lambda bundling. Orders of magnitude faster than Webpack. Native ESM output. Actively maintained. |
| **Testing** | Vitest (latest stable) | Native ESM support, TypeScript-first, Vite-powered. Faster than Jest for ESM projects. Actively maintained with strong community adoption. |
| **Linting/Formatting** | Biome (latest stable) | Single tool replacing ESLint + Prettier. Written in Rust for speed. Actively maintained by the Biome team with regular releases. |

### AWS Services

| Service | Purpose | Justification |
|---|---|---|
| **Lambda** | Event-driven work-item handlers | Serverless, pay-per-invocation, scales to zero. Each handler is a focused function with <15s execution time (except reconcile). |
| **Step Functions** | Orchestrate async ECS operations | Native Wait/Poll states eliminate Lambda busy-polling. Built-in error handling and retry. Express Workflows for high-throughput paths. |
| **SQS FIFO** | Work-item queue | Exactly-once processing with deduplication. `MessageGroupId` = `projectId` ensures per-project ordering. |
| **DynamoDB** | Primary data store | Serverless, single-digit-ms latency, pay-per-request. Optimistic locking via `version` attribute. On-demand capacity mode eliminates capacity planning. |
| **ECS Fargate** | AI agent execution | Serverless containers for long-running Claude Code CLI tasks (up to 90 minutes). No EC2 instance management. Six purpose-built task definitions. |
| **API Gateway (HTTP API)** | Webhook ingress | Receives GitHub webhooks. HTTP API (v2) for lower latency and cost vs REST API. |
| **EventBridge Pipes** | SQS → Step Functions routing | Connects SQS FIFO to Step Functions without glue Lambda. Filtering and enrichment built-in. |
| **ECR** | Container registry | Stores worker Docker images. Private registry with image scanning. |
| **CloudWatch** | Monitoring and alerting | Native integration with all AWS services. Structured log queries, metric alarms, dashboards. |
| **CDK v2** | Infrastructure as Code | TypeScript-native IaC, same language as application code. L2/L3 constructs reduce boilerplate. Actively maintained by AWS with regular releases. |

### Application Libraries

| Library | Purpose | Justification |
|---|---|---|
| **Zod** | Runtime validation | TypeScript-first schema validation. Used for all Lambda inputs, config, and work-item payloads. Actively maintained, latest stable. |
| **Octokit** | GitHub API client | Official GitHub SDK. Used for repo creation, issue management, PR lifecycle. Actively maintained by GitHub. |
| **@aws-sdk/client-*` (v3)** | AWS service clients | Modular AWS SDK v3. Tree-shakeable, ESM-native. Each service imported independently. |
| **ulid** | ID generation | Time-sortable, URL-safe unique IDs. Used for all entity primary keys. |

---

## 2. Data Models and Schemas

### 2.1 DynamoDB Table Schemas

#### `ag-{env}-projects`

```typescript
interface Project {
  projectId: string;          // ULID — partition key
  status: ProjectStatus;      // BOOTSTRAPPING | OUTLINING | PLANNING | WRITING | REVIEWING | COMPLETE | FAILED
  title: string;
  type: ProjectType;          // novel | novella | short-story-collection | non-fiction
  genre: string;
  targetWordCount: number;    // total manuscript target
  estimatedChapters: number;
  pov: POVType;               // first-person | third-limited | third-omniscient | multiple
  setting: string;
  premise: string;
  styleReference?: string;
  sourceMaterial?: string;
  specialInstructions?: string;
  config: ProjectConfig;      // word count ranges, batch size, timeouts, flags
  repoOwner: string;
  repoName: string;
  currentPhase: string;       // human-readable phase description
  chaptersCompleted: number;
  chaptersTotal: number;
  totalWordCount: number;     // running total of merged prose
  version: number;            // optimistic locking
  createdAt: string;          // ISO 8601
  updatedAt: string;          // ISO 8601
}

interface ProjectConfig {
  chapterWordCountMin: number;   // default 4000
  chapterWordCountMax: number;   // default 8000
  chapterBatchSize: number;      // default 4
  maxRevisionRounds: number;     // default 5
  continuityCheckEnabled: boolean;
  wordCountStrict: boolean;
  writerTimeoutMinutes: number;  // default 90
  editorTimeoutMinutes: number;  // default 30
  continuityCheckTimeoutMinutes: number; // default 45
}
```

#### `ag-{env}-task-graphs`

```typescript
interface TaskGraphNode {
  id: string;                    // ULID — partition key
  projectId: string;             // sort key + GSI
  type: 'chapter' | 'batch';
  status: TaskStatus;            // PENDING | BLOCKED | READY | IN_PROGRESS | IN_REVIEW | REVISING | MERGED | FAILED
  chapterNumbers: number[];      // e.g. [5, 6, 7, 8] for a batch
  dependsOn: string[];           // IDs of prerequisite task-graph nodes
  isAnchorChapter: boolean;      // critical plot point — gets solo task
  wordCountTargets: Record<number, { min: number; max: number }>;  // per-chapter targets
  povPerChapter: Record<number, string>;
  plotBeats: Record<number, string[]>;  // per-chapter required plot beats
  continuityState?: ContinuityState;    // propagated from upstream
  issueNumbers: number[];        // GitHub issue numbers
  prNumber?: number;
  agentRunId?: string;
  revisionRound: number;         // 0 = first draft
  version: number;
  createdAt: string;
  updatedAt: string;
}

interface ContinuityState {
  characterPositions: Record<string, string>;     // character → location
  timelineMarker: string;                          // current story time
  activePlotThreads: string[];                     // unresolved threads
  establishedFacts: Record<string, string>;        // key facts for reference
  foreshadowingPlanted: string[];                  // foreshadowing not yet paid off
}
```

#### `ag-{env}-agent-runs`

```typescript
interface AgentRun {
  id: string;                  // ULID — partition key
  projectId: string;           // GSI
  taskGraphNodeId: string;
  workerType: WorkerType;      // outliner | planner | writer | editor | reviser | continuity-checker
  status: RunStatus;           // PENDING | RUNNING | SUCCEEDED | FAILED | TIMED_OUT
  ecsTaskArn: string;
  startedAt?: string;
  completedAt?: string;
  exitCode?: number;
  errorMessage?: string;
  inputRef: string;            // S3-style reference or task-output ID
  outputRef?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
```

#### `ag-{env}-task-outputs`

```typescript
interface TaskOutput {
  id: string;                  // ULID — partition key
  agentRunId: string;          // GSI
  projectId: string;           // GSI
  type: OutputType;            // OUTLINE | CHARACTER_BIBLE | WORLD_BIBLE | CHAPTER_PLAN | CHAPTER_DRAFT | EDITORIAL_REVIEW | REVISION | CONTINUITY_REPORT | FINAL_REPORT
  content: string;             // the actual output (markdown, JSON, etc.)
  metadata: Record<string, string>;  // flexible k/v (word count, chapter numbers, etc.)
  createdAt: string;
}
```

#### `ag-{env}-repo-locks`

```typescript
interface RepoLock {
  repoId: string;              // "{owner}/{repo}" — partition key
  lockedBy: string;            // agent-run ID
  lockedAt: string;            // ISO 8601
  ttl: number;                 // DynamoDB TTL — auto-expire stale locks
}
```

### 2.2 SQS Work Item Schema

```typescript
interface WorkItem {
  type: WorkItemType;          // one of 14 work-item types
  projectId: string;
  payload: Record<string, unknown>;  // type-specific payload (Zod-validated per handler)
  idempotencyKey: string;      // used as MessageDeduplicationId
  enqueuedAt: string;
}

type WorkItemType =
  | 'BOOTSTRAP_PROJECT'
  | 'BOOTSTRAP_REPO'
  | 'GENERATE_OUTLINE'
  | 'PLAN_CHAPTERS'
  | 'CREATE_ISSUES'
  | 'TRIGGER_CHAPTER'
  | 'RECONCILE'
  | 'REVIEW_CHAPTER'
  | 'REVISE_CHAPTER'
  | 'MERGE_CHAPTER'
  | 'CONTINUITY_CHECK'
  | 'TRIGGER_NEXT_CHAPTER'
  | 'FINAL_REVIEW'
  | 'WEBHOOK';
```

---

## 3. API Specifications

### 3.1 Webhook Endpoint (API Gateway)

**POST** `/webhooks/github`

Receives GitHub webhook events. Validated via `X-Hub-Signature-256` header.

**Handled Events:**

| Event | Action | Behavior |
|---|---|---|
| `issues.opened` | Kickoff label detected | Parse YAML body, enqueue `BOOTSTRAP_PROJECT` |
| `pull_request.opened` | — | Log for traceability |
| `pull_request.review_submitted` | — | Not used (reviews are agent-driven) |
| `pull_request.closed` + merged | — | Enqueue `CONTINUITY_CHECK` if applicable |

**Response:** `200 OK` with `{ "received": true }` — processing is async via SQS.

### 3.2 Internal Work Item Contract

All inter-component communication uses SQS FIFO messages. Each work-item type has a Zod schema defining its payload:

```typescript
// Example: TRIGGER_CHAPTER payload
const TriggerChapterPayload = z.object({
  projectId: z.string(),
  taskGraphNodeId: z.string(),
  chapterNumbers: z.array(z.number()),
  isRetry: z.boolean().default(false),
});

// Example: REVIEW_CHAPTER payload
const ReviewChapterPayload = z.object({
  projectId: z.string(),
  taskGraphNodeId: z.string(),
  prNumber: z.number(),
  revisionRound: z.number(),
});
```

### 3.3 Lambda Handler Standard Pattern

Every Lambda handler follows this contract:

```typescript
interface HandlerResult {
  status: 'SUCCESS' | 'FAILED' | 'RETRYABLE';
  workItemsEnqueued: WorkItem[];
  error?: ClassifiedError;
}

interface ClassifiedError {
  code: string;           // e.g. 'WORD_COUNT_BELOW_MINIMUM'
  message: string;
  retryable: boolean;
  context: Record<string, unknown>;
}
```

---

## 4. Authentication and Authorization Strategy

### 4.1 GitHub Authentication

- A **GitHub App** is installed on the orchestration repository and has permissions to create repos, issues, PRs, and manage webhooks.
- The App's private key is stored in **AWS Secrets Manager** and retrieved at Lambda cold-start.
- Installation tokens (scoped, short-lived) are generated per-request via Octokit's `createAppAuth`.
- Webhook payloads are validated via HMAC-SHA256 using the webhook secret (also in Secrets Manager).

### 4.2 Claude Code CLI Authentication

- A Claude **OAuth token** is stored in **AWS Secrets Manager** (`{prefix}/claude-oauth-token`).
- ECS task definitions inject the token as `CLAUDE_CODE_OAUTH_TOKEN` from the secret at container start.
- Claude Code CLI reads `CLAUDE_CODE_OAUTH_TOKEN` from the environment automatically.
- The token has no network egress beyond Anthropic's API endpoint (enforced by VPC security groups).

### 4.3 AWS IAM

- **Least-privilege IAM roles** for every component:
  - Lambda execution roles: scoped to specific DynamoDB tables, SQS queues, and ECS `RunTask`.
  - ECS task roles: scoped to Secrets Manager read, GitHub API egress, Anthropic API egress.
  - CDK deployment role: scoped to the specific stack resources.
- **No long-lived credentials** — all authentication uses IAM roles and short-lived tokens.

### 4.4 Network Security

- ECS tasks run in **private subnets** with NAT Gateway egress.
- API Gateway endpoint is the only public ingress point.
- VPC security groups restrict egress to: GitHub API, Anthropic API, AWS service endpoints.

---

## 5. Deployment Strategy

### 5.1 Environments

| Environment | Purpose | Account Strategy |
|---|---|---|
| `dev` | Development and testing | Shared dev account |
| `staging` | Pre-production validation | Dedicated staging account |
| `prod` | Production workloads | Dedicated production account |

Resources are namespaced via `ag-{env}-` prefix on all DynamoDB tables, SQS queues, and other named resources.

### 5.2 CI/CD Pipeline (GitHub Actions)

```
push to main
    │
    ├─▶ lint (biome check)
    ├─▶ typecheck (tsc --noEmit)
    ├─▶ test (vitest run)
    │
    ▼ (all pass)
    │
    ├─▶ build Lambda bundles (esbuild)
    ├─▶ build Docker image (worker)
    │
    ▼ (all pass)
    │
    ├─▶ push Docker image to ECR
    ├─▶ cdk diff (preview changes)
    │
    ▼ (manual approval for prod)
    │
    └─▶ cdk deploy
```

### 5.3 Docker Image Strategy

- Single multi-stage Dockerfile for the worker package.
- The `WORKER_TYPE` environment variable selects which worker entrypoint to run.
- Claude Code CLI is installed in the image at build time.
- Images are tagged with git SHA and `latest`.

### 5.4 CDK Deployment

- Single stack: `AutoGraphStack`.
- Environment-specific configuration via CDK context (`cdk.json`) or environment variables.
- All stateful resources (DynamoDB tables) use `RemovalPolicy.RETAIN` in production.
- Lambda functions use reserved concurrency to prevent runaway scaling.

---

## 6. Scalability and Security Considerations

### 6.1 Scalability

| Dimension | Strategy |
|---|---|
| **Concurrent projects** | SQS FIFO MessageGroupId = projectId ensures per-project ordering; multiple projects process in parallel. |
| **ECS capacity** | Fargate scales horizontally. Each project's chapter batches can run in parallel (when narrative dependencies allow). |
| **DynamoDB throughput** | On-demand capacity mode — no provisioning, auto-scales. |
| **Lambda concurrency** | Reserved concurrency per handler prevents noisy-neighbor issues. |
| **Large outlines** | Rolling context window: for projects with >50 chapters, the system passes relevant outline excerpts + character/world bible excerpts rather than the full documents. |
| **Step Functions** | Standard Workflows for long-running orchestrations (up to 1 year). Express Workflows for high-throughput short-lived paths. |

### 6.2 Reliability

| Concern | Mitigation |
|---|---|
| **Idempotency** | Every Lambda handler is idempotent. SQS deduplication prevents duplicate processing. DynamoDB conditional writes prevent double-updates. |
| **Optimistic locking** | All DynamoDB writes use `version` field with condition expressions. |
| **Repo locks** | TTL-based DynamoDB locks prevent concurrent writes to the same repository. Stale locks auto-expire. |
| **Retry strategy** | SQS visibility timeout + DLQ for poison messages. Step Functions built-in retry with exponential backoff. |
| **Timeout handling** | ECS tasks have hard timeouts. Step Functions Wait states have configurable timeouts. Reconcile-enqueuer sweeps for stalled runs every 5 minutes. |
| **Error classification** | Errors are classified as retryable or terminal. Terminal errors escalate to DLQ and set project status to `FAILED`. |

### 6.3 Security

| Concern | Mitigation |
|---|---|
| **Secrets management** | All secrets (GitHub App key, Claude API key, webhook secret) in AWS Secrets Manager with rotation policies. |
| **Input validation** | Every Lambda handler validates input with Zod before processing. Kickoff YAML is parsed with a strict schema. |
| **Network isolation** | ECS tasks in private subnets. Egress restricted to required API endpoints. |
| **Least privilege** | Per-component IAM roles with minimal permissions. |
| **Webhook verification** | HMAC-SHA256 signature validation on all GitHub webhooks. |
| **No user-facing API** | The only ingress is the GitHub webhook. No public-facing API for users to interact with directly. |
| **Audit trail** | All agent runs and outputs persisted in DynamoDB. Structured logs in CloudWatch with correlation IDs. |

---

## 7. Project / Directory Structure

```
auto-graph/
├── package.json                    # Root workspace config
├── pnpm-workspace.yaml             # Workspace definition
├── pnpm-lock.yaml
├── tsconfig.base.json              # Shared TypeScript config
├── biome.json                      # Biome linting/formatting config
├── vitest.workspace.ts             # Vitest workspace config
├── .github/
│   └── workflows/
│       ├── ci.yml                  # Lint, typecheck, test
│       └── deploy.yml              # Build, push, deploy
├── packages/
│   ├── core/                       # @auto-graph/core
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vitest.config.ts
│   │   └── src/
│   │       ├── index.ts            # Public API barrel export
│   │       ├── config/
│   │       │   ├── index.ts
│   │       │   ├── schema.ts       # Zod schemas for all config
│   │       │   └── defaults.ts     # Default values
│   │       ├── dynamodb/
│   │       │   ├── index.ts
│   │       │   ├── client.ts       # Shared DynamoDB client
│   │       │   ├── projects.ts     # Project CRUD
│   │       │   ├── task-graphs.ts  # Task graph CRUD
│   │       │   ├── agent-runs.ts   # Agent run CRUD
│   │       │   ├── task-outputs.ts # Task output CRUD
│   │       │   └── repo-locks.ts   # Lock acquire/release
│   │       ├── github/
│   │       │   ├── index.ts
│   │       │   ├── client.ts       # Authenticated Octokit factory
│   │       │   ├── repos.ts        # Repo operations
│   │       │   ├── issues.ts       # Issue operations
│   │       │   └── pulls.ts        # PR operations
│   │       ├── logger/
│   │       │   └── index.ts        # Structured JSON logger
│   │       ├── merge-policy/
│   │       │   ├── index.ts
│   │       │   └── editorial-criteria.ts  # Writing-specific merge gates
│   │       ├── prompts/
│   │       │   ├── index.ts
│   │       │   ├── outliner.ts
│   │       │   ├── planner.ts
│   │       │   ├── writer.ts
│   │       │   ├── editor.ts
│   │       │   ├── reviser.ts
│   │       │   └── continuity-checker.ts
│   │       ├── queue/
│   │       │   ├── index.ts
│   │       │   ├── types.ts        # WorkItem type definitions
│   │       │   └── enqueuer.ts     # SQS send helper
│   │       └── writing/
│   │           ├── index.ts
│   │           ├── continuity.ts   # ContinuityState types and helpers
│   │           ├── word-count.ts   # Word count extraction and validation
│   │           ├── chapter-format.ts # Chapter markdown parser/validator
│   │           └── style-check.ts  # Basic style consistency checks
│   ├── lambdas/                    # @auto-graph/lambdas
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vitest.config.ts
│   │   ├── esbuild.config.ts       # Lambda bundling config
│   │   └── src/
│   │       ├── handlers/
│   │       │   ├── bootstrap-project.ts
│   │       │   ├── bootstrap-repo.ts
│   │       │   ├── generate-outline.ts
│   │       │   ├── plan-chapters.ts
│   │       │   ├── create-issues.ts
│   │       │   ├── trigger-chapter.ts
│   │       │   ├── reconcile.ts
│   │       │   ├── reconcile-enqueuer.ts
│   │       │   ├── review-chapter.ts
│   │       │   ├── revise-chapter.ts
│   │       │   ├── merge-chapter.ts
│   │       │   ├── continuity-check.ts
│   │       │   ├── trigger-next-chapter.ts
│   │       │   └── webhook-handler.ts
│   │       └── shared/
│   │           ├── ecs-task-runner.ts   # ECS RunTask helper
│   │           └── handler-wrapper.ts   # Standard handler lifecycle
│   ├── worker/                     # @auto-graph/worker
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vitest.config.ts
│   │   ├── Dockerfile
│   │   └── src/
│   │       ├── entrypoint.ts       # WORKER_TYPE → worker dispatch
│   │       └── workers/
│   │           ├── base-worker.ts   # Shared worker lifecycle
│   │           ├── outliner-worker.ts
│   │           ├── planner-worker.ts
│   │           ├── writer-worker.ts
│   │           ├── editor-worker.ts
│   │           ├── reviser-worker.ts
│   │           └── continuity-checker-worker.ts
│   └── cdk/                        # @auto-graph/cdk
│       ├── package.json
│       ├── tsconfig.json
│       ├── cdk.json
│       ├── vitest.config.ts
│       └── lib/
│           ├── auto-graph-stack.ts  # Main stack
│           └── constructs/
│               ├── api-gateway.ts
│               ├── dynamodb-tables.ts
│               ├── ecr-repo.ts
│               ├── ecs-cluster.ts
│               ├── ecs-task-definitions.ts
│               ├── eventbridge-pipe.ts
│               ├── lambda-functions.ts
│               ├── monitoring.ts
│               ├── networking.ts
│               ├── sqs-queues.ts
│               └── step-functions.ts
```

---

## 8. Bootstrap Script

```bash
#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# Auto-Graph Development Environment Bootstrap
# ============================================================================
# Idempotent setup script. Safe to run multiple times.
# Checks prerequisites, installs dependencies, builds all packages.
# ============================================================================

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

info()  { echo -e "${GREEN}[INFO]${NC}  $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC}  $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*" >&2; }
fatal() { error "$@"; exit 1; }

# ── Prerequisites ────────────────────────────────────────────────────────────

info "Checking prerequisites..."

# Node.js ≥ 22
if ! command -v node &>/dev/null; then
  fatal "Node.js is not installed. Install Node.js 22 (Active LTS) from https://nodejs.org/"
fi

NODE_MAJOR=$(node -e "console.log(process.versions.node.split('.')[0])")
if [[ "$NODE_MAJOR" -lt 22 ]]; then
  fatal "Node.js 22+ required (found v$(node --version)). Install the current Active LTS from https://nodejs.org/"
fi
info "  Node.js $(node --version) ✓"

# pnpm
if ! command -v pnpm &>/dev/null; then
  fatal "pnpm is not installed. Install via: corepack enable && corepack prepare pnpm@latest --activate"
fi

PNPM_MAJOR=$(pnpm --version | cut -d. -f1)
if [[ "$PNPM_MAJOR" -lt 9 ]]; then
  fatal "pnpm 9+ required (found v$(pnpm --version)). Upgrade via: corepack prepare pnpm@latest --activate"
fi
info "  pnpm $(pnpm --version) ✓"

# Docker (required for worker image builds)
if ! command -v docker &>/dev/null; then
  warn "Docker is not installed. Required for building worker images. Skipping Docker-dependent steps."
  DOCKER_AVAILABLE=false
else
  info "  Docker $(docker --version | awk '{print $3}' | tr -d ',') ✓"
  DOCKER_AVAILABLE=true
fi

# AWS CDK CLI (optional — needed for deployment, not for dev)
if command -v cdk &>/dev/null; then
  info "  AWS CDK $(cdk --version | awk '{print $1}') ✓"
else
  warn "AWS CDK CLI not found. Install via: pnpm add -g aws-cdk. Required for deployment, not for local development."
fi

# Git
if ! command -v git &>/dev/null; then
  fatal "git is not installed."
fi
info "  git $(git --version | awk '{print $3}') ✓"

# ── Install Dependencies ────────────────────────────────────────────────────

info "Installing dependencies (frozen lockfile)..."
pnpm install --frozen-lockfile

# ── Build All Packages ──────────────────────────────────────────────────────

info "Building all packages..."

# Build order respects workspace dependency graph:
# 1. core (no internal deps)
# 2. lambdas + worker (depend on core)
# 3. cdk (depends on core)

info "  Building @auto-graph/core..."
pnpm --filter @auto-graph/core run build

info "  Building @auto-graph/lambdas..."
pnpm --filter @auto-graph/lambdas run build

info "  Building @auto-graph/worker..."
pnpm --filter @auto-graph/worker run build

info "  Building @auto-graph/cdk..."
pnpm --filter @auto-graph/cdk run build

# ── Typecheck ────────────────────────────────────────────────────────────────

info "Running typecheck across all packages..."
pnpm --recursive run typecheck

# ── Lint ─────────────────────────────────────────────────────────────────────

info "Running Biome lint and format check..."
pnpm exec biome check .

# ── Tests ────────────────────────────────────────────────────────────────────

info "Running tests..."
pnpm exec vitest run

# ── Docker Image (optional) ─────────────────────────────────────────────────

if [[ "$DOCKER_AVAILABLE" == "true" ]]; then
  info "Building worker Docker image..."
  docker build -t auto-graph-worker:local -f packages/worker/Dockerfile .
  info "  Docker image auto-graph-worker:local ✓"
else
  warn "Skipping Docker image build (Docker not available)."
fi

# ── Summary ──────────────────────────────────────────────────────────────────

echo ""
info "============================================"
info " Auto-Graph development environment is ready"
info "============================================"
info ""
info "Quick reference:"
info "  pnpm --recursive run build     # Rebuild all packages"
info "  pnpm exec vitest run           # Run all tests"
info "  pnpm exec vitest --watch       # Run tests in watch mode"
info "  pnpm exec biome check .        # Lint and format check"
info "  pnpm exec biome check --write .# Auto-fix lint and formatting"
info "  cd packages/cdk && cdk diff    # Preview infrastructure changes"
info "  cd packages/cdk && cdk deploy  # Deploy to AWS"

exit 0
```