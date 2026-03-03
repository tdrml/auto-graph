export interface CheckResult {
  passed: boolean;
  detail: string;
}

export interface MergeReadiness {
  ready: boolean;
  reasons: string[];
  checks: {
    wordCount: CheckResult;
    editorialApproval: CheckResult;
    continuityPass: CheckResult;
  };
}
