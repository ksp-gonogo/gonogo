/*
 * The prediction worker's entry in this app's build. The package's own worker
 * module answers the page's messages as soon as it loads inside a worker, and
 * Planning's runs are handed on as the frames this app shows them from.
 */
import { runFrames } from "@ksp-gonogo/core/planning-frames";
import { setRunFramer } from "@ksp-gonogo/prediction/worker";

setRunFramer((ask, run) =>
  runFrames(ask as Parameters<typeof runFrames>[0], run),
);
