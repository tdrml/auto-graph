# Implement trigger-chapter and trigger-next-chapter Lambda handlers

> **GitHub Issue:** #18 — Any pull request for this task MUST reference `Closes #18` in the PR body.

---
platform_task_id: lambda-trigger-chapter
depends_on:
  - lambda-shared-infra
  - core-dynamodb
  - core-github
  - core-prompts
  - core-queue
---

## Description

### What to build
Create two Lambda handlers in `@auto-graph/lambdas`: `trigger-chapter` which launches a writer ECS task for a specific chapter, and `trigger-next-chapter` which finds the next batch of chapters with satisfied dependencies and enqueues them.

### Requirements
**trigger-chapter:**
1. Receive `TRIGGER_CHAPTER` work item via SQS with `projectId`, `nodeId`, `chapterNumber`
2. Load the project record, task graph, and the node's details from DynamoDB
3. Gather context for the writer:
   - Fetch the chapter outline from `outline/master-outline.md` (or the specific chapter section)
   - Fetch the character bible and world bible from the repo
   - Load the continuity state from the previous chapter's node (if any)
   - Fetch a summary of the previous chapter's content from the repo (if it exists)
4. Build the writer system prompt using `buildWriterPrompt`
5. Acquire a repo lock using `RepoLockService.acquire` (only one writer should push to the repo at a time)
6. Launch the `writer` ECS Fargate task (1 vCPU / 4 GB)
7. Create an agent run record with workerType `writer`
8. Update the task graph node status to `WRITING`
9. Enqueue a `RECONCILE` work item

**trigger-next-chapter:**
1. Receive `TRIGGER_NEXT_CHAPTER` work item via SQS
2. Load the latest task graph from DynamoDB
3. Call `TaskGraphService.getReadyNodes` to find chapters with all dependencies MERGED
4. Filter out nodes already in WRITING, REVIEWING, or REVISING status
5. Respect `concurrencyLimit` — only trigger enough chapters to fill available slots
6. Count currently active chapters (WRITING + REVIEWING + REVISING)
7. For each new chapter to trigger, enqueue a `TRIGGER_CHAPTER` work item
8. If no chapters are ready AND no chapters are active, all chapters are complete — enqueue `FINAL_REVIEW`

### Implementation details
- Create `packages/lambdas/src/handlers/trigger-chapter.ts`
- Create `packages/lambdas/src/handlers/trigger-next-chapter.ts`
- Use `GitHubClient.getFileContent` to fetch outline and bible files
- Use `RepoLockService` for write locking (the lock is released by the reconcile handler after the ECS task completes)
- If lock acquisition fails, re-enqueue the TRIGGER_CHAPTER with a 60-second delay (SQS delay seconds)
- The writer ECS task creates a branch `chapter-{NN}`, writes the chapter file, and creates a PR
- Environment variables: same as generate-outline plus `WRITER_TASK_DEF_ARN`
- Add unit tests for both handlers with mocked dependencies

### Acceptance criteria
- [ ] trigger-chapter loads context from DynamoDB and GitHub
- [ ] trigger-chapter acquires repo lock before launching writer task
- [ ] trigger-chapter handles lock contention by re-enqueuing with delay
- [ ] Writer ECS task is launched with correct environment and prompt
- [ ] Node status is updated to WRITING
- [ ] trigger-next-chapter finds ready nodes with all dependencies MERGED
- [ ] trigger-next-chapter respects concurrency limit
- [ ] trigger-next-chapter detects completion and enqueues FINAL_REVIEW
- [ ] Unit tests pass for both handlers

## Tech Stack

- **Runtime**: Node.js Active LTS (v22) with TypeScript 5.x, strict mode, ESM throughout
- **Monorepo**: pnpm workspaces (4 packages: core, lambdas, worker, cdk)
- **Cloud**: AWS-native — Lambda, Step Functions, SQS FIFO, DynamoDB, ECS Fargate, API Gateway, EventBridge Pipes, ECR
- **Infrastructure as Code**: AWS CDK v2 (TypeScript)
- **AI Agent**: Claude Code CLI (single provider, no abstractions)
- **Testing**: Vitest
- **Linting/Formatting**: Biome
- **Validation**: Zod
- **GitHub Integration**: Octokit
- **Build**: esbuild (Lambda bundling), Docker (ECS workers)
- **CI/CD**: GitHub Actions

## Dependencies

This task depends on:
- **`lambda-shared-infra`** — Implement shared Lambda infrastructure: middleware, ECS launcher, error handling
  > ### What to build
- **`core-dynamodb`** — Implement DynamoDB data access services for five tables
  > ### What to build
- **`core-github`** — Implement Octokit wrapper for GitHub operations
  > ### What to build
- **`core-prompts`** — Implement system prompt templates for all six agent types
  > ### What to build
- **`core-queue`** — Implement SQS work-item type definitions and enqueue helper
  > ### What to build

## Implementation Plan

This is task 17 of 27 in execution order:

1. Initialize TypeScript monorepo with pnpm workspaces
2. Implement Zod-validated configuration module
3. Implement structured JSON logger with correlation IDs
4. Implement DynamoDB data access services for five tables
5. Implement Octokit wrapper for GitHub operations
6. Implement SQS work-item type definitions and enqueue helper
7. Implement writing-domain utilities module
8. Implement system prompt templates for all six agent types
9. Implement merge readiness evaluation against editorial criteria
10. Implement shared Lambda infrastructure: middleware, ECS launcher, error handling
11. Implement GitHub webhook handler Lambda
12. Implement bootstrap-project Lambda handler
13. Implement bootstrap-repo Lambda handler
14. Implement generate-outline Lambda handler
15. Implement plan-chapters Lambda handler
16. Implement create-issues Lambda handler
17. **Implement trigger-chapter and trigger-next-chapter Lambda handlers** (this task)
18. Implement reconcile and reconcile-enqueuer Lambda handlers
19. Implement review-chapter Lambda handler
20. Implement revise-chapter Lambda handler
21. Implement merge-chapter Lambda handler
22. Implement continuity-check Lambda handler
23. Implement base Docker image and shared worker runtime for ECS tasks
24. Implement CDK foundation stack: VPC, DynamoDB, SQS, ECR
25. Implement CDK constructs for Lambda functions, ECS tasks, and API Gateway
26. Implement CDK constructs for Step Functions, EventBridge, and CloudWatch alarms
27. Implement integration tests for the full pipeline

## Reference Documentation

- [`docs/HLD.md`](https://github.com/tdrml/auto-graph/blob/main/docs/HLD.md) - High-Level Design
- [`docs/ARCHITECTURE.md`](https://github.com/tdrml/auto-graph/blob/main/docs/ARCHITECTURE.md) - Architecture

## Risk Level

**High**

---
<!-- platform_task_id: lambda-trigger-chapter -->

---

## After Implementation

Once you have implemented all changes:
1. Commit your changes with a descriptive commit message
2. Before pushing, sync your branch with the latest main to avoid merge conflicts:
1. Fetch latest: `git fetch origin main`
2. Rebase: `git rebase origin/main`
3. If conflicts occur, resolve them carefully preserving both your changes and upstream changes
4. Continue: `git rebase --continue`
5. If the rebase is too complex, you may use `git merge origin/main` instead
3. Push the branch: `git push -u origin $BRANCH_NAME`
4. Create a pull request using the gh CLI:
   ```
   gh pr create --title "feat: <concise summary>" --body "Closes #18

<detailed description of what was changed and why>"
   ```

IMPORTANT: The PR body MUST include "Closes #18" on its own line to link it to the issue.