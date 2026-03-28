import type { ProjectConfig } from '../config/index.js';

export type { ProjectConfig };

export interface RepoRef {
  owner: string;
  repo: string;
}

export interface IssueUpdate {
  title?: string;
  body?: string;
  labels?: string[];
  state?: 'open' | 'closed';
}

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export interface CreateRepoResult {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  clone_url: string;
  ssh_url: string;
}

export interface IssueResult {
  number: number;
  title: string;
  body: string | null;
  state: string;
  labels: Array<{ name?: string | undefined }>;
  html_url: string;
  created_at: string;
  updated_at: string;
}

export interface PRResult {
  number: number;
  title: string;
  body: string | null;
  state: string;
  html_url: string;
  head: { ref: string; sha: string };
  base: { ref: string; sha: string };
  merged: boolean;
  merged_at: string | null;
}

export interface PRFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string | undefined;
}

export interface FileContent {
  path: string;
  content: string;
  sha: string;
  encoding: string;
}

export interface MergeResult {
  sha: string;
  merged: boolean;
  message: string;
}

export interface DirectoryEntry {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
}

export type PRReviewState =
  | 'APPROVED'
  | 'CHANGES_REQUESTED'
  | 'COMMENTED'
  | 'DISMISSED'
  | 'PENDING';

export interface PRReview {
  id: number;
  state: PRReviewState;
  body: string;
  submitted_at: string | null;
  user: { login: string } | null;
}

export interface PRComment {
  id: number;
  body: string;
  created_at: string;
  user: { login: string } | null;
}
