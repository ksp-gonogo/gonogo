import type { BodyStatesReply } from "@ksp-gonogo/sitrep-sdk";
import { PropagationCertification, value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { pairBodyAsks } from "./pairBodyAsks";

const where = { bodyIndex: 2, centreBodyIndex: 1, uts: [0, 10] };

/* The generated reply type lists the contract's static `Refused` among its members, so a literal carries it. */
const refused = (why: string): BodyStatesReply => ({
  solved: false,
  states: [],
  stillWorking: false,
  refusal: why,
  Refused: refused,
});

const solved = (x: number): BodyStatesReply => ({
  solved: true,
  stillWorking: false,
  Refused: refused,
  states: [0, 10].map((ut) => ({
    ut: value("ut", ut),
    x: value("m", x),
    y: value("m", 0),
    z: value("m", 0),
    vx: value("m/s", 0),
    vy: value("m/s", 0),
    vz: value("m/s", 0),
  })),
});

function xs(answer: {
  kind: string;
  states?: readonly { pos: readonly number[] }[];
}) {
  return answer.states?.map((s) => s.pos[0]);
}

describe("pairing the analytic and accurate ask for one body", () => {
  it("sends one request for both and gives each ask its own answer", async () => {
    const sent: boolean[] = [];
    const pair = pairBodyAsks(async (_where, _certification, both) => {
      sent.push(both);
      return { ...solved(1), accurate: solved(2) };
    });
    const [analytic, accurate] = await Promise.all([
      pair.ask(where, "analytic"),
      pair.ask(where, "accurate"),
    ]);
    expect(sent).toEqual([true]);
    expect(xs(analytic)).toEqual([1, 1]);
    expect(xs(accurate)).toEqual([2, 2]);
  });

  it("asks for the accurate answer apart when the game answers a paired request without it", async () => {
    const sent: [PropagationCertification, boolean][] = [];
    const pair = pairBodyAsks(async (_where, certification, both) => {
      sent.push([certification, both]);
      return solved(
        certification === PropagationCertification.Unbounded ? 1 : 2,
      );
    });
    const [analytic, accurate] = await Promise.all([
      pair.ask(where, "analytic"),
      pair.ask(where, "accurate"),
    ]);
    expect(sent).toEqual([
      [PropagationCertification.Unbounded, true],
      [PropagationCertification.CertifiedOnly, false],
    ]);
    expect(xs(analytic)).toEqual([1, 1]);
    expect(xs(accurate)).toEqual([2, 2]);
  });

  it("sends a lone ask as it was asked", async () => {
    const sent: [PropagationCertification, boolean][] = [];
    const pair = pairBodyAsks(async (_where, certification, both) => {
      sent.push([certification, both]);
      return solved(1);
    });
    await pair.ask(where, "analytic");
    expect(sent).toEqual([[PropagationCertification.Unbounded, false]]);
  });
});
