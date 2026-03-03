import type { StyleIssue } from './types.js';

// Common past-tense markers (regular -ed verbs)
const PAST_TENSE_RE = /\b\w+ed\b/gi;
// Present-tense indicators: third-person singular -s/-es verbs, "is", "are", "has"
const PRESENT_TENSE_RE = /\b(is|are|has|says|walks|runs|looks|feels|seems|goes|does)\b/gi;

// First-person pronouns
const FIRST_PERSON_RE = /\b(I|me|my|mine|myself|we|us|our|ours|ourselves)\b/g;
// Third-person pronouns
const THIRD_PERSON_RE = /\b(he|him|his|she|her|hers|they|them|their|theirs)\b/gi;

// Passive voice: was/were/is/are + past participle (rough heuristic)
const PASSIVE_VOICE_RE = /\b(was|were|is|are)\s+\w+ed\b/gi;
const PASSIVE_VOICE_THRESHOLD = 3;

function getSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function detectTenseShift(text: string, expectedTense: string): StyleIssue[] {
  const issues: StyleIssue[] = [];
  const sentences = getSentences(text);

  for (const sentence of sentences) {
    const hasPast = PAST_TENSE_RE.test(sentence);
    const hasPresent = PRESENT_TENSE_RE.test(sentence);

    // Reset lastIndex since we use the same regex with global flag
    PAST_TENSE_RE.lastIndex = 0;
    PRESENT_TENSE_RE.lastIndex = 0;

    if (expectedTense === 'past' && hasPresent && !hasPast) {
      issues.push({
        type: 'tense-shift',
        description: 'Sentence appears to use present tense in a past-tense narrative',
        excerpt: sentence.length > 100 ? sentence.slice(0, 100) + '…' : sentence,
      });
    } else if (expectedTense === 'present' && hasPast && !hasPresent) {
      issues.push({
        type: 'tense-shift',
        description: 'Sentence appears to use past tense in a present-tense narrative',
        excerpt: sentence.length > 100 ? sentence.slice(0, 100) + '…' : sentence,
      });
    }
  }

  return issues;
}

function detectPovShift(text: string, expectedPov: string): StyleIssue[] {
  const issues: StyleIssue[] = [];
  const sentences = getSentences(text);

  for (const sentence of sentences) {
    const hasFirstPerson = FIRST_PERSON_RE.test(sentence);
    const hasThirdPerson = THIRD_PERSON_RE.test(sentence);

    FIRST_PERSON_RE.lastIndex = 0;
    THIRD_PERSON_RE.lastIndex = 0;

    if (expectedPov === 'third-person' && hasFirstPerson && !hasThirdPerson) {
      issues.push({
        type: 'pov-shift',
        description: 'Sentence uses first-person pronouns in a third-person narrative',
        excerpt: sentence.length > 100 ? sentence.slice(0, 100) + '…' : sentence,
      });
    } else if (expectedPov === 'first-person' && hasThirdPerson && !hasFirstPerson) {
      issues.push({
        type: 'pov-shift',
        description: 'Sentence uses third-person pronouns in a first-person narrative',
        excerpt: sentence.length > 100 ? sentence.slice(0, 100) + '…' : sentence,
      });
    }
  }

  return issues;
}

function detectPassiveVoiceExcess(text: string): StyleIssue[] {
  const matches = text.match(PASSIVE_VOICE_RE) ?? [];
  PASSIVE_VOICE_RE.lastIndex = 0;

  if (matches.length >= PASSIVE_VOICE_THRESHOLD) {
    return [
      {
        type: 'passive-voice-excess',
        description: `Found ${matches.length} passive voice constructions`,
        excerpt: matches.slice(0, 3).join(', '),
      },
    ];
  }

  return [];
}

export function checkStyleConsistency(
  text: string,
  expectedStyle: { tense: string; pov: string },
): { issues: StyleIssue[] } {
  const issues: StyleIssue[] = [
    ...detectTenseShift(text, expectedStyle.tense),
    ...detectPovShift(text, expectedStyle.pov),
    ...detectPassiveVoiceExcess(text),
  ];

  return { issues };
}
