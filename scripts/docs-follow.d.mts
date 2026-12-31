/** One GitHub Actions run, as far as following it needs. */
export interface DocsRun {
  id: number;
  event?: string;
  status: string;
  conclusion: string | null;
}

/** Asks the GitHub API for `url`; throws when it refuses. */
export type GithubRequest = (
  method: string,
  url: string,
  body?: unknown,
) => Promise<unknown>;

export interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export interface FollowOptions {
  minutes?: number;
  clock?: Clock;
  log?: (line: string) => void;
}

type Follow = (
  request: GithubRequest,
  options?: FollowOptions,
) => Promise<{ id: number; url: string }>;

export function verdictOf(
  run: DocsRun,
): "waiting" | "passed" | "replaced" | "failed";
export const followDocs: Follow;
export function plantedGithub(
  runs: DocsRun[],
  options?: { refuse?: boolean; anonymous?: boolean },
): GithubRequest;
export function plantedClock(): Clock;
export function blindTo(follow?: Follow): Promise<string[]>;
export const realClock: Clock;
export function githubRequest(token: string | undefined): GithubRequest;
