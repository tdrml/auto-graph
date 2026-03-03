# Implement writing-domain utilities module

> **GitHub Issue:** #8 — Any pull request for this task MUST reference `Closes #8` in the PR body.

---
platform_task_id: core-writing-utils
depends_on:
  - setup-monorepo
---

## Description

### What to build
Create the `writing/` sub-module within `@auto-graph/core` that provides writing-domain utilities: continuity state tracking, word count validation, chapter markdown parsing, and style checking. These utilities are consumed by Lambda handlers and ECS workers throughout the pipeline.

### Requirements
1. **Continuity tracking**: Define a `ContinuityState` type with:
   - `characters`: array of `{ name, aliases[], currentLocation, status (alive|dead|unknown), lastAppearanceChapter, relationships[] }`
   - `timeline`: array of `{ chapterNumber, events[], timeOfDay?, dayNumber? }`
   - `plotThreads`: array of `{ threadId, title, status (open|resolved|abandoned), introducedChapter, lastMentionedChapter, keyEvents[] }`
   - `worldState`: `Record<string, string>` for arbitrary world-building facts
2. **Continuity merging**: Provide `mergeContinuityState(existing: ContinuityState, update: Partial<ContinuityState>): ContinuityState` that merges an incremental update from a continuity-checker into the running state
3. **Word count validation**: Provide `validateWordCount(text: string, target: { min: number, max: number }): { valid: boolean, wordCount: number, deviation: number }`. Count words by splitting on whitespace after stripping markdown formatting.
4. **Chapter markdown parsing**: Provide `parseChapterMarkdown(content: string): { title: string, chapterNumber: number, sections: string[], wordCount: number, rawContent: string }`. Expect chapters as markdown with a level-1 heading like `# Chapter 1: Title Here`
5. **Chapter file path helper**: Provide `getChapterFilePath(chapterNumber: number): string` returning `manuscript/chapter-{NN}.md` (zero-padded two digits)
6. **Style checking**: Provide `checkStyleConsistency(text: string, expectedStyle: { tense: string, pov: string }): { issues: StyleIssue[] }` where `StyleIssue` is `{ type: 'tense-shift' | 'pov-shift' | 'passive-voice-excess', description: string, excerpt: string }`. This can use simple heuristics (regex-based pattern matching for common tense/POV indicators) — it does not need to be comprehensive since the AI editor does the real review.
7. **Manuscript assembly**: Provide `assembleManuscript(chapters: { chapterNumber: number, content: string }[]): string` that concatenates chapters in order with page breaks (`\n\n---\n\n`) between them

### Implementation details
- Create `packages/core/src/writing/index.ts` (barrel export)
- Create `packages/core/src/writing/types.ts` for `ContinuityState`, `StyleIssue`, and related types
- Create `packages/core/src/writing/continuity.ts` for continuity state types and `mergeContinuityState`
- Create `packages/core/src/writing/word-count.ts` for `validateWordCount`
- Create `packages/core/src/writing/markdown.ts` for `parseChapterMarkdown` and `assembleManuscript`
- Create `packages/core/src/writing/style.ts` for `checkStyleConsistency`
- Create `packages/core/src/writing/paths.ts` for `getChapterFilePath`
- Word count: strip markdown syntax (headings, bold, italic, links, images) before counting
- Chapter number zero-padding: `String(num).padStart(2, '0')`
- Style checker heuristics: look for past-tense verbs (common -ed endings) vs present-tense indicators, first-person pronouns (I, me, my) vs third-person (he, she, they), excessive passive voice patterns (was/were + past participle)
- Add unit tests for all functions with sample markdown content

### Acceptance criteria
- [ ] `ContinuityState` type is defined with all specified fields
- [ ] `mergeContinuityState` correctly merges character updates, new timeline events, and plot thread changes
- [ ] `validateWordCount` accurately counts words and returns deviation from target
- [ ] `parseChapterMarkdown` extracts title, chapter number, and sections from well-formed chapter markdown
- [ ] `getChapterFilePath(3)` returns `manuscript/chapter-03.md`
- [ ] `checkStyleConsistency` identifies basic tense shifts and POV shifts
- [ ] `assembleManuscript` concatenates chapters in correct order with separators
- [ ] Unit tests pass for all utility functions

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
- **`setup-monorepo`** — Initialize TypeScript monorepo with pnpm workspaces
  > ### What to build

## Implementation Plan

This is task 7 of 27 in execution order:

1. Initialize TypeScript monorepo with pnpm workspaces
2. Implement Zod-validated configuration module
3. Implement structured JSON logger with correlation IDs
4. Implement DynamoDB data access services for five tables
5. Implement Octokit wrapper for GitHub operations
6. Implement SQS work-item type definitions and enqueue helper
7. **Implement writing-domain utilities module** (this task)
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
27. Implement integration tests for the full pipeline

## Reference Documentation

- [`docs/HLD.md`](https://github.com/tdrml/auto-graph/blob/main/docs/HLD.md) - High-Level Design
- [`docs/ARCHITECTURE.md`](https://github.com/tdrml/auto-graph/blob/main/docs/ARCHITECTURE.md) - Architecture

## Risk Level

**Medium**

---
<!-- platform_task_id: core-writing-utils -->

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
   gh pr create --title "feat: <concise summary>" --body "Closes #8

<detailed description of what was changed and why>"
   ```

IMPORTANT: The PR body MUST include "Closes #8" on its own line to link it to the issue.