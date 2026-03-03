import { validateWordCount } from '../writing/word-count.js';
import type { MergeReadiness, CheckResult } from './types.js';

export interface EvaluateMergeReadinessParams {
  chapterContent: string;
  wordCountTarget: { min: number; max: number };
  editorialVerdict: 'APPROVED' | 'CHANGES_REQUESTED' | 'PENDING';
  continuityStatus: 'PASSED' | 'ISSUES_FOUND' | 'PENDING';
}

export function evaluateMergeReadiness(params: EvaluateMergeReadinessParams): MergeReadiness {
  const { chapterContent, wordCountTarget, editorialVerdict, continuityStatus } = params;

  // Word count check
  const { valid: wordCountValid, wordCount, deviation } = validateWordCount(
    chapterContent,
    wordCountTarget,
  );
  const wordCountCheck: CheckResult = wordCountValid
    ? { passed: true, detail: `Word count ${wordCount} is within range [${wordCountTarget.min}, ${wordCountTarget.max}].` }
    : deviation < 0
      ? { passed: false, detail: `Word count ${wordCount} is below minimum ${wordCountTarget.min} by ${Math.abs(deviation)} words.` }
      : { passed: false, detail: `Word count ${wordCount} exceeds maximum ${wordCountTarget.max} by ${deviation} words.` };

  // Editorial approval check
  const editorialPassed = editorialVerdict === 'APPROVED';
  const editorialCheck: CheckResult = editorialPassed
    ? { passed: true, detail: 'Editorial verdict is APPROVED.' }
    : { passed: false, detail: `Editorial verdict is ${editorialVerdict}, not APPROVED.` };

  // Continuity pass check (PENDING is acceptable)
  const continuityPassed = continuityStatus === 'PASSED' || continuityStatus === 'PENDING';
  const continuityCheck: CheckResult = continuityPassed
    ? continuityStatus === 'PENDING'
      ? { passed: true, detail: 'Continuity check is PENDING (runs after merge).' }
      : { passed: true, detail: 'Continuity check PASSED.' }
    : { passed: false, detail: 'Continuity check found ISSUES_FOUND.' };

  // Collect failure reasons (continuity failure is reported but does not block)
  const reasons: string[] = [];
  if (!wordCountCheck.passed) {
    reasons.push(wordCountCheck.detail);
  }
  if (!editorialCheck.passed) {
    reasons.push(editorialCheck.detail);
  }
  if (!continuityCheck.passed) {
    reasons.push(continuityCheck.detail);
  }

  // ready only when word count AND editorial approval pass
  const ready = wordCountCheck.passed && editorialCheck.passed;

  return {
    ready,
    reasons,
    checks: {
      wordCount: wordCountCheck,
      editorialApproval: editorialCheck,
      continuityPass: continuityCheck,
    },
  };
}
