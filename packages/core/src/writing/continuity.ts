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
