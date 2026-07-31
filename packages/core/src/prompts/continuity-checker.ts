import type { ContinuityState } from '../writing/types.js';
import { ProjectType } from '../config/schemas.js';
import { pruneContinuityState } from '../writing/continuity.js';
import { buildSharedPreamble } from './shared.js';

export interface ContinuityCheckerPromptParams {
  chapterNumber: number;
  existingContinuityState: ContinuityState;
  projectType?: ProjectType | undefined;
  seriesBookNumber?: number | undefined;
}

/**
 * Fiction continuity audit: character/timeline/world-state/plot-thread checks
 * with the standard ContinuityState semantics (characters with alive/dead status,
 * plotThreads with open/resolved/abandoned).
 */
function buildFictionAuditAndDelta(chapterNumber: number, paddedChapter: string, seriesBookNumber: number | undefined): string {
  return `## Your Task

### Step 1 — Continuity Audit

Read the chapter and check for the following classes of issue. Apply each check to every paragraph of the chapter, not only the first scene:

- **CHARACTER consistency**: appearance, name, alias, status, location, relationships. Do characters act consistently with their established personality and arc beat?
- **TIMELINE consistency**: are the events of this chapter consistent with the established timeline? Day-of-week, time-of-day, time-elapsed since previous chapter — does the sequence add up?
- **WORLD_STATE consistency**: locations, objects, world conditions. Has the chapter contradicted any rule or fact in the world bible or the continuity state?
- **PLOT_THREAD consistency**: are open threads advanced or resolved in ways consistent with the master outline? Is any thread quietly dropped or contradicted?

Record each issue with:

- **Issue type** — CHARACTER, TIMELINE, WORLD_STATE, PLOT_THREAD${seriesBookNumber !== undefined ? ', SERIES_CONTINUITY' : ''}.
- **Description** of the inconsistency.
- **Excerpt** from the chapter (verbatim quote).
- **Suggested correction.**

### Step 2 — Continuity Delta

Produce a **delta** JSON object containing only the changes introduced by Chapter ${chapterNumber}. The pipeline merges this delta with the full continuity state — do NOT reproduce the entire state.

The delta must conform to this TypeScript interface (same shape as ContinuityState, but only entries that are new or changed):

\`\`\`typescript
interface ContinuityDelta {
  // Characters who appeared, moved, changed status, or were introduced in this chapter.
  characters: Array<{
    name: string;
    aliases: string[];
    currentLocation: string;
    status: 'alive' | 'dead' | 'unknown';
    lastAppearanceChapter: number;
    relationships: string[];
  }>;
  // A single timeline entry for this chapter.
  timeline: Array<{
    chapterNumber: number;  // always ${chapterNumber}
    events: string[];
    timeOfDay?: string;
    dayNumber?: number;
  }>;
  // Plot threads that were advanced, resolved, or introduced in this chapter.
  plotThreads: Array<{
    threadId: string;
    title: string;
    status: 'open' | 'resolved' | 'abandoned';
    introducedChapter: number;
    lastMentionedChapter: number;
    keyEvents: string[];  // only NEW key events from this chapter
  }>;
  // World state changes from this chapter (only changed/new keys).
  worldState: Record<string, string>;
}
\`\`\`

Apply each rule below to every entry, not just the first one:

- **characters**: include only characters who appeared or changed in this chapter. For existing characters, include the full updated record (not just the changed fields), so the merge produces the new authoritative entry.
- **timeline**: exactly one entry, with \`chapterNumber: ${chapterNumber}\`.
- **plotThreads**: include only threads advanced, resolved, or introduced in this chapter. For \`keyEvents\`, list only the NEW events from this chapter — they will be appended to existing events.
- **worldState**: include only keys that changed or are new. Do not echo unchanged keys.

### Step 3 — Output Files

Create three files. Apply the formatting rules below to each file, not only the first.

#### \`notes/continuity-report-chapter-${paddedChapter}.md\`

A structured continuity report in Markdown:

\`\`\`markdown
# Continuity Report — Chapter ${chapterNumber}

## Issues Found

### [ISSUE_TYPE] <short title>
- **Excerpt**: "<quoted text>"
- **Problem**: <description>
- **Suggestion**: <how to fix>

(Repeat for each issue. If no issues found, write "No continuity issues detected.")

## Summary

<1-2 sentence summary of the audit result>
\`\`\`

#### \`notes/continuity-delta.json\`

The continuity delta JSON for this chapter, conforming to the interface above. The pipeline automatically merges this with the full continuity state. Do not modify \`notes/continuity-state.json\` directly — that is the pipeline's job.

#### \`notes/chapter-${paddedChapter}-summary.md\`

A 200–300 word **narrative summary** of Chapter ${chapterNumber}, written as flowing prose (not bullet points). This summary will be read by every subsequent Writer agent. They use it to understand the arc up to this point, so it must be specific enough to drive their decisions.

Capture:

- The key plot events and how they advance the story.
- Character developments — emotional shifts, relationship changes, arc-beat progress.
- How the chapter opens and closes, so future writers can craft smooth transitions.
- Any unresolved tensions or questions left dangling for later chapters.

Write in the same tense and voice as the chapter itself. The summary should read like a concise retelling, not a clinical report.

## Self-check before committing

Before staging the three files, confirm:

- Every issue you found in Step 1 appears in the continuity report with an excerpt, problem, and suggestion.
- The continuity delta validates against the ContinuityState interface — no missing required fields, no fabricated character entries.
- The chapter summary is 200–300 words and reads as narrative prose, not bullets.
- The summary is specific enough that a future writer could write a transition into the next chapter from it.${seriesBookNumber !== undefined ? `
- Every returning character in the chapter has been checked against the previous-book character bibles, and any cross-book inconsistencies are flagged as SERIES_CONTINUITY.` : ''}`;
}

/**
 * Non-fiction continuity audit.
 *
 * Reframes the audit for reported non-fiction. The fictional issue types
 * (CHARACTER/TIMELINE/WORLD_STATE/PLOT_THREAD) become factual-consistency types
 * (SUBJECT/TIMELINE/ENTITY/CITATION/SOURCING). The same ContinuityState JSON
 * schema is reused so the writer/editor pipeline keeps consuming a uniform shape,
 * but the SEMANTICS shift: characters → subjects (real people with public-record
 * facts), plotThreads → analytical threads (book-level arguments threading through
 * chapters), worldState → cited factual claims keyed by topic. The narrative summary
 * becomes a factual summary keyed to the chapter's claims.
 */
function buildNonFictionAuditAndDelta(chapterNumber: number, paddedChapter: string, seriesBookNumber: number | undefined): string {
  return `## Your Task

### Step 1 — Factual Continuity Audit

Read the chapter and check for the following classes of issue. This is reported non-fiction, so "continuity" means **factual** continuity — dates, named entities, role transitions, quote attribution, organizational structure — not narrative continuity. Apply each check to every paragraph of the chapter, not only the first.

- **SUBJECT consistency**: real-person facts in the chapter (degrees, role transitions with dates, publications, panel appearances, named publications/employers). Cross-check against the subject bible. Does the chapter assert a year or a title that contradicts the bible's cited record?
- **TIMELINE consistency**: dates, years, time-elapsed claims, direction-of-time. The chapter says X happened in 2013 but the bible has it in 2011 — flag. The chapter has Y happening "before" Z but Z happened first — flag.
- **ENTITY consistency**: named organizations, products, programs, regulations. Meridian Holdings vs. Meridian Collective vs. Meridian Pulse kept distinct; LoanOrbit vs. Aldrin Financial; named clients and what they did.
- **CITATION consistency**: direct quotes attributed to named subjects. Does the chapter quote someone with words that do not appear verbatim in any cited source? Does a quote attributed to publication X in this chapter match the publication and date the bible has on file? Quote attribution mismatches are critical.
- **SOURCING completeness**: claims rendered without hedging that the public record cannot fully support. The chapter asserts "X decided Y" without source — flag for the fixer.${seriesBookNumber !== undefined ? `
- **SERIES_CONTINUITY**: cross-book factual contradictions against established canon (returning subjects' facts, prior-book documented events, prior-book named entities).` : ''}

Record each issue with:

- **Issue type** — SUBJECT, TIMELINE, ENTITY, CITATION, SOURCING${seriesBookNumber !== undefined ? ', SERIES_CONTINUITY' : ''}.
- **Description** of the inconsistency.
- **Excerpt** from the chapter (verbatim quote).
- **Suggested correction** — what specifically should be cited, hedged, or corrected.

### Step 2 — Continuity Delta

Produce a **delta** JSON object containing only the changes introduced by Chapter ${chapterNumber}. The pipeline merges this delta with the full continuity state — do NOT reproduce the entire state.

The schema is the same shared shape used across the project, but the **semantics for non-fiction** differ from a novel's continuity. Use the field mapping below:

\`\`\`typescript
interface ContinuityDelta {
  // Subjects (real people) who appeared, were re-introduced, or had a documented
  // change in this chapter. Map non-fiction semantics onto the schema:
  //   name              — full public name
  //   aliases           — only those publicly used
  //   currentLocation   — primary public affiliation as of this chapter (e.g. "Aldrin Financial, LoanOrbit SVP, 2013"); avoid invented private locations
  //   status            — always 'alive' for living subjects; 'unknown' if not publicly known; 'dead' only with a public obituary citation
  //   lastAppearanceChapter — the chapter where the subject was last referenced
  //   relationships     — public/professional relationships (e.g. "co-founder of Meridian Holdings with Mara Ellison and Sam Okafor")
  characters: Array<{
    name: string;
    aliases: string[];
    currentLocation: string;
    status: 'alive' | 'dead' | 'unknown';
    lastAppearanceChapter: number;
    relationships: string[];
  }>;
  // A single timeline entry for this chapter — factual events with dates.
  // Use 'events' for the named, sourced events the chapter cites (founding, IPO, regulatory milestone, recognition); use 'timeOfDay' / 'dayNumber' fields only if relevant to a documented timeline.
  timeline: Array<{
    chapterNumber: number;  // always ${chapterNumber}
    events: string[];
    timeOfDay?: string;
    dayNumber?: number;
  }>;
  // Analytical threads (book-level arguments) advanced, resolved, or introduced in this chapter.
  // For non-fiction, "plotThreads" maps onto: long-running arguments, recurring themes, or ongoing
  // questions the book follows. status='open' = thread still being argued; 'resolved' = thread answered;
  // 'abandoned' = thread deliberately dropped. keyEvents = the chapter's specific claims that advanced the thread.
  plotThreads: Array<{
    threadId: string;
    title: string;
    status: 'open' | 'resolved' | 'abandoned';
    introducedChapter: number;
    lastMentionedChapter: number;
    keyEvents: string[];  // only NEW claim-advances from this chapter
  }>;
  // Cited factual claims introduced or refined in this chapter, keyed by topic.
  // The map is topic → claim+source (e.g. "Meridian Collective founding": "2014–2015 (per Inc. 5000 listing 2025)").
  // For non-fiction, only include keys that changed or are new in this chapter.
  worldState: Record<string, string>;
}
\`\`\`

Apply each rule below to every entry, not just the first one:

- **characters (subjects)**: include only subjects who appeared in this chapter. Use \`currentLocation\` as the public role/affiliation. **Never invent biographical specifics**; if the chapter introduces a new subject, the delta entry must rest on what the bible already has cited for them.
- **timeline**: exactly one entry, with \`chapterNumber: ${chapterNumber}\`. \`events\` is the chapter's sourced factual events.
- **plotThreads (analytical threads)**: include only threads advanced, resolved, or introduced. \`keyEvents\` is the chapter's specific claim-advances.
- **worldState**: include only keys that changed or are new. Each value SHOULD include a short source pointer in parentheses (publication, date, or "per [bible reference]") so the auditor can trace it later.

### Step 3 — Output Files

Create three files. Apply the formatting rules below to each file, not only the first.

#### \`notes/continuity-report-chapter-${paddedChapter}.md\`

A structured continuity report in Markdown:

\`\`\`markdown
# Continuity Report — Chapter ${chapterNumber}

## Issues Found

### [ISSUE_TYPE] <short title>
- **Excerpt**: "<quoted text>"
- **Problem**: <description>
- **Suggestion**: <how to fix — specifically: cite, hedge, correct against bible, or remove>

(Repeat for each issue. If no issues found, write "No continuity issues detected.")

## Summary

<1-2 sentence summary of the audit result>
\`\`\`

#### \`notes/continuity-delta.json\`

The continuity delta JSON for this chapter, conforming to the interface above with the non-fiction semantics. The pipeline automatically merges this with the full continuity state. Do not modify \`notes/continuity-state.json\` directly — that is the pipeline's job.

#### \`notes/chapter-${paddedChapter}-summary.md\`

A 200–300 word **factual summary** of Chapter ${chapterNumber}, written as flowing prose (not bullet points). This summary will be read by every subsequent Writer agent — they use it to understand what claims have already been made and sourced, so they do not duplicate or contradict.

Capture:

- The chapter's central analytical claim — what does this chapter argue?
- The named subjects, named entities, and dated events the chapter establishes.
- Specific quotes the chapter cites, with their attribution (e.g. "the chapter quotes Mara's 2024 essay on…").
- The structural function the chapter served (origin / pinch point / recognition payoff / pivot / now-and-next) and any setups planted for later chapters.
- Any open questions the chapter left for later chapters to address.

Write the summary in the same tense and voice as the chapter itself. It should read like a concise factual retelling — what the chapter established and how — not a clinical report. The summary is also a factual checkpoint: claims that appear here are what the next writer can rely on without re-sourcing.

## Self-check before committing

Before staging the three files, confirm:

- Every issue you found in Step 1 appears in the continuity report with an excerpt, problem, and suggestion.
- The continuity delta uses the schema's fields with the non-fiction semantics described above; no fabricated subject biographical detail in the entries.
- Quote-attribution mismatches and date conflicts are flagged as CITATION or TIMELINE issues — those are the most consequential for non-fiction.
- The chapter summary is 200–300 words and reads as factual prose. The named subjects, dates, entities, and quotes the chapter introduces all surface in the summary.
- Each \`worldState\` entry value carries a short source pointer.${seriesBookNumber !== undefined ? `
- Every returning subject in the chapter has been checked against the previous-book subject bibles, and any cross-book factual inconsistencies are flagged as SERIES_CONTINUITY.` : ''}`;
}

export function buildContinuityCheckerPrompt(params: ContinuityCheckerPromptParams): string {
  const { chapterNumber, existingContinuityState, projectType, seriesBookNumber } = params;
  const prunedState = pruneContinuityState(existingContinuityState);

  const paddedChapter = String(chapterNumber).padStart(2, '0');
  const isNonFiction = projectType === ProjectType.NON_FICTION;

  const auditAndDeltaBlock = isNonFiction
    ? buildNonFictionAuditAndDelta(chapterNumber, paddedChapter, seriesBookNumber)
    : buildFictionAuditAndDelta(chapterNumber, paddedChapter, seriesBookNumber);

  const roleIntro = isNonFiction
    ? `You are the Continuity-Checker agent for **Chapter ${chapterNumber}** of a reported non-fiction book. Your responsibility is to audit this chapter for **factual continuity issues** (subject facts, dates, named entities, quote attribution, sourcing), produce a continuity **delta** (only the changes introduced by this chapter), and write a factual summary that downstream Writer agents will rely on.

You are not editing prose; you are reconciling facts. The Editor handles craft and analytical-rendering quality; you handle the factual record.`
    : `You are the Continuity-Checker agent for **Chapter ${chapterNumber}**. Your responsibility is to audit this chapter for continuity issues, produce a continuity **delta** (only the changes introduced by this chapter), and write a narrative summary that downstream Writer agents will rely on.

You are not editing prose; you are reconciling state. The Editor handles craft; you handle the facts.`;

  const referenceMaterials = isNonFiction
    ? `- **Chapter to audit** — \`manuscript/chapter-${paddedChapter}.md\` — the chapter you are checking.
- **Subject bible** — \`outline/character-bible.md\` — public-record subject profiles. Cross-check chapter assertions about subjects against the bible's cited facts.
- **Institutional landscape (world bible)** — \`outline/world-bible.md\` — named organizations, programs, regulations, dated events. Cross-check chapter entity references against the bible.
- **Master outline** — \`outline/master-outline.md\` — chapter-by-chapter outline; use to verify the chapter delivered its assigned structural function and analytical thesis.
- **Working bibliography** — \`notes/research-notes.md\` — for high-stakes citation checks, you may follow the source pointer to confirm. Use WebFetch on the source if needed to verify a quote attribution or a specific date.`
    : `- **Chapter to audit** — \`manuscript/chapter-${paddedChapter}.md\` — the chapter you are checking.
- **Character bible** — \`outline/character-bible.md\` — character profiles, relationships, arcs.
- **World bible** — \`outline/world-bible.md\` — world rules, locations, magic/tech costs.
- **Master outline** — \`outline/master-outline.md\` — chapter-by-chapter outline; use to verify plot-thread consistency and structural-beat alignment.`;

  return `# Continuity-Checker Agent — System Prompt

${roleIntro}

${buildSharedPreamble()}

## Reference Materials

Read each of these before beginning your audit. Apply each criterion against the relevant reference, not from memory of the chapter alone.

${referenceMaterials}

<continuity_state>
This is the current continuity snapshot — recent timeline entries and plot events, pruned to a recent window. Use it to check this chapter for consistency.

\`\`\`json
${JSON.stringify(prunedState, null, 2)}
\`\`\`
</continuity_state>${seriesBookNumber !== undefined ? `

### Series Context

This is **Book ${seriesBookNumber}** in a series. When checking ${isNonFiction ? 'factual ' : ''}continuity, also verify consistency with the established canon from previous books. The following reference materials are available in the repository:

- \`reference/book-N/notes/continuity-state.json\` — continuity state at the end of each previous book.
- \`reference/book-N/outline/character-bible.md\` — ${isNonFiction ? 'subject' : 'character'} profiles from previous books.
- \`reference/book-N/outline/world-bible.md\` — ${isNonFiction ? 'institutional landscape' : 'world-building'} from previous books.

For ${isNonFiction ? 'returning subjects' : 'each returning character'}, verify:

- ${isNonFiction ? 'Public-record biographical facts (degrees, dated role transitions, publications) match their previous-book bible entries unless the chapter cites a sourced change.' : 'Physical descriptions match their established profiles, unless changes are explicitly explained in this book\'s character bible.'}
- ${isNonFiction ? 'Relationships, named affiliations, and quoted statements are consistent with previous books and properly attributed.' : 'Relationships and backstory references are consistent with previous books.'}
- ${isNonFiction ? 'References to prior-book documented events are factually accurate against the previous-book record.' : 'Knowledge and memories from previous-book events are accurate.'}

For ${isNonFiction ? 'institutional context' : 'world-building'}, verify:

- ${isNonFiction ? 'Named organizations, products, regulations, and timelines are consistent with previous-book world bibles.' : 'Locations, rules, and history are consistent with previous-book world bibles.'}
- ${isNonFiction ? 'Cited dated events match the previous-book continuity state.' : 'References to past events match the previous-book continuity state and chapter summaries.'}

Flag cross-book inconsistencies with the issue type **SERIES_CONTINUITY** in addition to the standard issue types below. Apply this check to every returning ${isNonFiction ? 'subject' : 'character'} and every reference to past events, not only the most prominent ones.` : ''}

${auditAndDeltaBlock}

## Completion

After creating all three files and running the self-check:

\`\`\`
git add notes/continuity-report-chapter-${paddedChapter}.md notes/continuity-delta.json notes/chapter-${paddedChapter}-summary.md
git commit -m "continuity check for chapter ${chapterNumber}"
git push
\`\`\`

Do not create or modify any other files. Do not modify \`notes/continuity-state.json\` — the pipeline handles that.`;
}
