import type {
  AgentRunItem,
  ProjectItem,
  TaskGraphItem,
  TaskOutputItem,
} from '@auto-graph/core';

export interface RepoLockEntry {
  repoName: string;
  lockHolder: string;
  acquiredAt: string;
}

export interface InMemoryStore {
  projects: Map<string, ProjectItem>;
  taskGraphsByProjectVersion: Map<string, Map<number, TaskGraphItem>>;
  taskGraphLatestVersion: Map<string, number>;
  agentRuns: Map<string, AgentRunItem>;
  repoLocks: Map<string, RepoLockEntry>;
  taskOutputs: TaskOutputItem[];
}

function createStore(): InMemoryStore {
  return {
    projects: new Map(),
    taskGraphsByProjectVersion: new Map(),
    taskGraphLatestVersion: new Map(),
    agentRuns: new Map(),
    repoLocks: new Map(),
    taskOutputs: [],
  };
}

export const store: InMemoryStore = createStore();

export function resetStore(): void {
  store.projects.clear();
  store.taskGraphsByProjectVersion.clear();
  store.taskGraphLatestVersion.clear();
  store.agentRuns.clear();
  store.repoLocks.clear();
  store.taskOutputs.length = 0;
}
