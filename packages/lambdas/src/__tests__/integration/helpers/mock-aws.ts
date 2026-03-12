import type {
  AgentRunItem,
  AgentRunStatus,
  ProjectConfig,
  ProjectItem,
  ProjectStatus,
  TaskGraphItem,
  TaskNode,
  TaskNodeStatus,
  TaskOutputItem,
} from '@auto-graph/core';
import { store } from './store.js';

export class MockProjectService {
  constructor(_client: unknown, _prefix: string) {}

  async create(item: ProjectItem): Promise<void> {
    store.projects.set(item.projectId, { ...item });
  }

  async get(projectId: string): Promise<ProjectItem | undefined> {
    return store.projects.get(projectId);
  }

  async updateStatus(projectId: string, status: ProjectStatus): Promise<void> {
    const p = store.projects.get(projectId);
    if (p) {
      p.status = status;
      p.updatedAt = new Date().toISOString();
    }
  }

  async updateWordCount(projectId: string, totalWordCount: number): Promise<void> {
    const p = store.projects.get(projectId);
    if (p) {
      p.totalWordCount = totalWordCount;
      p.updatedAt = new Date().toISOString();
    }
  }

  async updateRepo(projectId: string, repoUrl: string, status: ProjectStatus): Promise<void> {
    const p = store.projects.get(projectId);
    if (p) {
      p.repoUrl = repoUrl;
      p.status = status;
      p.updatedAt = new Date().toISOString();
    }
  }

  async updateConfig(projectId: string, config: ProjectConfig): Promise<void> {
    const p = store.projects.get(projectId);
    if (p) {
      p.config = config;
      p.updatedAt = new Date().toISOString();
    }
  }

  async listActive(): Promise<ProjectItem[]> {
    return Array.from(store.projects.values()).filter(
      (p) => p.status === 'WRITING' || p.status === 'REVIEWING',
    );
  }

  async setComplete(projectId: string, totalWordCount: number, chapterCount: number): Promise<void> {
    const p = store.projects.get(projectId);
    if (p) {
      p.status = 'COMPLETE';
      p.totalWordCount = totalWordCount;
      p.chapterCount = chapterCount;
      p.completedAt = new Date().toISOString();
      p.updatedAt = new Date().toISOString();
    }
  }
}

export class MockTaskGraphService {
  constructor(_client: unknown, _prefix: string) {}

  async create(item: TaskGraphItem): Promise<void> {
    if (!store.taskGraphsByProjectVersion.has(item.projectId)) {
      store.taskGraphsByProjectVersion.set(item.projectId, new Map());
    }
    const nodesCopy = item.nodes.map((n) => ({ ...n }));
    store.taskGraphsByProjectVersion.get(item.projectId)!.set(item.version, {
      ...item,
      nodes: nodesCopy,
    });
    const currentLatest = store.taskGraphLatestVersion.get(item.projectId) ?? 0;
    if (item.version > currentLatest) {
      store.taskGraphLatestVersion.set(item.projectId, item.version);
    }
  }

  async getLatest(projectId: string): Promise<TaskGraphItem | undefined> {
    const version = store.taskGraphLatestVersion.get(projectId);
    if (version === undefined) return undefined;
    return store.taskGraphsByProjectVersion.get(projectId)?.get(version);
  }

  async updateNodeStatus(
    projectId: string,
    version: number,
    nodeId: string,
    status: TaskNodeStatus,
    assignedRunId?: string,
    revisionRound?: number,
    wordCount?: number,
  ): Promise<void> {
    const graph = store.taskGraphsByProjectVersion.get(projectId)?.get(version);
    if (!graph) {
      throw new Error(`TaskGraph not found: projectId=${projectId} version=${version}`);
    }
    graph.nodes = graph.nodes.map((n) => {
      if (n.nodeId !== nodeId) return n;
      const updated: TaskNode = { ...n, status };
      if (assignedRunId !== undefined) updated.assignedRunId = assignedRunId;
      if (revisionRound !== undefined) updated.revisionRound = revisionRound;
      if (wordCount !== undefined) updated.wordCount = wordCount;
      return updated;
    });
  }

  async updateNodesWithIssueNumbers(
    projectId: string,
    version: number,
    issueNumbers: { nodeId: string; issueNumber: number }[],
  ): Promise<void> {
    const graph = store.taskGraphsByProjectVersion.get(projectId)?.get(version);
    if (!graph) {
      throw new Error(`TaskGraph not found: projectId=${projectId} version=${version}`);
    }
    const issueMap = new Map(issueNumbers.map(({ nodeId, issueNumber }) => [nodeId, issueNumber]));
    graph.nodes = graph.nodes.map((n) => {
      const issueNumber = issueMap.get(n.nodeId);
      return issueNumber !== undefined ? { ...n, issueNumber } : n;
    });
  }

  async getReadyNodes(projectId: string): Promise<TaskNode[]> {
    const graph = await this.getLatest(projectId);
    if (!graph) return [];
    const mergedIds = new Set(
      graph.nodes.filter((n) => n.status === 'MERGED').map((n) => n.nodeId),
    );
    return graph.nodes.filter(
      (n) => n.status === 'PENDING' && n.dependencies.every((dep) => mergedIds.has(dep)),
    );
  }
}

export class MockAgentRunService {
  constructor(_client: unknown, _prefix: string) {}

  async create(item: AgentRunItem): Promise<void> {
    store.agentRuns.set(item.runId, { ...item });
  }

  async get(runId: string): Promise<AgentRunItem | undefined> {
    return store.agentRuns.get(runId);
  }

  async updateStatus(
    runId: string,
    status: AgentRunStatus,
    extras?: { completedAt?: string; exitCode?: number; errorMessage?: string },
  ): Promise<void> {
    const run = store.agentRuns.get(runId);
    if (run) {
      run.status = status;
      if (extras?.completedAt !== undefined) run.completedAt = extras.completedAt;
      if (extras?.exitCode !== undefined) run.exitCode = extras.exitCode;
      if (extras?.errorMessage !== undefined) run.errorMessage = extras.errorMessage;
    }
  }

  async listStalled(): Promise<AgentRunItem[]> {
    const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    return Array.from(store.agentRuns.values()).filter(
      (run) => run.status === 'RUNNING' && run.startedAt < cutoff,
    );
  }

  async listByNodeId(projectId: string, nodeId: string): Promise<AgentRunItem[]> {
    return Array.from(store.agentRuns.values()).filter(
      (r) => r.projectId === projectId && r.nodeId === nodeId,
    );
  }

  async listByProject(projectId: string): Promise<AgentRunItem[]> {
    return Array.from(store.agentRuns.values()).filter((r) => r.projectId === projectId);
  }
}

export class MockRepoLockService {
  constructor(_client: unknown, _prefix: string) {}

  async acquire(repoName: string, lockHolder: string): Promise<boolean> {
    if (store.repoLocks.has(repoName)) return false;
    store.repoLocks.set(repoName, {
      repoName,
      lockHolder,
      acquiredAt: new Date().toISOString(),
    });
    return true;
  }

  async release(repoName: string): Promise<void> {
    store.repoLocks.delete(repoName);
  }

  async isLocked(repoName: string): Promise<boolean> {
    return store.repoLocks.has(repoName);
  }
}

export class MockTaskOutputService {
  constructor(_client: unknown, _prefix: string) {}

  async save(item: TaskOutputItem): Promise<void> {
    store.taskOutputs.push({ ...item });
  }
}

/**
 * In-memory mock for the rate-limit circuit breaker. Always reports
 * "not active" so integration tests run without backoff.
 */
export class MockRateLimitService {
  constructor(_client: unknown, _prefix: string) {}

  async getBackoff() {
    return undefined;
  }

  async isActive() {
    return false;
  }

  async tripBreaker(_now: string) {
    return { backoffUntil: '', consecutiveFailures: 0, isFirstTrip: false, exhausted: false };
  }

  async resetBackoff() {}

  async listRateLimitedRuns(_tableName: string) {
    return [];
  }
}
