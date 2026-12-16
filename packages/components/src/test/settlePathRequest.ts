import { act } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach } from "vitest";

/** How long after asking for the craft's path Landing Status may ask again. */
const NEXT_REQUEST_MS = 1000;

/**
 * A test that ends sooner than this is unmounted well before the next request,
 * even where the act-warning gate holds its tree for a few frames, so it has
 * nothing to wait for.
 */
const SAFE_BODY_MS = 400;

/**
 * Call at the top of a test file that renders Landing Status on a falling
 * craft. The widget asks for the craft's path, and a timer lets it ask again
 * one second later, which is an update on real time. A test still mounted as
 * that second runs out waits it out here, inside `act`.
 */
export function settlePathRequest(): void {
  let began = 0;
  beforeEach(() => {
    began = performance.now();
  });
  afterEach(async () => {
    if (performance.now() - began < SAFE_BODY_MS) return;
    await act(
      () => new Promise((resolve) => setTimeout(resolve, NEXT_REQUEST_MS)),
    );
  });
}
