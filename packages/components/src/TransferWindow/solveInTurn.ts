type Solve = () => void;

const waiting: Solve[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

function runNext() {
  timer = undefined;
  const solve = waiting.shift();
  try {
    solve?.();
  } finally {
    schedule();
  }
}

function schedule() {
  if (timer === undefined && waiting.length > 0) {
    timer = setTimeout(runNext, 0);
  }
}

/**
 * Runs `solve` in a task of its own, after everything asked for before it.
 * One queue serves every caller, so no two solves share a task however their
 * answers arrive. Returns a cancel for a solve that has not run.
 */
export function solveInTurn(solve: Solve): () => void {
  waiting.push(solve);
  schedule();
  return () => {
    const at = waiting.indexOf(solve);
    if (at !== -1) waiting.splice(at, 1);
    if (waiting.length === 0) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
}
