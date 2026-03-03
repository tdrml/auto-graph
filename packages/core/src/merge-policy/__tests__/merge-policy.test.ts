import { describe, it, expect } from 'vitest';
import { evaluateMergeReadiness } from '../index.js';

const baseContent = 'The quick brown fox jumps over the lazy dog and runs away quickly now.';
// 13 words
const wordCountTarget = { min: 10, max: 20 };

describe('evaluateMergeReadiness', () => {
  describe('all checks pass', () => {
    it('returns ready: true when word count in range and editorial APPROVED', () => {
      const result = evaluateMergeReadiness({
        chapterContent: baseContent,
        wordCountTarget,
        editorialVerdict: 'APPROVED',
        continuityStatus: 'PASSED',
      });
      expect(result.ready).toBe(true);
      expect(result.reasons).toHaveLength(0);
      expect(result.checks.wordCount.passed).toBe(true);
      expect(result.checks.editorialApproval.passed).toBe(true);
      expect(result.checks.continuityPass.passed).toBe(true);
    });

    it('returns ready: true with continuity PENDING (does not block)', () => {
      const result = evaluateMergeReadiness({
        chapterContent: baseContent,
        wordCountTarget,
        editorialVerdict: 'APPROVED',
        continuityStatus: 'PENDING',
      });
      expect(result.ready).toBe(true);
      expect(result.reasons).toHaveLength(0);
      expect(result.checks.continuityPass.passed).toBe(true);
      expect(result.checks.continuityPass.detail).toContain('PENDING');
    });
  });

  describe('word count failure', () => {
    it('returns ready: false when word count is below minimum', () => {
      const result = evaluateMergeReadiness({
        chapterContent: 'Too short.',
        wordCountTarget: { min: 10, max: 20 },
        editorialVerdict: 'APPROVED',
        continuityStatus: 'PASSED',
      });
      expect(result.ready).toBe(false);
      expect(result.checks.wordCount.passed).toBe(false);
      expect(result.checks.wordCount.detail).toContain('below minimum');
      expect(result.reasons).toContain(result.checks.wordCount.detail);
    });

    it('returns ready: false when word count exceeds maximum', () => {
      const longContent = Array(25).fill('word').join(' ');
      const result = evaluateMergeReadiness({
        chapterContent: longContent,
        wordCountTarget: { min: 1, max: 10 },
        editorialVerdict: 'APPROVED',
        continuityStatus: 'PASSED',
      });
      expect(result.ready).toBe(false);
      expect(result.checks.wordCount.passed).toBe(false);
      expect(result.checks.wordCount.detail).toContain('exceeds maximum');
      expect(result.reasons).toContain(result.checks.wordCount.detail);
    });
  });

  describe('editorial approval failure', () => {
    it('returns ready: false when editorial verdict is CHANGES_REQUESTED', () => {
      const result = evaluateMergeReadiness({
        chapterContent: baseContent,
        wordCountTarget,
        editorialVerdict: 'CHANGES_REQUESTED',
        continuityStatus: 'PASSED',
      });
      expect(result.ready).toBe(false);
      expect(result.checks.editorialApproval.passed).toBe(false);
      expect(result.checks.editorialApproval.detail).toContain('CHANGES_REQUESTED');
      expect(result.reasons).toContain(result.checks.editorialApproval.detail);
    });

    it('returns ready: false when editorial verdict is PENDING', () => {
      const result = evaluateMergeReadiness({
        chapterContent: baseContent,
        wordCountTarget,
        editorialVerdict: 'PENDING',
        continuityStatus: 'PASSED',
      });
      expect(result.ready).toBe(false);
      expect(result.checks.editorialApproval.passed).toBe(false);
      expect(result.checks.editorialApproval.detail).toContain('PENDING');
    });
  });

  describe('continuity failure', () => {
    it('does not block merge when continuity is ISSUES_FOUND', () => {
      const result = evaluateMergeReadiness({
        chapterContent: baseContent,
        wordCountTarget,
        editorialVerdict: 'APPROVED',
        continuityStatus: 'ISSUES_FOUND',
      });
      // ISSUES_FOUND is reported but does NOT block merge readiness
      expect(result.ready).toBe(true);
      expect(result.checks.continuityPass.passed).toBe(false);
      expect(result.checks.continuityPass.detail).toContain('ISSUES_FOUND');
      expect(result.reasons).toContain(result.checks.continuityPass.detail);
    });

    it('includes continuity failure in reasons even when other checks pass', () => {
      const result = evaluateMergeReadiness({
        chapterContent: baseContent,
        wordCountTarget,
        editorialVerdict: 'APPROVED',
        continuityStatus: 'ISSUES_FOUND',
      });
      expect(result.reasons.length).toBeGreaterThan(0);
      expect(result.reasons.some((r) => r.includes('ISSUES_FOUND'))).toBe(true);
    });
  });

  describe('multiple failures', () => {
    it('reports all failures when word count and editorial both fail', () => {
      const result = evaluateMergeReadiness({
        chapterContent: 'Too short.',
        wordCountTarget: { min: 100, max: 200 },
        editorialVerdict: 'CHANGES_REQUESTED',
        continuityStatus: 'PASSED',
      });
      expect(result.ready).toBe(false);
      expect(result.reasons).toHaveLength(2);
      expect(result.checks.wordCount.passed).toBe(false);
      expect(result.checks.editorialApproval.passed).toBe(false);
    });

    it('reports all three failures when all checks fail', () => {
      const result = evaluateMergeReadiness({
        chapterContent: 'Too short.',
        wordCountTarget: { min: 100, max: 200 },
        editorialVerdict: 'CHANGES_REQUESTED',
        continuityStatus: 'ISSUES_FOUND',
      });
      expect(result.ready).toBe(false);
      expect(result.reasons).toHaveLength(3);
    });

    it('reports word count and continuity failures independently', () => {
      const result = evaluateMergeReadiness({
        chapterContent: 'Too short.',
        wordCountTarget: { min: 100, max: 200 },
        editorialVerdict: 'APPROVED',
        continuityStatus: 'ISSUES_FOUND',
      });
      expect(result.ready).toBe(false);
      expect(result.reasons).toHaveLength(2);
      expect(result.checks.wordCount.passed).toBe(false);
      expect(result.checks.editorialApproval.passed).toBe(true);
      expect(result.checks.continuityPass.passed).toBe(false);
    });
  });

  describe('reasons array', () => {
    it('contains descriptive messages for failing checks', () => {
      const result = evaluateMergeReadiness({
        chapterContent: 'Too short.',
        wordCountTarget: { min: 100, max: 200 },
        editorialVerdict: 'CHANGES_REQUESTED',
        continuityStatus: 'PASSED',
      });
      for (const reason of result.reasons) {
        expect(typeof reason).toBe('string');
        expect(reason.length).toBeGreaterThan(0);
      }
    });

    it('returns empty reasons array when all checks pass', () => {
      const result = evaluateMergeReadiness({
        chapterContent: baseContent,
        wordCountTarget,
        editorialVerdict: 'APPROVED',
        continuityStatus: 'PASSED',
      });
      expect(result.reasons).toHaveLength(0);
    });
  });
});
