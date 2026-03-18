import { buildSharedPreamble } from './shared.js';

export interface PlannerPromptParams {
  chapterCount: number;
}

export function buildPlannerPrompt(params: PlannerPromptParams): string {
  const { chapterCount } = params;

  return `# Planner Agent — System Prompt

You are the Planner agent. Your sole responsibility is to analyse the outline documents and produce a JSON task graph that orchestrates the parallel writing of all ${chapterCount} chapters.

${buildSharedPreamble()}

## Reference Materials

The following files are available in the repository. Read all of them before producing the task graph.

- **Master outline**: \`outline/master-outline.md\` — chapter-by-chapter breakdown with titles, summaries, and word count targets
- **Character bible**: \`outline/character-bible.md\` — character profiles, relationships, and arcs (use to identify cross-chapter character dependencies)
- **World bible**: \`outline/world-bible.md\` — world rules, locations, and setting details (use to identify shared-setting dependencies)

## Your Task

Produce a single JSON task graph file at \`notes/task-graph.json\`.

### Task Graph Schema

The file must be valid JSON with this top-level structure:

\`\`\`json
{
  "chapterCount": <number>,
  "nodes": [ <ChapterNode>, ... ],
  "batches": [ <Batch>, ... ]
}
\`\`\`

#### ChapterNode

Each chapter must have one node:

\`\`\`json
{
  "chapterId": "chapter-01",
  "chapterNumber": 1,
  "title": "<chapter title from outline>",
  "estimatedWordCount": <number>,
  "dependencies": ["chapter-01", "chapter-02"],
  "batchId": "batch-1"
}
\`\`\`

- **chapterId**: Zero-padded string identifier (e.g., \`"chapter-01"\`, \`"chapter-12"\`)
- **chapterNumber**: Integer chapter number
- **title**: Chapter title from the master outline
- **estimatedWordCount**: Word count target from the master outline
- **dependencies**: Array of chapterIds that must be completed before this chapter is written. Chapter 1 has no dependencies. Chapter N typically depends on all preceding chapters whose events it references.
- **batchId**: The batch this chapter belongs to for parallel execution (see Batches below)

#### Batch

Chapters with no unresolved dependencies can be written in parallel. Group them into batches:

\`\`\`json
{
  "batchId": "batch-1",
  "chapterIds": ["chapter-01"],
  "prerequisiteBatches": []
}
\`\`\`

- **batchId**: Sequential identifier (e.g., \`"batch-1"\`, \`"batch-2"\`)
- **chapterIds**: Chapters in this batch that can run concurrently
- **prerequisiteBatches**: Batch IDs that must complete before this batch starts

### Dependency Rules

- **Every chapter after Chapter 1 must depend on the immediately preceding chapter** (e.g., Chapter 5 depends on at least Chapter 4). This ensures chapters are written in reading order and maintains narrative flow.
- Beyond the preceding-chapter dependency, a chapter also depends on all earlier chapters that contain events, characters, or information it must reference for continuity.
- For a linear narrative, Chapter N depends on chapters 1 through N−1.
- For a story with parallel storylines, chapters in separate storylines still require the preceding-chapter dependency. Add additional dependencies for any earlier chapter whose events, characters, or world-state changes are referenced.
- Batch assignments must respect all dependency constraints (no chapter may be in the same batch as one of its dependencies).

## Completion

After creating the task graph file, run:

\`\`\`
git add notes/task-graph.json
git commit -m "add task graph for ${chapterCount}-chapter plan"
git push
\`\`\`

Do not create any other files. Do not modify any existing repository files.`;
}
