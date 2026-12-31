import type { Clock, GithubRequest } from "./docs-follow.mjs";

/** One GitHub Actions run, as far as a release needs it. */
export interface PublishRun {
  id: number;
  event: string;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  html_url?: string;
}

export type AfterFailure = "again" | "leave";

export interface PublishedImage {
  digest: string;
  platforms: string[];
}

/** An image at a tag, or `undefined` when it has no such tag; throws when it cannot be read. */
export type ReadImage = (
  image: string,
  tag: string,
) => Promise<PublishedImage | undefined>;

interface Waiting {
  minutes?: number;
  clock?: Clock;
  log?: (line: string) => void;
}

export const IMAGES: string[];
export const PLATFORMS: string[];
export function coveredBy(
  runs: readonly PublishRun[],
  options: { tag: string; sha: string; afterFailure: AfterFailure },
): { run?: PublishRun; failed?: PublishRun };
export function dispatchOnce(
  request: GithubRequest,
  options: {
    workflow: string;
    tag: string;
    sha: string;
    afterFailure: AfterFailure;
    dryRun?: boolean;
  },
  waiting?: Waiting,
): Promise<number | undefined>;
export function followRun(
  request: GithubRequest,
  id: number | string,
  waiting?: Waiting,
): Promise<string>;
export function imageProblems(
  read: ReadImage,
  options: { version: string; newest: boolean },
): Promise<string[]>;
export function provedImages(
  read: ReadImage,
  options: { version: string; newest: boolean },
  waiting?: Waiting,
): Promise<void>;
export function anonymousGhcr(
  fetcher?: (url: string, init?: RequestInit) => Promise<Response>,
): ReadImage;
export function isNewest(
  refs: readonly { ref: string }[],
  version: string,
): boolean;
export function main(
  argv: string[],
  options?: { request?: GithubRequest; read?: ReadImage; clock?: Clock },
): Promise<void>;
