# Implement review-chapter Lambda handler

> **GitHub Issue:** #20 — Any pull request for this task MUST reference `Closes #20` in the PR body.

---
platform_task_id: lambda-review-chapter
depends_on:
  - lambda-shared-infra
  - core-dynamodb
  - core-github
  - core-prompts
  - core-queue
---

## Description

### What to build
Create the `review-chapter` Lambda handler in `@auto-graph/lambdas` that processes `REVIEW_CHAPTER` work items. It launches the editor ECS task to perform editorial review of a chapter PR.

### Requirements
1. Receive `REVIEW_CHAPTER` work item via SQS with `projectId`, `nodeId`, `prNumber`
2. Load the project record and task graph node from DynamoDB
3. Fetch the chapter content from the PR using `GitHubClient.getPRDiff` and `getFileContent` on the PR branch
4. Fetch the chapter outline, style config, and continuity state
5. Build the editor system prompt using `buildEditorPrompt`
6. Launch the `editor` ECS Fargate task (0.5 vCPU / 2 GB)
7. Create an agent run record with workerType `editor`
8. Update the task graph node status to `REVIEWING`
9. Enqueue a `RECONCILE` work item

### Implementation details
- Create `packages/lambdas/src/handlers/review-chapter.ts`
- The editor task needs: chapter content, chapter outline, style guide, word count target, continuity state
- The editor will add PR review comments and set the review verdict (APPROVE or REQUEST_CHANGES) via GitHub API
- Use `GitHubClient.getFileContent` to get the chapter file from the PR's head branch
- Word count target comes from the project config's per-chapter defaults
- Environment variables: `DYNAMODB_TABLE_PREFIX`, `SQS_QUEUE_URL`, `ECS_CLUSTER_ARN`, `EDITOR_TASK_DEF_ARN`, `ECS_SUBNETS`, `ECS_SECURITY_GROUPS`, `GITHUB_TOKEN`, `ANTHROPIC_API_KEY`
- Add unit tests with mocked dependencies

### Acceptance criteria
- [ ] Chapter content is fetched from the PR branch
- [ ] Editor prompt is built with chapter content, outline, style, and continuity context
- [ ] Editor ECS task is launched with correct configuration
- [ ] Agent run record is created with workerType editor
- [ ] Task graph node status is updated to REVIEWING
- [ ] RECONCILE work item is enqueued
- [ ] Unit tests pass with mocked dependencies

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

This is task 19 of 27 in execution order:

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
17. Implement trigger-chapter and trigger-next-chapter Lambda handlers
18. Implement reconcile and reconcile-enqueuer Lambda handlers
19. **Implement review-chapter Lambda handler** (this task)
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

**Medium**

---
<!-- platform_task_id: lambda-review-chapter -->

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
   gh pr create --title "feat: <concise summary>" --body "Closes #20

<detailed description of what was changed and why>"
   ```

IMPORTANT: The PR body MUST include "Closes #20" on its own line to link it to the issue.