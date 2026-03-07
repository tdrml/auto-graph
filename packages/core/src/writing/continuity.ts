import type { ContinuityState, Character, TimelineEntry, PlotThread } from './types.js';

function mergeCharacters(existing: Character[], updates: Character[]): Character[] {
  const result = [...existing];
  for (const update of updates) {
    const idx = result.findIndex((c) => c.name === update.name);
    if (idx >= 0) {
      result[idx] = { ...result[idx], ...update };
    } else {
      result.push(update);
    }
  }
  return result;
}

function mergeTimeline(existing: TimelineEntry[], updates: TimelineEntry[]): TimelineEntry[] {
  const result = [...existing];
  for (const update of updates) {
    const idx = result.findIndex((t) => t.chapterNumber === update.chapterNumber);
    if (idx >= 0) {
      result[idx] = {
        ...result[idx],
        ...update,
        events: [...result[idx]!.events, ...update.events],
      };
    } else {
      result.push(update);
    }
  }
  return result.sort((a, b) => a.chapterNumber - b.chapterNumber);
}

function mergePlotThreads(existing: PlotThread[], updates: PlotThread[]): PlotThread[] {
  const result = [...existing];
  for (const update of updates) {
    const idx = result.findIndex((p) => p.threadId === update.threadId);
    if (idx >= 0) {
      result[idx] = {
        ...result[idx],
        ...update,
        keyEvents: [...result[idx]!.keyEvents, ...update.keyEvents],
      };
    } else {
      result.push(update);
    }
  }
  return result;
}

/**
 * Prune a ContinuityState for inclusion in prompts. The full state is kept in
 * the repo; this produces a smaller version that retains only the information
 * most relevant to the current chapter, preventing prompt size from growing
 * unboundedly.
 *
 * - timeline: keep only the last `windowSize` entries
 * - plotThreads: keep all threads but truncate keyEvents to last `windowSize`
 * - characters & worldState: kept in full (already bounded)
 */
export function pruneContinuityState(
  state: ContinuityState,
  windowSize = 5,
): ContinuityState {
  return {
    characters: state.characters,
    timeline: state.timeline.slice(-windowSize),
    plotThreads: state.plotThreads.map((thread) => ({
      ...thread,
      keyEvents: (thread.keyEvents ?? []).slice(-windowSize),
    })),
    worldState: state.worldState,
  };
}

export function mergeContinuityState(
  existing: ContinuityState,
  update: Partial<ContinuityState>,
): ContinuityState {
  return {
    characters: update.characters
      ? mergeCharacters(existing.characters, update.characters)
      : existing.characters,
    timeline: update.timeline
      ? mergeTimeline(existing.timeline, update.timeline)
      : existing.timeline,
    plotThreads: update.plotThreads
      ? mergePlotThreads(existing.plotThreads, update.plotThreads)
      : existing.plotThreads,
    worldState:
      update.worldState !== undefined
        ? { ...existing.worldState, ...update.worldState }
        : existing.worldState,
  };
}
