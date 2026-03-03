# Implement integration tests for the full pipeline

> **GitHub Issue:** #28 — Any pull request for this task MUST reference `Closes #28` in the PR body.

---
platform_task_id: end-to-end-tests
depends_on:
  - lambda-webhook-handler
  - lambda-bootstrap-project
  - lambda-bootstrap-repo
  - lambda-generate-outline
  - lambda-plan-chapters
  - lambda-create-issues
  - lambda-trigger-chapter
  - lambda-reconcile
  - lambda-review-chapter
  - lambda-revise-chapter
  - lambda-merge-chapter
  - lambda-continuity-check
---

## Description

### What to build
Create a comprehensive integration test suite that validates the Auto-Graph pipeline end-to-end using mocked AWS services and GitHub API. These tests verify that the pipeline flows correctly from kickoff to manuscript completion.

### Requirements
1. **Pipeline flow test**: Simulate the full pipeline from webhook receipt through manuscript completion:
   - Webhook receives kickoff issue → BOOTSTRAP_PROJECT enqueued
   - bootstrap-project creates record → BOOTSTRAP_REPO enqueued
   - bootstrap-repo creates repo → GENERATE_OUTLINE enqueued
   - generate-outline launches ECS → reconcile detects completion → PLAN_CHAPTERS enqueued
   - plan-chapters launches ECS → reconcile detects completion → CREATE_ISSUES enqueued
   - create-issues creates GitHub issues → TRIGGER_CHAPTER enqueued for first batch
   - trigger-chapter launches writer → reconcile detects completion → REVIEW_CHAPTER enqueued
   - review-chapter launches editor → reconcile detects approval → MERGE_CHAPTER enqueued
   - merge-chapter merges PR → CONTINUITY_CHECK enqueued
   - continuity-check completes → TRIGGER_NEXT_CHAPTER enqueued
   - trigger-next-chapter finds no more chapters → FINAL_REVIEW enqueued
2. **Revision loop test**: Verify that editorial rejection triggers revision and re-review up to maxRevisionRounds
3. **Word count gate test**: Verify that under/over word count chapters are rejected and re-triggered
4. **Concurrency test**: Verify that trigger-next-chapter respects concurrencyLimit
5. **Stalled run test**: Verify that reconcile-enqueuer picks up stalled agent runs
6. **Continuity propagation test**: Verify that continuity state accumulates across chapters
7. **Escalation test**: Verify that exceeding maxRevisionRounds escalates correctly

### Implementation details
- Create `packages/lambdas/src/__tests__/integration/` directory
- Create `packages/lambdas/src/__tests__/integration/pipeline-flow.test.ts` for the full pipeline test
- Create `packages/lambdas/src/__tests__/integration/revision-loop.test.ts`
- Create `packages/lambdas/src/__tests__/integration/word-count-gate.test.ts`
- Create `packages/lambdas/src/__tests__/integration/concurrency.test.ts`
- Create `packages/lambdas/src/__tests__/integration/stalled-runs.test.ts`
- Create `packages/lambdas/src/__tests__/integration/continuity.test.ts`
- Create `packages/lambdas/src/__tests__/integration/helpers/` with:
  - `mock-aws.ts`: Mock DynamoDB, SQS, ECS clients using `aws-sdk-client-mock`
  - `mock-github.ts`: Mock Octokit responses
  - `test-data.ts`: Sample project configs, chapter content, continuity states
  - `pipeline-runner.ts`: A helper that simulates the SQS message flow by directly invoking handlers in sequence
- Use `vitest` for test execution
- The `pipeline-runner` helper should: maintain an in-memory queue, invoke the appropriate handler for each message, and track DynamoDB state in memory
- Mock ECS task launches to immediately return success with predefined outputs
- Mock GitHub API calls to return appropriate responses for repo creation, file content, PRs, and issues
- Each test should verify the final state of DynamoDB records and the sequence of enqueued messages
- Add `aws-sdk-client-mock` to dev dependencies

### Acceptance criteria
- [ ] Full pipeline flow test passes from kickoff to completion
- [ ] Revision loop test verifies editor rejection triggers reviser and re-review
- [ ] Word count gate test verifies rejection of non-compliant chapters
- [ ] Concurrency test verifies trigger-next-chapter respects limits
- [ ] Stalled run test verifies reconcile-enqueuer detects and re-enqueues stalled runs
- [ ] Continuity propagation test verifies state accumulates across chapters
- [ ] Escalation test verifies max revision round handling
- [ ] All tests use mocked AWS and GitHub services (no real API calls)
- [ ] Tests can run in CI without AWS credentials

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
- **`lambda-webhook-handler`** — Implement GitHub webhook handler Lambda
  > ### What to build
- **`lambda-bootstrap-project`** — Implement bootstrap-project Lambda handler
  > ### What to build
- **`lambda-bootstrap-repo`** — Implement bootstrap-repo Lambda handler
  > ### What to build
- **`lambda-generate-outline`** — Implement generate-outline Lambda handler
  > ### What to build
- **`lambda-plan-chapters`** — Implement plan-chapters Lambda handler
  > ### What to build
- **`lambda-create-issues`** — Implement create-issues Lambda handler
  > ### What to build
- **`lambda-trigger-chapter`** — Implement trigger-chapter and trigger-next-chapter Lambda handlers
  > ### What to build
- **`lambda-reconcile`** — Implement reconcile and reconcile-enqueuer Lambda handlers
  > ### What to build
- **`lambda-review-chapter`** — Implement review-chapter Lambda handler
  > ### What to build
- **`lambda-revise-chapter`** — Implement revise-chapter Lambda handler
  > ### What to build
- **`lambda-merge-chapter`** — Implement merge-chapter Lambda handler
  > ### What to build
- **`lambda-continuity-check`** — Implement continuity-check Lambda handler
  > ### What to build

## Implementation Plan

This is task 27 of 27 in execution order:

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
19. Implement review-chapter Lambda handler
20. Implement revise-chapter Lambda handler
21. Implement merge-chapter Lambda handler
22. Implement continuity-check Lambda handler
23. Implement base Docker image and shared worker runtime for ECS tasks
24. Implement CDK foundation stack: VPC, DynamoDB, SQS, ECR
25. Implement CDK constructs for Lambda functions, ECS tasks, and API Gateway
26. Implement CDK constructs for Step Functions, EventBridge, and CloudWatch alarms
27. **Implement integration tests for the full pipeline** (this task)

## Reference Documentation

- [`docs/HLD.md`](https://github.com/tdrml/auto-graph/blob/main/docs/HLD.md) - High-Level Design
- [`docs/ARCHITECTURE.md`](https://github.com/tdrml/auto-graph/blob/main/docs/ARCHITECTURE.md) - Architecture

## Risk Level

**High**

---
<!-- platform_task_id: end-to-end-tests -->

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
   gh pr create --title "feat: <concise summary>" --body "Closes #28

<detailed description of what was changed and why>"
   ```

IMPORTANT: The PR body MUST include "Closes #28" on its own line to link it to the issue.