import { createDynamoClient, ProjectService, createGitHubClient, enqueue } from '@auto-graph/core';
import type { GitHubClient, Logger, RepoRef, SeriesConfig, WorkItem } from '@auto-graph/core';
import { withSQSHandler } from '../shared/index.js';
import type { HandlerContext } from '../shared/index.js';

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 6);
}

function isNameCollisionError(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    'status' in err &&
    (err as { status: unknown }).status === 422
  );
}

/**
 * Parse an "owner/repo" string into a RepoRef. If no owner is provided,
 * falls back to the given default org.
 */
function parseRepoRef(repoString: string, defaultOrg: string): RepoRef {
  if (repoString.includes('/')) {
    const [owner, repo] = repoString.split('/');
    return { owner: owner!, repo: repo! };
  }
  return { owner: defaultOrg, repo: repoString };
}

/**
 * Well-known files to fetch from each previous book's repository.
 * These provide the structured context that downstream agents need
 * to maintain series continuity.
 */
const WELL_KNOWN_REFERENCE_FILES = [
  'outline/character-bible.md',
  'outline/world-bible.md',
  'outline/master-outline.md',
  'notes/continuity-state.json',
];

/**
 * Fetches reference documents from all previous book repositories and
 * commits them to the new book's repo under reference/.
 *
 * Layout:
 *   reference/series-bible.md           — author-provided series bible
 *   reference/book-1/outline/...        — Book 1 outline docs
 *   reference/book-1/notes/...          — Book 1 chapter summaries + continuity state
 *   reference/book-2/outline/...        — Book 2 outline docs (if applicable)
 *   ...
 */
async function populateSeriesReferences(
  github: GitHubClient,
  targetRepo: RepoRef,
  series: SeriesConfig,
  defaultOrg: string,
  logger: Logger,
): Promise<void> {
  const files: Array<{ path: string; content: string }> = [];

  // Add the author-provided series bible
  files.push({
    path: 'reference/series-bible.md',
    content: series.seriesBible,
  });

  // Fetch reference docs from each previous book
  for (let i = 0; i < series.previousBooks.length; i++) {
    const book = series.previousBooks[i]!;
    const bookNumber = i + 1;
    const sourceRepo = parseRepoRef(book.repo, defaultOrg);
    const prefix = `reference/book-${bookNumber}`;

    logger.info('Fetching series references from previous book', {
      sourceRepo: book.repo,
      bookNumber,
    });

    // Fetch well-known files (character bible, world bible, outline, continuity state)
    for (const filePath of WELL_KNOWN_REFERENCE_FILES) {
      try {
        const file = await github.getFileContent(sourceRepo, filePath, 'main');
        const content = Buffer.from(file.content, 'base64').toString('utf-8');
        files.push({
          path: `${prefix}/${filePath}`,
          content,
        });
      } catch {
        logger.warn('Series reference file not found, skipping', {
          sourceRepo: book.repo,
          filePath,
        });
      }
    }

    // Fetch all chapter summaries from the notes/ directory
    try {
      const notesDir = await github.listDirectory(sourceRepo, 'notes', 'main');
      const summaryFiles = notesDir.filter((f) =>
        /^chapter-\d+-summary\.md$/.test(f.name),
      );

      for (const summaryFile of summaryFiles) {
        try {
          const file = await github.getFileContent(sourceRepo, summaryFile.path, 'main');
          const content = Buffer.from(file.content, 'base64').toString('utf-8');
          files.push({
            path: `${prefix}/${summaryFile.path}`,
            content,
          });
        } catch {
          logger.warn('Failed to fetch chapter summary, skipping', {
            sourceRepo: book.repo,
            summaryFile: summaryFile.path,
          });
        }
      }

      logger.info('Fetched chapter summaries from previous book', {
        sourceRepo: book.repo,
        bookNumber,
        summaryCount: summaryFiles.length,
      });
    } catch {
      logger.warn('Failed to list notes directory for chapter summaries, skipping', {
        sourceRepo: book.repo,
      });
    }
  }

  // Commit all reference files in a single commit
  if (files.length > 1) {
    // > 1 because series-bible.md is always present
    await github.commitFiles(
      targetRepo,
      files,
      `add series reference materials from ${series.previousBooks.length} previous book(s)`,
    );
    logger.info('Series reference materials committed', {
      fileCount: files.length,
      previousBookCount: series.previousBooks.length,
    });
  } else {
    // Only the series bible, no files found from previous books
    await github.commitFiles(
      targetRepo,
      files,
      'add series bible',
    );
    logger.warn('No reference files found in previous book repos, committed series bible only');
  }
}

export async function handle(workItem: WorkItem, context: HandlerContext): Promise<void> {
  const { logger, config } = context;

  if (workItem.type !== 'BOOTSTRAP_REPO') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { projectId, issueNumber } = workItem;

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const project = await projectService.get(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const org = config.GITHUB_ORG;
  const description = `Auto-generated repository for: ${project.config.title}`;

  let createdRepo;
  try {
    createdRepo = await github.createRepo(org, project.repoName, description);
  } catch (err) {
    if (!isNameCollisionError(err)) {
      throw err;
    }
    const repoNameWithSuffix = `${project.repoName}-${randomSuffix()}`;
    logger.warn('Repo name collision, retrying with suffix', {
      projectId,
      originalName: project.repoName,
      newName: repoNameWithSuffix,
    });
    createdRepo = await github.createRepo(org, repoNameWithSuffix, description);
  }

  const repoUrl = createdRepo.html_url;
  const repoName = createdRepo.name;

  await github.createScaffold({ owner: org, repo: repoName }, project.config);

  logger.info('Repo scaffolded', { projectId, repoUrl });

  // If this is a series book, fetch and commit reference materials from previous books
  if (project.config.series) {
    await populateSeriesReferences(
      github,
      { owner: org, repo: repoName },
      project.config.series,
      org,
      logger,
    );
  }

  // Comment on the kickoff issue with a link to the new repo
  await github.addPRComment(
    { owner: org, repo: config.ORCHESTRATION_REPO },
    issueNumber,
    `Repository created: [${org}/${repoName}](${repoUrl})`,
  );

  await projectService.updateRepo(projectId, repoUrl, 'OUTLINING');

  await enqueue(config.SQS_QUEUE_URL, {
    type: 'GENERATE_OUTLINE',
    projectId,
  });

  logger.info('Bootstrap repo complete', { projectId, repoUrl });
}

export const handler = withSQSHandler(handle);
