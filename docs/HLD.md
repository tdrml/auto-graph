# Auto-Graph — High-Level Design

## 1. Core Purpose and Goals

Auto-Graph is a **writing-native autonomous orchestration platform** that coordinates AI writing agents to produce complete long-form manuscripts (novels, novellas, short story collections, non-fiction) without human intervention. It is a purpose-built fork of the Telos agentic-SDLC platform, replacing every code-centric concept with a writing-domain equivalent.

### Primary Goals

1. **Eliminate domain impedance mismatch** — writing is the first-class domain, not an afterthought bolted onto a code-delivery pipeline.
2. **Produce complete manuscripts autonomously** — from a premise and configuration, the platform generates outline documents, plans chapter tasks, writes prose, edits, revises, checks continuity, and delivers a finished manuscript.
3. **Enforce quality gates native to writing** — word count compliance, voice consistency, continuity auditing, and editorial review replace CI checks, test coverage, and code review.
4. **Maintain narrative coherence at scale** — a dedicated continuity-tracking subsystem propagates character state, timeline markers, and plot threads across chapters to prevent contradictions.

### Non-Goals

- General-purpose AI orchestration (this is writing-specific by design).
- Multi-provider agent support (Claude Code CLI only — no adapter patterns).
- Interactive/collaborative editing with human authors (fully autonomous pipeline; humans intervene only on failure).

---

## 2. Major Components and Their Responsibilities

### 2.1 Core Library (`@auto-graph/core`)

The shared foundation consumed by all other packages.

| Sub-module | Responsibility |
|---|---|
| `config/` | Centralized, Zod-validated configuration (project types, word count targets, timeouts, feature flags) |
| `dynamodb/` | Data-access services for five DynamoDB tables (projects, task-graphs, agent-runs, task-outputs, repo-locks) |
| `github/` | Octokit wrapper for repo creation, issue management, PR lifecycle |
| `logger/` | Structured JSON logging with correlation IDs |
| `merge-policy/` | Merge readiness evaluation against editorial criteria (word count gate, review approval, continuity pass) |
| `prompts/` | System prompt templates for all six agent types (outliner, planner, writer, editor, reviser, continuity-checker) |
| `queue/` | SQS work-item type definitions and enqueue helper |
| `writing/` | Writing-domain utilities: continuity tracking, word count validation, chapter markdown parsing, style checking |

### 2.2 Lambda Handlers (`@auto-graph/lambdas`)

Fourteen event-driven Lambda functions, each handling one work-item type.

| Handler | Trigger | Responsibility |
|---|---|---|
| `bootstrap-project` | Webhook (kickoff issue) | Create project record, enqueue `BOOTSTRAP_REPO` |
| `bootstrap-repo` | SQS | Create target repo with writing scaffolding, enqueue `GENERATE_OUTLINE` |
| `generate-outline` | SQS | Launch outliner ECS task, poll for completion, enqueue `PLAN_CHAPTERS` |
| `plan-chapters` | SQS | Launch planner ECS task, produce chapter task graph, enqueue `CREATE_ISSUES` |
| `create-issues` | SQS | Create GitHub issues from chapter plan, enqueue first `TRIGGER_CHAPTER` |
| `trigger-chapter` | SQS | Launch writer ECS task for a chapter batch |
| `reconcile` | Step Functions poll | Check ECS task status, sync DynamoDB state |
| `reconcile-enqueuer` | EventBridge schedule | Periodic sweep for stalled runs, re-enqueue reconciliation |
| `review-chapter` | SQS | Launch editor ECS task for editorial review of chapter PR |
| `revise-chapter` | SQS | Launch reviser ECS task with editorial feedback |
| `merge-chapter` | SQS | Merge approved chapter PR, enqueue `CONTINUITY_CHECK` |
| `continuity-check` | SQS | Launch continuity-checker ECS task, update continuity state |
| `trigger-next-chapter` | SQS | Find next chapter(s) with satisfied dependencies, enqueue `TRIGGER_CHAPTER` |
| `webhook-handler` | API Gateway | Receive GitHub webhooks (PR events), route to appropriate handler |

### 2.3 ECS Workers (`@auto-graph/worker`)

Six purpose-built Fargate task definitions, each running Claude Code CLI with a domain-specific system prompt.

| Worker | Purpose | Resources |
|---|---|---|
| `outliner` | Generate master outline, character bible, world bible, research notes | 1 vCPU / 4 GB |
| `planner` | Break outline into ordered chapter task graph | 0.5 vCPU / 2 GB |
| `writer` | Write chapter prose in markdown | 1 vCPU / 4 GB |
| `editor` | Editorial review against writing criteria | 0.5 vCPU / 2 GB |
| `reviser` | Revise chapter based on editorial feedback | 1 vCPU / 4 GB |
| `continuity-checker` | Cross-chapter consistency audit | 0.5 vCPU / 2 GB |

### 2.4 CDK Infrastructure (`@auto-graph/cdk`)

A single CDK stack that provisions all AWS resources: VPC, ECS cluster, six task definitions, fourteen Lambda functions, SQS FIFO queues, DynamoDB tables, Step Functions state machines, API Gateway, EventBridge pipes, ECR repository, and CloudWatch alarms.

---

## 3. Component Interactions and Data Flow

### 3.1 End-to-End Pipeline

```
User creates kickoff issue on orchestration repo
        │
        ▼
┌─────────────────┐
│ webhook-handler  │  (API Gateway → Lambda)
│  validates issue │
│  body as YAML    │
└────────┬────────┘
         │ enqueues BOOTSTRAP_PROJECT
         ▼
┌─────────────────┐     ┌─────────────────┐
│bootstrap-project│────▶│  bootstrap-repo  │
│ (create project │     │ (create GitHub   │
│  record in DB)  │     │  repo + scaffold)│
└─────────────────┘     └────────┬────────┘
                                 │ enqueues GENERATE_OUTLINE
                                 ▼
                        ┌─────────────────┐
                        │ generate-outline │
                        │ (ECS: outliner)  │
                        └────────┬────────┘
                                 │ enqueues PLAN_CHAPTERS
                                 ▼
                        ┌─────────────────┐
                        │  plan-chapters   │
                        │ (ECS: planner)   │
                        └────────┬────────┘
                                 │ enqueues CREATE_ISSUES
                                 ▼
                        ┌─────────────────┐
                        │  create-issues   │
                        │ (GitHub issues)  │
                        └────────┬────────┘
                                 │ enqueues TRIGGER_CHAPTER (first batch)
                                 ▼
                    ┌────────────────────────┐
                    │                        │
              ┌─────┴──────┐          ┌──────┴─────┐
              │  WRITING    │          │  WRITING    │
              │  LOOP       │          │  LOOP       │  (parallel batches
              │  (batch 1)  │          │  (batch 2)  │   when deps allow)
              └─────┬──────┘          └──────┬─────┘
                    │                        │
                    ▼                        ▼
              ┌───────────────────────────────┐
              │       FINAL_REVIEW            │
              │  (full manuscript continuity   │
              │   audit after all chapters)    │
              └───────────────────────────────┘
```

### 3.2 Chapter Writing Loop (Detail)

```
TRIGGER_CHAPTER
    │
    ▼
┌─────────────┐    Step Functions     ┌──────────────┐
│ ECS: writer  │◄────Wait/Poll───────▶│  reconcile    │
│ (write prose)│                       └──────────────┘
└──────┬──────┘
       │ creates PR on target repo
       ▼
┌─────────────────┐
│ Word count gate  │──── FAIL ──▶ auto-reject, re-trigger writer
│ (Lambda pre-     │
│  review check)   │
└──────┬──────────┘
       │ PASS
       ▼
┌─────────────────┐
│ REVIEW_CHAPTER   │
│ (ECS: editor)    │
└──────┬──────────┘
       │
   ┌───┴───┐
   │       │
APPROVE  REQUEST_CHANGES
   │       │
   │       ▼
   │  ┌──────────────┐
   │  │REVISE_CHAPTER │──▶ loop back to REVIEW_CHAPTER
   │  │(ECS: reviser) │    (max 5 rounds, then escalate)
   │  └──────────────┘
   │
   ▼
┌──────────────┐
│MERGE_CHAPTER  │
│(merge PR)     │
└──────┬───────┘
       │
       ▼
┌──────────────────┐
│CONTINUITY_CHECK   │
│(ECS: cont-checker)│
└──────┬───────────┘
       │
       ▼
┌─────────────────────┐
│TRIGGER_NEXT_CHAPTER  │
│(find ready chapters) │
└─────────────────────┘
```

### 3.3 Data Flow

1. **Configuration flows down**: Project config (word count targets, genre, style) is stored in DynamoDB at bootstrap and propagated to every ECS task via environment variables and system prompts.
2. **Continuity state flows forward**: After each chapter merge, the continuity checker produces a structured state object (character positions, timeline markers, active plot threads) stored in the task-graph node. Downstream chapter-writing tasks receive this state as input context.
3. **Agent I/O is persisted**: Every ECS task's input (system prompt, context documents) and output (prose, reviews, reports) is stored in the `task-outputs` table for auditability and debugging.
4. **GitHub is the artifact store**: All prose lives in the target GitHub repository as markdown files. The orchestration system manages the repo via Octokit but never stores prose in DynamoDB.

---

## 4. Target Audience and Key Use Cases

### Target Audience

- **AI fiction authors** who want to produce full-length manuscripts using autonomous AI agents.
- **Writing experimenters** exploring AI-generated long-form content at scale.
- **Platform operators** (self-hosted) comfortable with AWS infrastructure.

### Key Use Cases

| Use Case | Description |
|---|---|
| **Novel generation** | 25–40 chapters, 80K–150K words, multiple POV characters, complex plot |
| **Novella generation** | 8–15 chapters, 20K–50K words, focused narrative |
| **Short story collection** | 10–20 standalone stories with optional thematic links |
| **Non-fiction book** | Structured chapters with research-backed content |
| **Iterative refinement** | Re-run specific chapters or sections after manual outline edits |
| **Continuity auditing** | Run full-manuscript continuity check on an existing draft |