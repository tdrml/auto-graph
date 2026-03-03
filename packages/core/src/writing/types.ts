export type CharacterStatus = 'alive' | 'dead' | 'unknown';

export interface Character {
  name: string;
  aliases: string[];
  currentLocation: string;
  status: CharacterStatus;
  lastAppearanceChapter: number;
  relationships: string[];
}

export interface TimelineEntry {
  chapterNumber: number;
  events: string[];
  timeOfDay?: string;
  dayNumber?: number;
}

export type PlotThreadStatus = 'open' | 'resolved' | 'abandoned';

export interface PlotThread {
  threadId: string;
  title: string;
  status: PlotThreadStatus;
  introducedChapter: number;
  lastMentionedChapter: number;
  keyEvents: string[];
}

export interface ContinuityState {
  characters: Character[];
  timeline: TimelineEntry[];
  plotThreads: PlotThread[];
  worldState: Record<string, string>;
}

export type StyleIssueType = 'tense-shift' | 'pov-shift' | 'passive-voice-excess';

export interface StyleIssue {
  type: StyleIssueType;
  description: string;
  excerpt: string;
}
