import { PropagationCertification } from "@ksp-gonogo/sitrep-sdk";
import { render, waitFor } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { PorkchopAxes } from "./transferData";
import {
  type BodyRef,
  type BodyStateAnswer,
  useBodyStatePropagators,
} from "./useBodyStatePropagators";

const sun: BodyRef = { index: 0, name: "Sun", referenceBody: null };
const earth: BodyRef = { index: 1, name: "Earth", referenceBody: "Sun" };
const mars: BodyRef = { index: 2, name: "Mars", referenceBody: "Sun" };
const moon: BodyRef = { index: 3, name: "Moon", referenceBody: "Earth" };
const bodies = [sun, earth, mars, moon];

interface Asked {
  bodyIndex: number;
  uts: number[];
}

/** What the hook must have sent, narrowed rather than asserted, so a malformed request fails. */
function asked(args: unknown): Asked {
  if (
    typeof args === "object" &&
    args !== null &&
    "bodyIndex" in args &&
    typeof args.bodyIndex === "number" &&
    "uts" in args &&
    Array.isArray(args.uts)
  ) {
    return { bodyIndex: args.bodyIndex, uts: args.uts };
  }
  throw new Error(
    `expected a body and a list of instants, got ${JSON.stringify(args)}`,
  );
}

const axes: PorkchopAxes = {
  departureUts: [0, 100, 200],
  arrivalUts: [1000, 1100, 1200],
  muParent: 1.327e20,
};

/** A reply in wire form: bare numbers, which is what a command response carries. */
function reply(uts: number[], scale: number) {
  return {
    solved: true,
    providerId: "test",
    states: uts.map((ut) => ({
      ut,
      x: ut * scale,
      y: 0,
      z: 0,
      vx: 0,
      vy: scale,
      vz: 0,
    })),
  };
}

function renderProbe(
  fixture: ReturnType<typeof setupStreamFixture>,
  input: PorkchopAxes | null,
) {
  const seen: { current: BodyStateAnswer } = { current: { status: "idle" } };
  function Probe() {
    seen.current = useBodyStatePropagators(earth, mars, bodies, input);
    return null;
  }
  render(
    <fixture.Provider>
      <Probe />
    </fixture.Provider>,
  );
  return seen;
}

describe("useBodyStatePropagators: the porkchop asks the game where the bodies are", () => {
  it("batches one dispatch per body, whole axis, about the parent they share", async () => {
    const fixture = setupStreamFixture();
    fixture.transport.setCommandHandler((_command, args) =>
      reply(asked(args).uts, 1),
    );

    renderProbe(fixture, axes);

    await waitFor(() => {
      expect(fixture.transport.sentCommands).toHaveLength(2);
    });
    const sent = fixture.transport.sentCommands.map((c) => c.args);
    // One batched command per body, with the certification bound on the request rather than left to a default.
    expect(sent).toEqual([
      {
        bodyIndex: 1,
        centreBodyIndex: 0,
        uts: [0, 100, 200],
        certification: PropagationCertification.Unbounded,
        alsoAccurate: false,
      },
      {
        bodyIndex: 2,
        centreBodyIndex: 0,
        uts: [1000, 1100, 1200],
        certification: PropagationCertification.Unbounded,
        alsoAccurate: false,
      },
    ]);
  });

  it("answers with the states the provider gave, keyed by the instants asked", async () => {
    const fixture = setupStreamFixture();
    fixture.transport.setCommandHandler((_command, args) => {
      const { uts, bodyIndex } = asked(args);
      return reply(uts, bodyIndex);
    });

    const seen = renderProbe(fixture, axes);

    await waitFor(() => {
      expect(seen.current.status).toBe("ready");
    });
    const answer = seen.current;
    if (answer.status !== "ready") throw new Error("expected a ready answer");
    expect(answer.propagateOrigin(100).position).toEqual([100, 0, 0]);
    expect(answer.propagateDest(1100).position).toEqual([2200, 0, 0]);
  });

  it("refuses with the provider's own words, and holds no grid", async () => {
    const fixture = setupStreamFixture();
    fixture.transport.setCommandHandler(() => ({
      solved: false,
      states: [],
      refusal: "No propagation provider is installed.",
      stillWorking: false,
    }));

    const seen = renderProbe(fixture, axes);

    await waitFor(() => {
      expect(seen.current).toEqual({
        status: "refused",
        why: "No propagation provider is installed.",
      });
    });
  });

  it("declines entirely when a reply does not cover the instants asked", async () => {
    const fixture = setupStreamFixture();
    fixture.transport.setCommandHandler((_command, args) => {
      const { uts, bodyIndex } = asked(args);
      // One state short: the caller must get nothing, whole.
      return reply(bodyIndex === 2 ? uts.slice(1) : uts, bodyIndex);
    });

    const seen = renderProbe(fixture, axes);

    await waitFor(() => {
      expect(fixture.transport.sentCommands).toHaveLength(2);
    });
    await waitFor(() => {
      expect(seen.current.status).toBe("refused");
    });
  });

  it("asks nothing at all when the two bodies do not share a parent", async () => {
    const fixture = setupStreamFixture();
    fixture.transport.setCommandHandler(() => reply(axes.departureUts, 1));

    const seen: { current: BodyStateAnswer } = { current: { status: "idle" } };
    function Probe() {
      // No single frame expresses both, and a centre picked anyway would be silently wrong.
      seen.current = useBodyStatePropagators(earth, moon, bodies, axes);
      return null;
    }
    render(
      <fixture.Provider>
        <Probe />
      </fixture.Provider>,
    );

    expect(seen.current).toEqual({ status: "idle" });
    expect(fixture.transport.sentCommands).toHaveLength(0);
  });
});
