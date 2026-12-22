// Analytic accepted: a search over many candidate burns is a two-body question about instants nobody has reached. Each transfer it finds is then aimed again on the path really flown.
/**
 * The Maneuver Planner's transfer to another body, from the game's body catalogue and the craft's own orbit.
 *
 * Every place a body or the craft is read at an instant nobody has reached is asked of the elected propagation provider: the bodies as one batched table per body, the craft as the path the provider answers from its state, and each candidate encounter as the path from the burn's state. A search never steps an orbit itself, and what the provider has not answered or refuses is not known.
 */
import {
  BODY_TRANSFER_SOLVE_BUDGET,
  type BodyTransferPlan,
  type CraftSpan,
  type ManeuverPlan,
  planMoonTransferOn,
  planParentReturnOn,
  planPlanetTransferOn,
  type StateLike,
  type StateReader,
} from "@ksp-gonogo/core";
import {
  type AnsweredState,
  aimedAcross,
  aimedHome,
  aimedOnPath,
  askBodyTable,
  CraftPath,
  DEFAULT_LEAD_SECONDS,
  encounterThrough,
  flownThrough,
  type ListedBody,
  type PathSource,
  ProviderRefused,
  stateAtEpoch,
  stateOnPath,
  Unanswered,
  whenFacing,
} from "@ksp-gonogo/prediction";
import type { CelestialBody, OrbitElements } from "@ksp-gonogo/sitrep-client";
import {
  orbitGravParameterOf,
  PerfBudget,
  value,
} from "@ksp-gonogo/sitrep-sdk";

const degToRad = (deg: number): number => (deg * Math.PI) / 180;

export interface TransferContext {
  /** The craft the transfer is for, where it has said which it is. */
  vesselId?: string;
  /** The craft's orbit about its body, in radians. */
  craft: OrbitElements;
  /** The body the craft orbits. */
  craftBody: CelestialBody;
  /** The body to transfer to. */
  target: CelestialBody;
  bodies: readonly CelestialBody[];
  /** Periapsis altitude to aim for at the target, metres. */
  periapsisAltitude: number;
  /** The instant to plan from, UT seconds. */
  nowUt: number;
}

/**
 * Whether the target is a moon of the craft's body, the body the craft's body
 * orbits, or another body of the craft body's own parent, the three a single
 * burn can be planned to; null for any other. A star is never a parent to
 * return to.
 */
export function transferKind(
  craftBody: CelestialBody,
  target: CelestialBody,
): "moon" | "parent" | "planet" | null {
  if (target.name === craftBody.name) return null;
  if (
    target.name !== null &&
    target.name === craftBody.referenceBody &&
    target.referenceBody !== null
  ) {
    return "parent";
  }
  if (
    target.referenceBody !== null &&
    target.referenceBody === craftBody.name
  ) {
    return "moon";
  }
  if (
    craftBody.referenceBody !== null &&
    target.referenceBody === craftBody.referenceBody
  ) {
    return "planet";
  }
  return null;
}

/** The bodies a transfer can be planned to from `craftBody`: its moons first, then its parent, then its parent's other bodies. */
export function transferTargets(
  bodies: readonly CelestialBody[],
  craftBody: CelestialBody | undefined,
): CelestialBody[] {
  if (!craftBody) return [];
  const named = (b: CelestialBody) => b.name !== null;
  const moons = bodies.filter(
    (b) => named(b) && transferKind(craftBody, b) === "moon",
  );
  const parent = bodies.filter(
    (b) => named(b) && transferKind(craftBody, b) === "parent",
  );
  const siblings = bodies.filter(
    (b) => named(b) && transferKind(craftBody, b) === "planet",
  );
  return [...moons, ...parent, ...siblings];
}

/** A body's own orbit as propagation elements, or null while any of them has not arrived. */
export function bodyElements(
  body: CelestialBody,
  bodies: readonly CelestialBody[],
): OrbitElements | null {
  const mu = orbitGravParameterOf(
    body,
    bodies.find((b) => b.name === body.referenceBody),
  );
  if (
    mu == null ||
    body.semiMajorAxis == null ||
    body.eccentricity == null ||
    body.inclination == null ||
    body.lan == null ||
    body.argumentOfPeriapsis == null ||
    body.meanAnomalyAtEpoch == null ||
    body.epoch == null
  ) {
    return null;
  }
  return {
    sma: body.semiMajorAxis,
    ecc: body.eccentricity,
    inc: degToRad(body.inclination),
    lan: degToRad(body.lan),
    argPe: degToRad(body.argumentOfPeriapsis),
    meanAnomalyAtEpoch: body.meanAnomalyAtEpoch,
    epoch: body.epoch,
    mu,
  };
}

const periodOf = (e: OrbitElements): number =>
  2 * Math.PI * Math.sqrt(e.sma ** 3 / e.mu);

/** Asks of the provider per second across every transfer search: its body tables, craft paths and candidate encounters. */
const TRANSFER_ASK_BUDGET = new PerfBudget({
  name: "Transfer search provider asks/sec",
  threshold: 150,
  windowMs: 1000,
  unit: "asks",
});

/** How a transfer search ended: a plan, no transfer to be found, or why nothing can be said. */
export type TransferResult =
  | { kind: "plan"; plan: ManeuverPlan }
  | { kind: "none" }
  | { kind: "refused"; refusal: string; stillWorking: boolean };

/** The craft's state at its elements' own epoch, the state the provider is asked from. */
export function stateOfCraft(craft: OrbitElements): AnsweredState {
  const deg = 180 / Math.PI;
  const s = stateAtEpoch({
    sma: craft.sma,
    ecc: craft.ecc,
    inc: craft.inc * deg,
    lan: craft.lan * deg,
    argPe: craft.argPe * deg,
    meanAnomalyAtEpoch: craft.meanAnomalyAtEpoch,
    epoch: craft.epoch,
    mu: craft.mu,
  });
  return { ut: craft.epoch, position: s.pos, velocity: s.vel };
}

/** The body as the game lists it, for a source that holds no list of its own. */
function listedOf(
  body: CelestialBody,
  bodies: readonly CelestialBody[],
): ListedBody | null {
  const parentMu = orbitGravParameterOf(
    body,
    bodies.find((b) => b.name === body.referenceBody),
  );
  if (
    parentMu == null ||
    body.semiMajorAxis == null ||
    body.eccentricity == null ||
    body.inclination == null ||
    body.lan == null ||
    body.argumentOfPeriapsis == null ||
    body.meanAnomalyAtEpoch == null ||
    body.epoch == null
  )
    return null;
  return {
    parentMu,
    orbit: {
      sma: body.semiMajorAxis,
      ecc: body.eccentricity,
      inc: body.inclination,
      lan: body.lan,
      argPe: body.argumentOfPeriapsis,
      meanAnomalyAtEpoch: body.meanAnomalyAtEpoch,
      epoch: body.epoch,
    },
  };
}

/**
 * The single burn that sends the craft to the target body, as a plan the
 * planner can add as a node, with every body and path read from `source`.
 * `none` while any figure it needs has not arrived, for a craft on an escape
 * orbit, and for a target a single burn cannot reach; `refused` carries the
 * provider's own words when it would not answer, or says what its answer did
 * not cover.
 */
export async function planBodyTransferOn(
  ctx: TransferContext,
  source: PathSource,
): Promise<TransferResult> {
  const { craft, craftBody, target, bodies, nowUt } = ctx;
  const kind = transferKind(craftBody, target);
  if (kind === null || !(craft.ecc < 1) || !(craft.sma > 0))
    return { kind: "none" };
  const targetElements = bodyElements(target, bodies);
  const targetListed = listedOf(target, bodies);
  if (
    !targetElements ||
    !targetListed ||
    target.radius == null ||
    target.gravParameter == null ||
    craftBody.gravParameter == null ||
    target.name === null
  )
    return { kind: "none" };
  const craftPeriod = periodOf(craft);
  const onSolves = (solves: number) =>
    BODY_TRANSFER_SOLVE_BUDGET.record(solves);
  const onAsk = () => TRANSFER_ASK_BUDGET.record();
  const start = nowUt + DEFAULT_LEAD_SECONDS;
  const path = new CraftPath(
    source,
    { index: craftBody.index, mu: craft.mu },
    stateOfCraft(craft),
    onAsk,
  );
  const craftOver = (span: CraftSpan): Promise<StateReader> => path.over(span);
  const table = (
    body: CelestialBody,
    centre: CelestialBody,
    period: number,
    until: number,
    over?: { from: number; answer: "accurate" },
  ): Promise<StateReader> => {
    const listed = listedOf(body, bodies);
    if (!listed) throw new Unanswered("A body figure has not arrived");
    return askBodyTable(
      source,
      {
        bodyIndex: body.index,
        centreBodyIndex: centre.index,
        from: start,
        to: until,
        period,
        ...over,
      },
      listed,
      onAsk,
    );
  };

  const leaving = { index: craftBody.index, mu: craft.mu };
  /* The craft where the provider's path has it at `at`, or `undefined` where the game flies conics and the search's path is the one flown. */
  const flownTo = (at: number) => {
    const seed = stateOfCraft(craft);
    return stateOnPath(
      flownThrough(source, leaving, onAsk),
      craftBody.name ?? "",
      { pos: seed.position, vel: seed.velocity },
      seed.ut,
      at,
    );
  };
  /* The burn to a moon aimed again on the path the craft will fly, which is the search's own where the game flies conics. */
  const flownArrival = async (
    plan: BodyTransferPlan,
    moonPeriod: number,
  ): Promise<BodyTransferPlan | "missed"> => {
    const moon = target.name ?? "";
    const home = craftBody.name ?? "";
    const lit = await flownTo(plan.burnUt);
    if (!lit) return plan;
    const moonAt = await table(
      target,
      craftBody,
      moonPeriod,
      plan.arrivalUt + (plan.arrivalUt - plan.burnUt),
      { from: plan.burnUt, answer: "accurate" },
    );
    const figures = new Map([
      [
        moon,
        {
          mu: target.gravParameter ?? 0,
          radius: target.radius ?? 0,
          soi: target.soi ?? undefined,
        },
      ],
      [home, { mu: craft.mu, radius: craftBody.radius ?? 0, soi: undefined }],
    ]);
    const aimed = await aimedOnPath(
      {
        body: (name) => figures.get(name),
        stateAbout: (_, at) => {
          const s = moonAt(at);
          return { pos: s.position, vel: s.velocity };
        },
      },
      home,
      lit,
      plan,
      moon,
      ctx.periapsisAltitude,
      flownThrough(source, leaving, onAsk),
    );
    return aimed?.plan ?? "missed";
  };

  /*
   * The burn to another planet aimed again the same way. Weeks parked put the
   * craft somewhere else on its orbit than the search had it, so the burn is
   * lit where the craft is in the direction the search lit it from.
   */
  const flownAcross = async (
    plan: BodyTransferPlan,
    period: number,
    place: StateLike["position"],
  ): Promise<BodyTransferPlan | "missed"> => {
    const home = craftBody.name ?? "";
    const { gravParameter, radius, soi } = target;
    const early = Math.max(start, plan.burnUt - period);
    const waiting = await flownTo(early);
    if (!waiting) return plan;
    if (gravParameter == null || radius == null || soi == null) return "missed";
    const parked = await flownThrough(source, leaving, onAsk)(
      home,
      waiting,
      early,
      plan.burnUt + period,
    );
    const searched = (
      await craftOver({
        from: plan.burnUt,
        to: plan.burnUt + period,
        spacing: period / 2,
      })
    )(plan.burnUt);
    const facing = whenFacing(searched.position, parked, plan.burnUt);
    const burnUt = facing < early ? facing + period : facing;
    const across = { index: target.index, mu: gravParameter };
    const aimed = await aimedAcross(
      home,
      searched,
      parked(burnUt),
      burnUt,
      plan,
      {
        name: target.name ?? "",
        mu: gravParameter,
        radius,
        soi,
        place,
        periapsisAltitude: ctx.periapsisAltitude,
      },
      flownThrough(source, leaving, onAsk, across),
      flownThrough(source, across, onAsk),
    );
    return aimed ?? "missed";
  };

  try {
    let plan: BodyTransferPlan | null = null;
    if (kind === "moon") {
      if (target.soi == null) return { kind: "none" };
      const moonPeriod = periodOf(targetElements);
      const moonAt = await table(
        target,
        craftBody,
        moonPeriod,
        start + 2.5 * moonPeriod + 3 * craftPeriod,
      );
      plan = await planMoonTransferOn(
        {
          mu: craft.mu,
          craftPeriod,
          nowUt,
          moon: {
            state: moonAt,
            mu: target.gravParameter,
            radius: target.radius,
            period: moonPeriod,
            soi: target.soi,
          },
          periapsisAltitude: ctx.periapsisAltitude,
          onSolves,
        },
        craftOver,
        encounterThrough(
          source,
          { index: craftBody.index, mu: craft.mu },
          onAsk,
        ),
      );
      if (!plan) return { kind: "none" };
      const flown = await flownArrival(plan, moonPeriod);
      if (flown === "missed") return { kind: "none" };
      plan = flown;
    }
    if (kind === "parent") {
      const originElements = bodyElements(craftBody, bodies);
      if (!originElements || craftBody.soi == null) return { kind: "none" };
      const originPeriod = periodOf(originElements);
      const originAt = await table(
        craftBody,
        target,
        originPeriod,
        start + 2 * originPeriod + 3 * craftPeriod,
      );
      plan = await planParentReturnOn(
        {
          muParent: target.gravParameter,
          parentRadius: target.radius,
          origin: {
            state: originAt,
            mu: craftBody.gravParameter,
            soi: craftBody.soi,
            period: originPeriod,
          },
          craftPeriod,
          nowUt,
          periapsisAltitude: ctx.periapsisAltitude,
          onSolves,
        },
        craftOver,
      );
      const lit = plan && (await flownTo(plan.burnUt));
      if (plan && lit) {
        const parent = { index: target.index, mu: target.gravParameter };
        plan =
          (await aimedHome(
            craftBody.name ?? "",
            lit,
            plan,
            { name: target.name, radius: target.radius },
            ctx.periapsisAltitude,
            flownThrough(source, leaving, onAsk, parent),
            flownThrough(source, parent, onAsk),
          )) ?? null;
      }
    }
    if (kind === "planet") {
      const originElements = bodyElements(craftBody, bodies);
      const parent = bodies.find((b) => b.name === craftBody.referenceBody);
      const muParent = parent?.gravParameter;
      if (
        !originElements ||
        !parent ||
        muParent == null ||
        craftBody.soi == null
      )
        return { kind: "none" };
      const originPeriod = periodOf(originElements);
      const destPeriod = periodOf(targetElements);
      const synodic = 1 / Math.abs(1 / originPeriod - 1 / destPeriod);
      const horizon = 1.05 * synodic;
      const flight =
        Math.PI *
        Math.sqrt(
          ((originElements.sma + targetElements.sma) / 2) ** 3 / muParent,
        );
      const until = start + horizon + 1.5 * flight + originPeriod / 4;
      const [originAt, destAt] = await Promise.all([
        table(craftBody, parent, originPeriod, until),
        table(target, parent, destPeriod, until),
      ]);
      plan = await planPlanetTransferOn(
        {
          muParent,
          origin: {
            state: originAt,
            mu: craftBody.gravParameter,
            soi: craftBody.soi,
            sma: originElements.sma,
            period: originPeriod,
          },
          dest: {
            state: destAt,
            mu: target.gravParameter,
            radius: target.radius,
            sma: targetElements.sma,
            period: destPeriod,
          },
          craftPeriod,
          nowUt,
          periapsisAltitude: ctx.periapsisAltitude,
          onSolves,
        },
        craftOver,
      );
      if (plan) {
        const flown = await flownAcross(
          plan,
          craftPeriod,
          destAt(plan.arrivalUt).position,
        );
        if (flown === "missed") return { kind: "none" };
        plan = flown;
      }
    }
    if (!plan) return { kind: "none" };
    return {
      kind: "plan",
      plan: {
        ut: value("ut", plan.burnUt),
        prograde: plan.prograde,
        normal: plan.normal,
        radial: plan.radial,
        requiredDeltaV: plan.deltaV,
        projected: null,
        transfer: {
          target: target.name,
          transferTime: plan.transferTime,
          arrivalUt: plan.arrivalUt,
          periapsisAltitude: plan.periapsisAltitude,
        },
      },
    };
  } catch (error) {
    if (error instanceof ProviderRefused)
      return {
        kind: "refused",
        refusal: error.refusal,
        stillWorking: error.stillWorking,
      };
    if (error instanceof Unanswered)
      return { kind: "refused", refusal: error.message, stillWorking: false };
    throw error;
  }
}
