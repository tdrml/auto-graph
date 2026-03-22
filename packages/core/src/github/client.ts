import { Octokit } from '@octokit/rest';
import { retry } from '@octokit/plugin-retry';
import { throttling } from '@octokit/plugin-throttling';
import type { Logger } from '../logger/index.js';
import type {
  CreateRepoResult,
  DirectoryEntry,
  FileContent,
  IssueResult,
  IssueUpdate,
  MergeMethod,
  MergeResult,
  PRFile,
  PRResult,
  PRReview,
  PRReviewState,
  ProjectConfig,
  RepoRef,
} from './types.js';
import {
  STYLE_CSS,
  GENERATE_COVER_PY,
  buildBookWorkflow,
  metadataYaml,
  kdpYaml,
  publishingGuide,
} from '../templates/index.js';

const OctokitWithPlugins = Octokit.plugin(retry, throttling);

export class GitHubClient {
  constructor(
    private readonly octokit: Octokit,
    private readonly logger: Logger,
  ) {}

  withCorrelationId(correlationId: string): GitHubClient {
    return new GitHubClient(this.octokit, this.logger.withCorrelationId(correlationId));
  }

  // Repo operations

  async createRepo(
    org: string,
    name: string,
    description: string,
    correlationId?: string,
  ): Promise<CreateRepoResult> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.createRepo', { org, name });

    let data;
    try {
      ({ data } = await this.octokit.repos.createInOrg({
        org,
        name,
        description,
        private: true,
      }));
    } catch (err: unknown) {
      const status = (err as { status?: number }).status;
      if (status !== 404) throw err;
      log.info('github.createRepo: org endpoint returned 404, falling back to user repo', { org, name });
      ({ data } = await this.octokit.repos.createForAuthenticatedUser({
        name,
        description,
        private: true,
      }));
    }

    return {
      id: data.id,
      name: data.name,
      full_name: data.full_name,
      html_url: data.html_url,
      clone_url: data.clone_url ?? '',
      ssh_url: data.ssh_url ?? '',
    };
  }

  async addCollaborator(repo: RepoRef, username: string, correlationId?: string): Promise<void> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.addCollaborator', { ...repo, username });
    await this.octokit.repos.addCollaborator({
      owner: repo.owner,
      repo: repo.repo,
      username,
    });
  }

  async createScaffold(
    repo: RepoRef,
    projectConfig: ProjectConfig,
    correlationId?: string,
  ): Promise<void> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.createScaffold', { ...repo, title: projectConfig.title });

    // Seed the empty repo via the Contents API so the Git Data API becomes
    // available.  The Git trees/commits endpoints return 409 "Git Repository
    // is empty" on repos with no commits, and auto_init suffers from
    // propagation delays that cause persistent 404s in Lambda.
    log.info('github.createScaffold.seeding', { ...repo });
    await this.octokit.repos.createOrUpdateFileContents({
      owner: repo.owner,
      repo: repo.repo,
      path: '.gitkeep',
      message: 'init',
      content: Buffer.from('').toString('base64'),
    });

    // The Git Data API write endpoints (createTree) may still 404 briefly
    // after the Contents API seed commit.  Retry with exponential back-off.
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.doScaffold(repo, projectConfig, log);
        return;
      } catch (err: unknown) {
        const status = (err as { status?: number }).status;
        if (status === 404 && attempt < maxAttempts) {
          const delayMs = 2000 * 2 ** (attempt - 1); // 2s, 4s, 8s, 16s
          log.warn('github.createScaffold: Git Data API not ready, retrying', {
            attempt,
            delayMs,
          });
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        throw err;
      }
    }
  }

  private async doScaffold(
    repo: RepoRef,
    projectConfig: ProjectConfig,
    log: Logger,
  ): Promise<void> {
    const { data: refData } = await this.octokit.git.getRef({
      owner: repo.owner,
      repo: repo.repo,
      ref: 'heads/main',
    });
    const baseSha = refData.object.sha;

    const { data: commitData } = await this.octokit.git.getCommit({
      owner: repo.owner,
      repo: repo.repo,
      commit_sha: baseSha,
    });
    const baseTreeSha = commitData.tree.sha;

    const readmeContent = [
      `# ${projectConfig.title}`,
      '',
      `**Type**: ${projectConfig.projectType}`,
      `**Project ID**: ${projectConfig.projectId}`,
      `**Genre**: ${projectConfig.genre}`,
      `**Target Word Count**: ${projectConfig.targetWordCount}`,
      `**Chapter Count**: ${projectConfig.chapterCount}`,
      '',
    ].join('\n');

    const repoName = repo.repo;
    const bookMeta = {
      title: projectConfig.title,
      author: projectConfig.author,
      repoName,
    };

    const { data: treeData } = await this.octokit.git.createTree({
      owner: repo.owner,
      repo: repo.repo,
      base_tree: baseTreeSha,
      tree: [
        { path: 'manuscript/.gitkeep', mode: '100644', type: 'blob', content: '' },
        { path: 'outline/.gitkeep', mode: '100644', type: 'blob', content: '' },
        { path: 'notes/.gitkeep', mode: '100644', type: 'blob', content: '' },
        { path: 'continuity/.gitkeep', mode: '100644', type: 'blob', content: '' },
        { path: 'README.md', mode: '100644', type: 'blob', content: readmeContent },
        { path: 'PUBLISHING.md', mode: '100644', type: 'blob', content: publishingGuide(bookMeta) },
        { path: 'style.css', mode: '100644', type: 'blob', content: STYLE_CSS },
        { path: 'metadata.yaml', mode: '100644', type: 'blob', content: metadataYaml(bookMeta) },
        { path: 'kdp.yaml', mode: '100644', type: 'blob', content: kdpYaml(bookMeta) },
        { path: 'scripts/generate_cover.py', mode: '100755', type: 'blob', content: GENERATE_COVER_PY },
        { path: '.github/workflows/build-book.yml', mode: '100644', type: 'blob', content: buildBookWorkflow(repoName, false) },
      ],
    });

    const { data: newCommit } = await this.octokit.git.createCommit({
      owner: repo.owner,
      repo: repo.repo,
      message: `scaffold: initialize project structure for ${projectConfig.title}`,
      tree: treeData.sha,
      parents: [baseSha],
    });

    await this.octokit.git.updateRef({
      owner: repo.owner,
      repo: repo.repo,
      ref: 'heads/main',
      sha: newCommit.sha,
    });

    log.info('github.createScaffold.done', { ...repo });
  }

  // Issue operations

  async createIssue(
    repo: RepoRef,
    title: string,
    body: string,
    labels: string[],
    correlationId?: string,
  ): Promise<IssueResult> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.createIssue', { ...repo, title });
    const { data } = await this.octokit.issues.create({
      owner: repo.owner,
      repo: repo.repo,
      title,
      body,
      labels,
    });
    return {
      number: data.number,
      title: data.title,
      body: data.body ?? null,
      state: data.state,
      labels: data.labels.map((l) => (typeof l === 'string' ? { name: l } : { name: l.name })),
      html_url: data.html_url,
      created_at: data.created_at,
      updated_at: data.updated_at,
    };
  }

  async updateIssue(
    repo: RepoRef,
    issueNumber: number,
    update: IssueUpdate,
    correlationId?: string,
  ): Promise<IssueResult> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.updateIssue', { ...repo, issueNumber });
    const { data } = await this.octokit.issues.update({
      owner: repo.owner,
      repo: repo.repo,
      issue_number: issueNumber,
      ...update,
    });
    return {
      number: data.number,
      title: data.title,
      body: data.body ?? null,
      state: data.state,
      labels: data.labels.map((l) => (typeof l === 'string' ? { name: l } : { name: l.name })),
      html_url: data.html_url,
      created_at: data.created_at,
      updated_at: data.updated_at,
    };
  }

  async closeIssue(repo: RepoRef, issueNumber: number, correlationId?: string): Promise<void> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.closeIssue', { ...repo, issueNumber });
    await this.octokit.issues.update({
      owner: repo.owner,
      repo: repo.repo,
      issue_number: issueNumber,
      state: 'closed',
    });
  }

  async getIssue(
    repo: RepoRef,
    issueNumber: number,
    correlationId?: string,
  ): Promise<IssueResult> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.getIssue', { ...repo, issueNumber });
    const { data } = await this.octokit.issues.get({
      owner: repo.owner,
      repo: repo.repo,
      issue_number: issueNumber,
    });
    return {
      number: data.number,
      title: data.title,
      body: data.body ?? null,
      state: data.state,
      labels: data.labels.map((l) => (typeof l === 'string' ? { name: l } : { name: l.name })),
      html_url: data.html_url,
      created_at: data.created_at,
      updated_at: data.updated_at,
    };
  }

  async listIssues(
    repo: RepoRef,
    labels?: string[],
    correlationId?: string,
  ): Promise<IssueResult[]> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.listIssues', { ...repo, labels });
    const { data } = await this.octokit.issues.listForRepo({
      owner: repo.owner,
      repo: repo.repo,
      ...(labels !== undefined && labels.length > 0 ? { labels: labels.join(',') } : {}),
      state: 'all',
    });
    return data.map((issue) => ({
      number: issue.number,
      title: issue.title,
      body: issue.body ?? null,
      state: issue.state,
      labels: issue.labels.map((l) =>
        typeof l === 'string' ? { name: l } : { name: l.name },
      ),
      html_url: issue.html_url,
      created_at: issue.created_at,
      updated_at: issue.updated_at,
    }));
  }

  // PR operations

  async createPR(
    repo: RepoRef,
    head: string,
    base: string,
    title: string,
    body: string,
    correlationId?: string,
  ): Promise<PRResult> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.createPR', { ...repo, head, base, title });
    const { data } = await this.octokit.pulls.create({
      owner: repo.owner,
      repo: repo.repo,
      head,
      base,
      title,
      body,
    });
    return {
      number: data.number,
      title: data.title,
      body: data.body ?? null,
      state: data.state,
      html_url: data.html_url,
      head: { ref: data.head.ref, sha: data.head.sha },
      base: { ref: data.base.ref, sha: data.base.sha },
      merged: data.merged,
      merged_at: data.merged_at ?? null,
    };
  }

  async getPR(repo: RepoRef, prNumber: number, correlationId?: string): Promise<PRResult> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.getPR', { ...repo, prNumber });
    const { data } = await this.octokit.pulls.get({
      owner: repo.owner,
      repo: repo.repo,
      pull_number: prNumber,
    });
    return {
      number: data.number,
      title: data.title,
      body: data.body ?? null,
      state: data.state,
      html_url: data.html_url,
      head: { ref: data.head.ref, sha: data.head.sha },
      base: { ref: data.base.ref, sha: data.base.sha },
      merged: data.merged,
      merged_at: data.merged_at ?? null,
    };
  }

  async mergePR(
    repo: RepoRef,
    prNumber: number,
    mergeMethod: MergeMethod,
    correlationId?: string,
  ): Promise<MergeResult> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.mergePR', { ...repo, prNumber, mergeMethod });
    const { data } = await this.octokit.pulls.merge({
      owner: repo.owner,
      repo: repo.repo,
      pull_number: prNumber,
      merge_method: mergeMethod,
    });
    return {
      sha: data.sha ?? '',
      merged: data.merged,
      message: data.message,
    };
  }

  async addPRComment(
    repo: RepoRef,
    prNumber: number,
    body: string,
    correlationId?: string,
  ): Promise<void> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.addPRComment', { ...repo, prNumber });
    await this.octokit.issues.createComment({
      owner: repo.owner,
      repo: repo.repo,
      issue_number: prNumber,
      body,
    });
  }

  async listPRFiles(
    repo: RepoRef,
    prNumber: number,
    correlationId?: string,
  ): Promise<PRFile[]> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.listPRFiles', { ...repo, prNumber });
    const { data } = await this.octokit.pulls.listFiles({
      owner: repo.owner,
      repo: repo.repo,
      pull_number: prNumber,
    });
    return data.map((f) => ({
      filename: f.filename,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      changes: f.changes,
      patch: f.patch,
    }));
  }

  async getPRDiff(repo: RepoRef, prNumber: number, correlationId?: string): Promise<string> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.getPRDiff', { ...repo, prNumber });
    const response = await this.octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}', {
      owner: repo.owner,
      repo: repo.repo,
      pull_number: prNumber,
      headers: { accept: 'application/vnd.github.diff' },
    });
    return response.data as unknown as string;
  }

  // Content operations

  async getFileContent(
    repo: RepoRef,
    path: string,
    ref?: string,
    correlationId?: string,
  ): Promise<FileContent> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.getFileContent', { ...repo, path, ref });
    const { data } = await this.octokit.repos.getContent({
      owner: repo.owner,
      repo: repo.repo,
      path,
      ...(ref !== undefined ? { ref } : {}),
    });
    if (Array.isArray(data) || data.type !== 'file') {
      throw new Error(`Path ${path} is not a file`);
    }
    return {
      path: data.path,
      content: data.content ?? '',
      sha: data.sha,
      encoding: data.encoding ?? 'base64',
    };
  }

  async createOrUpdateFile(
    repo: RepoRef,
    path: string,
    content: string,
    message: string,
    branch?: string,
    correlationId?: string,
  ): Promise<void> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.createOrUpdateFile', { ...repo, path, branch });

    let sha: string | undefined;
    try {
      const existing = await this.getFileContent(repo, path, branch, correlationId);
      sha = existing.sha;
    } catch {
      // file does not exist yet
    }

    await this.octokit.repos.createOrUpdateFileContents({
      owner: repo.owner,
      repo: repo.repo,
      path,
      message,
      content: Buffer.from(content).toString('base64'),
      ...(sha !== undefined ? { sha } : {}),
      ...(branch !== undefined ? { branch } : {}),
    });
  }

  async listPullRequests(
    repo: RepoRef,
    head?: string,
    correlationId?: string,
  ): Promise<PRResult[]> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.listPullRequests', { ...repo, head });
    const { data } = await this.octokit.pulls.list({
      owner: repo.owner,
      repo: repo.repo,
      state: 'open',
      ...(head !== undefined ? { head: `${repo.owner}:${head}` } : {}),
    });
    return data.map((pr) => ({
      number: pr.number,
      title: pr.title,
      body: pr.body ?? null,
      state: pr.state,
      html_url: pr.html_url,
      head: { ref: pr.head.ref, sha: pr.head.sha },
      base: { ref: pr.base.ref, sha: pr.base.sha },
      merged: false,
      merged_at: pr.merged_at ?? null,
    }));
  }

  async listPRReviews(
    repo: RepoRef,
    prNumber: number,
    correlationId?: string,
  ): Promise<PRReview[]> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.listPRReviews', { ...repo, prNumber });
    const { data } = await this.octokit.pulls.listReviews({
      owner: repo.owner,
      repo: repo.repo,
      pull_number: prNumber,
    });
    return data.map((review) => ({
      id: review.id,
      state: review.state as PRReviewState,
      body: review.body,
      submitted_at: review.submitted_at ?? null,
      user: review.user ? { login: review.user.login } : null,
    }));
  }

  async createBranch(
    repo: RepoRef,
    branchName: string,
    fromRef?: string,
    correlationId?: string,
  ): Promise<void> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.createBranch', { ...repo, branchName, fromRef });

    const sourceRef = fromRef ?? 'main';
    const normalizedRef = sourceRef.startsWith('heads/') ? sourceRef : `heads/${sourceRef}`;

    const { data: refData } = await this.octokit.git.getRef({
      owner: repo.owner,
      repo: repo.repo,
      ref: normalizedRef,
    });

    await this.octokit.git.createRef({
      owner: repo.owner,
      repo: repo.repo,
      ref: `refs/heads/${branchName}`,
      sha: refData.object.sha,
    });
  }

  async listDirectory(
    repo: RepoRef,
    path: string,
    ref?: string,
    correlationId?: string,
  ): Promise<DirectoryEntry[]> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.listDirectory', { ...repo, path, ref });
    const { data } = await this.octokit.repos.getContent({
      owner: repo.owner,
      repo: repo.repo,
      path,
      ...(ref !== undefined ? { ref } : {}),
    });
    if (!Array.isArray(data)) {
      throw new Error(`Path ${path} is not a directory`);
    }
    return data.map((entry) => ({
      name: entry.name,
      path: entry.path,
      type: entry.type as DirectoryEntry['type'],
    }));
  }

  async commitFiles(
    repo: RepoRef,
    files: Array<{ path: string; content: string }>,
    message: string,
    branch?: string,
    correlationId?: string,
  ): Promise<void> {
    const log = correlationId ? this.logger.withCorrelationId(correlationId) : this.logger;
    log.info('github.commitFiles', { ...repo, fileCount: files.length, branch });

    const targetRef = branch ?? 'main';

    const { data: refData } = await this.octokit.git.getRef({
      owner: repo.owner,
      repo: repo.repo,
      ref: `heads/${targetRef}`,
    });
    const baseSha = refData.object.sha;

    const { data: commitData } = await this.octokit.git.getCommit({
      owner: repo.owner,
      repo: repo.repo,
      commit_sha: baseSha,
    });
    const baseTreeSha = commitData.tree.sha;

    const tree = files.map((f) => ({
      path: f.path,
      mode: '100644' as const,
      type: 'blob' as const,
      content: f.content,
    }));

    const { data: treeData } = await this.octokit.git.createTree({
      owner: repo.owner,
      repo: repo.repo,
      base_tree: baseTreeSha,
      tree,
    });

    const { data: newCommit } = await this.octokit.git.createCommit({
      owner: repo.owner,
      repo: repo.repo,
      message,
      tree: treeData.sha,
      parents: [baseSha],
    });

    await this.octokit.git.updateRef({
      owner: repo.owner,
      repo: repo.repo,
      ref: `heads/${targetRef}`,
      sha: newCommit.sha,
    });

    log.info('github.commitFiles.done', { ...repo, fileCount: files.length });
  }
}

export function createGitHubClient(token: string, logger: Logger): GitHubClient {
  const octokit = new OctokitWithPlugins({
    auth: token,
    throttle: {
      onRateLimit: (retryAfter: number, options: Record<string, unknown>, _octokit: unknown, retryCount: number) => {
        logger.warn('github.rateLimit', { retryAfter, retryCount, url: options['url'] });
        return retryCount < 3;
      },
      onSecondaryRateLimit: (retryAfter: number, options: Record<string, unknown>) => {
        logger.warn('github.secondaryRateLimit', { retryAfter, url: options['url'] });
        return true;
      },
    },
  });
  return new GitHubClient(octokit, logger);
}
