export interface WorkerEnv {
  SYSTEM_PROMPT: string;
  REPO_NAME: string;
  GITHUB_TOKEN: string;
  GITHUB_ORG: string;
  WORKER_TYPE: string;
  PROJECT_ID: string;
  RUN_ID?: string | undefined;
  AWS_REGION?: string | undefined;
  DYNAMODB_TABLE_PREFIX?: string | undefined;
  CHAPTER_NUMBER?: string | undefined;
  BRANCH_NAME?: string | undefined;
  PR_NUMBER?: string | undefined;
  ISSUE_NUMBER?: string | undefined;
  DRY_RUN?: string | undefined;
}

export interface WorkerModule {
  prepare(repoDir: string, env: WorkerEnv): Promise<void>;
  finalize(repoDir: string, env: WorkerEnv): Promise<void>;
}
