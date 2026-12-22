import type * as ts from "typescript";

/**
 * The detectors behind the prediction-only rule: every value carried away from
 * its last observation must come from the prediction engine, so each detector
 * finds one construct that carries a value some other way.
 *
 * - R1: a forward model registered with `registerReckoner` or a client
 *   handle's `registerReckoner`, however it is imported or bound
 * - R3: a call of a forward primitive from {@link FORWARD_PRIMITIVES}, or of
 *   a method in {@link FORWARD_METHODS}, or a private solver of Kepler's
 *   equation found by its shape ({@link keplerSolverFindings})
 * - R4: time or rate arithmetic: a duration measured from a clock that then
 *   scales a figure, a per-second quantity times a duration, or an amount
 *   divided by a per-second quantity. The instant a `deriveReading` hands its
 *   `reckoned` callback counts as a clock
 * - R5: a verdict from a rate: a comparison of a per-second quantity or of a
 *   time-to figure that picks a tone or a status word. A threshold on an
 *   amount at one instant is a reading and is not a finding
 *
 * R2 is a runtime walk of the registries and lives with its caller. Each
 * detector reads one source file through a program's checker, so an alias, a
 * re-export or a destructured binding resolves to the declaration it names.
 */

export type DetectorId = "R1" | "R2" | "R3" | "R4" | "R5";

export interface Finding {
  readonly detector: DetectorId;
  /** Repo-relative, POSIX separators. */
  readonly file: string;
  /** The top-level declaration holding the construct, or `<module>`. */
  readonly symbol: string;
  readonly line: number;
  /** What was found, in a few words, for the failure message. */
  readonly what: string;
}

/**
 * What a ledger entry is. `reckoning` is a value carried outside the engine,
 * listed until it moves into the engine. `what-if` solves something nobody has
 * flown and is listed so a new one shows. `clock` moves a clock rather than a
 * game value and stays. `provider` shows a path or place the propagation
 * provider answered, moves nothing itself, and stays. `same-instant`
 * reads a value at the instant its data states it, moves nothing through time,
 * and stays.
 */
export type LedgerKind =
  | "reckoning"
  | "what-if"
  | "clock"
  | "provider"
  | "same-instant";

/** The kinds a ledger entry may take. A kind is added here and nowhere else; gonogo's ledger and an Uplink's both read it. */
export const LEDGER_KINDS: readonly LedgerKind[] = [
  "reckoning",
  "what-if",
  "clock",
  "provider",
  "same-instant",
];

/** A forward primitive: its exported name and the module that declares it, repo-relative without extension. */
export interface ForwardPrimitive {
  readonly name: string;
  readonly module: string;
}

const SDK = "mod/sitrep-sdk/src";
const SPINE = `${SDK}/spine`;
const PREDICTION = "packages/prediction/src";

/**
 * Every function that carries a value forward by its own maths, by the module
 * that declares it. A call of any of these outside the engine's own roots is an
 * R3 finding. {@link CLOSING_RULE} keeps the list complete: a new export of the
 * engine or the sdk whose name reads as forward must join this list or
 * {@link NOT_FORWARD_PRIMITIVES}.
 */
export const FORWARD_PRIMITIVES: readonly ForwardPrimitive[] = [
  { name: "predict", module: `${PREDICTION}/predict` },
  { name: "stateOn", module: `${PREDICTION}/conic` },
  { name: "solveLambert", module: `${PREDICTION}/lambert` },
  { name: "solveMidCoursePlaneChange", module: `${PREDICTION}/lambert` },
  { name: "solveMidCoursePlaneChange", module: `${PREDICTION}/lambert` },
  { name: "solveSuicideBurn", module: `${PREDICTION}/solveLanding` },
  { name: "solve", module: `${SPINE}/kepler` },
  { name: "solveAnomalies", module: `${SPINE}/kepler` },
  { name: "solveConic", module: `${SPINE}/kepler` },
  { name: "meanAnomalyAt", module: `${SPINE}/kepler` },
  { name: "solveEccentricAnomaly", module: `${SPINE}/kepler` },
  { name: "solveHyperbolicAnomaly", module: `${SPINE}/kepler` },
  { name: "trySolve", module: `${SPINE}/kepler-reckoning` },
  { name: "trySolveAnomalies", module: `${SPINE}/kepler-reckoning` },
  { name: "propagateVesselOrbit", module: `${SPINE}/kepler-reckoning` },
  { name: "keplerAdmissibility", module: `${SPINE}/kepler-reckoning` },
  { name: "atmosphericAltitudeAt", module: `${SPINE}/atmospheric-reckoning` },
  { name: "commsDelaySecondsAt", module: `${SPINE}/comms-delay-reckoning` },
  { name: "fitCommsDelay", module: `${SPINE}/comms-delay-reckoning` },
  {
    name: "estimateOneWayDelaySeconds",
    module: `${SPINE}/delay-estimate`,
  },
  { name: "catalogOrbitPoint", module: `${SPINE}/catalog-fallback` },
  { name: "departureAt", module: `${SPINE}/departure-reckoning` },
  { name: "solveOrbitViaProvider", module: `${SPINE}/orbital-solve` },
  { name: "useOrbitSolveAt", module: `${SPINE}/use-orbit-solve-at` },
  { name: "useOrbitStates", module: `${SPINE}/orbit-states` },
  { name: "useLastKnownPath", module: `${SPINE}/use-last-known-path` },
  { name: "usePhaseAngle", module: `${SPINE}/use-phase-angle` },
  { name: "useLivePhaseAngles", module: `${SPINE}/use-phase-angle` },
  { name: "useBodyStates", module: `${SPINE}/use-body-states` },
  { name: "systemInstantAt", module: `${SPINE}/reference-frame` },
  { name: "systemPosesAt", module: `${SPINE}/body-pose` },
  { name: "systemPosesFrom", module: `${SPINE}/body-pose` },
  { name: "patchStateAt", module: `${SPINE}/orbit-patches` },
  { name: "patchArc", module: `${SPINE}/orbit-patches` },
  { name: "groundTrackSamples", module: `${SPINE}/orbit-patches` },
  { name: "deriveTrueAnomalyDeg", module: `${SPINE}/body-derivations` },
  { name: "orbitTrajectory", module: `${SPINE}/orbit-trajectory` },
  { name: "bodyOrbitCurve", module: `${SPINE}/orbit-trajectory` },
  { name: "patchChain", module: `${SPINE}/patch-chain` },
  { name: "findImpactPoint", module: `${SPINE}/impact-point` },
  { name: "predictImpactPoint", module: `${SPINE}/impact-point` },
  { name: "impactPathAsk", module: `${SPINE}/impact-point` },
  { name: "impactPointOnPath", module: `${SPINE}/impact-point` },
  { name: "projectDescent", module: `${SDK}/descent` },
  { name: "terminalVelocityCurve", module: `${SDK}/descent` },
  { name: "relativeDensityCurve", module: `${SDK}/descent` },
];

/** A method that carries a value forward, by the interface that declares it. */
export const FORWARD_METHODS: readonly {
  readonly owner: string;
  readonly name: string;
}[] = [{ owner: "PathSource", name: "paths" }];

/** Exports whose names read as forward and are not, each with the reason. */
export const NOT_FORWARD_PRIMITIVES: Readonly<Record<string, string>> = {
  [`${PREDICTION}/pool#predictionPoolSize`]:
    "The size of the worker pool the engine runs on, a setting",
  [`${PREDICTION}/predictedOnce#predictedOnce`]:
    "Memoises one engine run; the run is the engine's own",
  [`${SPINE}/orbital-solve#solveOrbitAtEpoch`]:
    "Reads an orbit's figures at its elements' own epoch; nothing moves in time",
  [`${SPINE}/orbital-solve#solveOrbitOfState`]:
    "Reads the orbit a place and velocity describe at their own instant",
  [`${SPINE}/orbital-solve#solveSelfOrbit`]:
    "Reads an orbit's figures at its elements' own epoch, with the countdowns the sample states at that instant; nothing moves in time",
  [`${SPINE}/orbital-solve#solveOrbitStatedAt`]:
    "Reads elements at their own epoch, or the live run's elements at the instant asked",
};

/** Names an engine or sdk export may not take without joining one of the two lists above. */
export const CLOSING_RULE =
  /^(solve|predict|propagate|extrapolate|forecast)|^project[A-Z]/;

/** The registration calls R1 counts, by the module that declares them. */
const REGISTRATIONS: readonly ForwardPrimitive[] = [
  { name: "registerReckoner", module: `${SPINE}/reckoners` },
];

/** The handle type whose `registerReckoner` member R1 counts. */
const HANDLE_TYPES = new Set(["UplinkClientHandle"]);

/** Calls that read a clock. */
const CLOCK_CALLS = new Set([
  "useViewUt",
  "useUtNow",
  "useViewClock",
  "useViewClockOptional",
  "utNowEstimate",
]);

/** Properties that hold a clock's instant. */
const CLOCK_PROPERTIES = new Set(["reckonUt", "utNowEstimate"]);

/** Methods on a value that keep its meaning (a duration stays a duration). */
const PRESERVING_METHODS = new Set([
  "max",
  "min",
  "abs",
  "clamp",
  "valueOf",
  "toWire",
]);

/** Free functions that keep their argument's meaning. */
const PRESERVING_FUNCTIONS = new Set(["Number", "max", "min", "abs"]);

const SCALING_METHODS = new Set(["times", "per", "dividedBy", "scaled"]);
const DIVIDING_METHODS = new Set(["per", "dividedBy"]);

/** A raw number named as a rate (`rate`, `netRate`, `drawPerSecond`), read off any link of its access chain. */
const RATE_NAME = /(^rate|Rate|PerSecond|perSecond|PerSec|perSec)s?$|^net$/;

/**
 * A raw number named as a motion, counted only where it is multiplied by a
 * duration: a velocity over a speed is a direction, not a time.
 */
const MOTION_NAME = /(^velocity|Velocity|^speed|Speed)s?$/;

/** Rates of a signal or a screen rather than of anything in the game. */
const MEDIA_RATE = /sample|frame|bit|refresh|baud/i;

/** A raw number named as a span of time. */
const DURATION_NAME = /^(dt|deltaT|elapsed\w*|\w+Elapsed)$/;

/** A raw number named as a time to an event: `timeToEmpty`, `secondsUntilFull`, `eta`. */
const TIME_TO_NAME =
  /^(timeTo|secondsTo|timeUntil|secondsUntil|eta)([A-Z]\w*)?$|(To|Until)(Empty|Full|Impact|Out|Dry)$/;

const COMPARING_METHODS = new Set([
  "lessThan",
  "lessThanOrEqual",
  "greaterThan",
  "greaterThanOrEqual",
  "compare",
]);

const SIGN_METHODS = new Set(["isNegative", "isPositive", "isZero"]);

/** Names a verdict is written to. */
const VERDICT_NAME =
  /(^tone|Tone|^status|Status|^severity|Severity|^level|Level|^verdict|Verdict)$/;

/**
 * Repo-relative module id of a declaration's file: `dist/x.d.ts` and `src/x.ts`
 * both read as `src/x`, and the sdk, installed under any `node_modules` or read
 * from a gonogo checkout elsewhere, reads as its place in the gonogo
 * repository, so one list serves every caller.
 */
export function moduleIdOf(fileName: string, repoRoot: string): string {
  const rel = fileName.startsWith(`${repoRoot}/`)
    ? fileName.slice(repoRoot.length + 1)
    : fileName;
  return rel
    .replace(
      /^(.*\/)?(node_modules\/@ksp-gonogo\/sitrep-sdk|mod\/sitrep-sdk)\//,
      "mod/sitrep-sdk/",
    )
    .replace(/\/dist\//, "/src/")
    .replace(/(\.d)?\.(m?ts|tsx|m?js)$/, "")
    .replace(/\/index$/, "");
}

/** The TypeScript the detectors read with: the caller's own, so `check` needs none of its own. */
export type TypeScript = typeof import("typescript");

/**
 * The detectors, bound to the TypeScript the program was built with. A
 * checker's symbols and syntax kinds belong to one copy of the compiler, so
 * the caller hands in the copy that made its program.
 */
export function reckoningDetectors(ts: TypeScript) {
  const COMPARISONS = new Set([
    ts.SyntaxKind.LessThanToken,
    ts.SyntaxKind.LessThanEqualsToken,
    ts.SyntaxKind.GreaterThanToken,
    ts.SyntaxKind.GreaterThanEqualsToken,
  ]);

  function resolved(
    checker: ts.TypeChecker,
    node: ts.Node,
  ): ts.Symbol | undefined {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
      symbol = checker.getAliasedSymbol(symbol);
    }
    return symbol;
  }

  /** The declaration a call's callee names, as `{ name, module }`, through aliases and destructured bindings. */
  function calleeOf(
    checker: ts.TypeChecker,
    call: ts.CallExpression,
    repoRoot: string,
  ): { name: string; module: string; owner?: string } | undefined {
    const expression = strip(call.expression);
    const callee = ts.isPropertyAccessExpression(expression)
      ? expression.name
      : expression;
    const symbol = resolved(checker, callee);
    const declaration = symbol?.declarations?.[0];
    if (!symbol || !declaration) return undefined;
    if (ts.isBindingElement(declaration)) {
      return bindingOf(checker, declaration, repoRoot);
    }
    const owner =
      declaration.parent &&
      (ts.isInterfaceDeclaration(declaration.parent) ||
        ts.isClassDeclaration(declaration.parent) ||
        ts.isTypeLiteralNode(declaration.parent))
        ? ownerName(declaration.parent)
        : undefined;
    return {
      name: symbol.name,
      module: moduleIdOf(declaration.getSourceFile().fileName, repoRoot),
      owner,
    };
  }

  function ownerName(node: ts.Node): string | undefined {
    if (ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node)) {
      return node.name?.text;
    }
    if (ts.isTypeLiteralNode(node) && ts.isTypeAliasDeclaration(node.parent)) {
      return node.parent.name.text;
    }
    return undefined;
  }

  /** `const { registerReckoner } = handle`: the member the binding reads, on the type it reads it from. */
  function bindingOf(
    checker: ts.TypeChecker,
    element: ts.BindingElement,
    repoRoot: string,
  ): { name: string; module: string; owner?: string } | undefined {
    const pattern = element.parent;
    const holder = pattern.parent;
    if (!ts.isVariableDeclaration(holder) || !holder.initializer)
      return undefined;
    const memberName = (element.propertyName ?? element.name).getText();
    const type = checker.getTypeAtLocation(holder.initializer);
    const member = type.getProperty(memberName);
    const declaration = member?.declarations?.[0];
    if (!member || !declaration) return undefined;
    return {
      name: memberName,
      module: moduleIdOf(declaration.getSourceFile().fileName, repoRoot),
      owner: declaration.parent ? ownerName(declaration.parent) : undefined,
    };
  }

  /** The top-level declaration that holds `node`, or `<module>`. */
  function symbolOf(node: ts.Node): string {
    let top: ts.Node = node;
    while (top.parent && !ts.isSourceFile(top.parent)) top = top.parent;
    if (
      (ts.isFunctionDeclaration(top) || ts.isClassDeclaration(top)) &&
      top.name
    ) {
      return top.name.text;
    }
    if (ts.isVariableStatement(top)) {
      const first = top.declarationList.declarations[0];
      if (first && ts.isIdentifier(first.name)) return first.name.text;
    }
    if (ts.isExportAssignment(top)) return "default";
    return "<module>";
  }

  function lineOf(node: ts.Node): number {
    const sf = node.getSourceFile();
    return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  }

  function isRegistration(
    callee: { name: string; module: string; owner?: string } | undefined,
  ): boolean {
    if (!callee) return false;
    if (
      REGISTRATIONS.some(
        (r) => r.name === callee.name && r.module === callee.module,
      )
    ) {
      return true;
    }
    return (
      callee.name === "registerReckoner" &&
      callee.owner !== undefined &&
      HANDLE_TYPES.has(callee.owner)
    );
  }

  const PRIMITIVE_KEYS = new Set(
    FORWARD_PRIMITIVES.map((p) => `${p.module}#${p.name}`),
  );

  /**
   * R1 and R3 for one file. `local` adds a caller's own forward helpers to
   * {@link FORWARD_PRIMITIVES}. A call from inside the module that declares the
   * primitive is that primitive's implementation, not a use of it.
   */
  function callFindings(
    checker: ts.TypeChecker,
    sf: ts.SourceFile,
    file: string,
    repoRoot: string,
    local: readonly ForwardPrimitive[] = [],
  ): Finding[] {
    const primitives = new Set([
      ...PRIMITIVE_KEYS,
      ...local.map((p) => `${p.module}#${p.name}`),
    ]);
    const self = moduleIdOf(file, "");
    const isOwnImplementation = (callee: { name: string; module: string }) =>
      callee.module === self &&
      PRIMITIVE_KEYS.has(`${callee.module}#${callee.name}`);
    const judgeCall = (node: ts.CallExpression): Finding | undefined => {
      const callee = calleeOf(checker, node, repoRoot);
      if (isRegistration(callee)) {
        return {
          detector: "R1",
          file,
          symbol: symbolOf(node),
          line: lineOf(node),
          what: `registers a forward model (${callee?.name})`,
        };
      }
      if (
        !callee ||
        isOwnImplementation(callee) ||
        !(
          primitives.has(`${callee.module}#${callee.name}`) ||
          FORWARD_METHODS.some(
            (m) => m.name === callee.name && m.owner === callee.owner,
          )
        )
      ) {
        return undefined;
      }
      return {
        detector: "R3",
        file,
        symbol: symbolOf(node),
        line: lineOf(node),
        what: `calls ${callee.owner ? `${callee.owner}.` : ""}${callee.name}`,
      };
    };
    const out: Finding[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const found = judgeCall(node);
        if (found) out.push(found);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
  }

  /** The name a declaration or a plain assignment writes, and the value it writes there. */
  function assignmentOf(node: ts.Node): [ts.Node, ts.Expression] | undefined {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      return [node.name, node.initializer];
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      return [node.left, node.right];
    }
    return undefined;
  }

  /**
   * The instant a `deriveReading`'s `reckoned` callback is handed, which reads
   * like a clock inside it: counting down to it is fine, scaling by the time
   * since it is not.
   */
  function reckonedInstant(
    call: ts.CallExpression,
  ): ts.ParameterDeclaration | undefined {
    const callee = call.expression;
    const name = ts.isIdentifier(callee)
      ? callee.text
      : ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : undefined;
    if (name !== "deriveReading") return undefined;
    const reckoned = call.arguments[2];
    if (
      !reckoned ||
      !(ts.isArrowFunction(reckoned) || ts.isFunctionExpression(reckoned))
    ) {
      return undefined;
    }
    return reckoned.parameters[1];
  }

  /** The unit a `Value` expression carries, when its type states one. */
  function unitOf(checker: ts.TypeChecker, expr: ts.Expression): string | null {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(expr));
    const unit = type.getProperty("unit");
    if (!unit || !type.getProperty("magnitude")) return null;
    const unitType = checker.getTypeOfSymbolAtLocation(unit, expr);
    return unitType.isStringLiteral() ? unitType.value : null;
  }

  function strip(expr: ts.Expression): ts.Expression {
    let e = expr;
    while (
      ts.isParenthesizedExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isSatisfiesExpression(e) ||
      (ts.isPrefixUnaryExpression(e) &&
        (e.operator === ts.SyntaxKind.MinusToken ||
          e.operator === ts.SyntaxKind.PlusToken))
    ) {
      e = ts.isPrefixUnaryExpression(e) ? e.operand : e.expression;
    }
    return e;
  }

  /** Every name along an access chain: `a.velocity.x` gives `a`, `velocity`, `x`. */
  function namesOf(expr: ts.Expression): string[] {
    const e = strip(expr);
    if (ts.isIdentifier(e)) return [e.text];
    if (ts.isPropertyAccessExpression(e)) {
      return [...namesOf(e.expression), e.name.text];
    }
    if (ts.isElementAccessExpression(e)) return namesOf(e.expression);
    return [];
  }

  function nameOf(expr: ts.Expression): string | undefined {
    return namesOf(expr).at(-1);
  }

  /** A constant factor: a number literal, a constant's name, or arithmetic over those. */
  function isConstantFactor(
    checker: ts.TypeChecker,
    expr: ts.Expression,
  ): boolean {
    const e = strip(expr);
    if (ts.isNumericLiteral(e)) return true;
    if (ts.isIdentifier(e) && /^[A-Z][A-Z0-9_]*$/.test(e.text)) return true;
    if (ts.isBinaryExpression(e)) {
      return (
        isConstantFactor(checker, e.left) && isConstantFactor(checker, e.right)
      );
    }
    return checker.getTypeAtLocation(e).isNumberLiteral();
  }

  /**
   * R4 and R5 for one file. Clock and duration taint is tracked by symbol
   * across the file to a fixpoint, so `const dt = ut.minus(then)` two statements
   * before `rate.times(dt)` is still a duration from a clock.
   */
  function arithmeticFindings(
    checker: ts.TypeChecker,
    sf: ts.SourceFile,
    file: string,
  ): Finding[] {
    const clockSymbols = new Set<ts.Symbol>();
    const durationSymbols = new Set<ts.Symbol>();

    const symbolAt = (node: ts.Node) => checker.getSymbolAtLocation(node);

    const calleeName = (call: ts.CallExpression): string | undefined =>
      ts.isPropertyAccessExpression(call.expression)
        ? call.expression.name.text
        : ts.isIdentifier(call.expression)
          ? call.expression.text
          : undefined;

    const isClock = (expr: ts.Expression): boolean => {
      const e = strip(expr);
      if (ts.isIdentifier(e)) {
        const s = symbolAt(e);
        return s !== undefined && clockSymbols.has(s);
      }
      if (ts.isPropertyAccessExpression(e)) {
        if (CLOCK_PROPERTIES.has(e.name.text)) return true;
        return isClock(e.expression) && !isMethodCallee(e);
      }
      if (ts.isCallExpression(e)) {
        const name = calleeName(e);
        if (name !== undefined && CLOCK_CALLS.has(name)) return true;
        if (
          name === "now" &&
          ts.isPropertyAccessExpression(e.expression) &&
          ts.isIdentifier(e.expression.expression) &&
          (e.expression.expression.text === "Date" ||
            e.expression.expression.text === "performance")
        ) {
          return true;
        }
        if (ts.isPropertyAccessExpression(e.expression)) {
          return isClock(e.expression.expression);
        }
        if (name === "Number" && e.arguments[0]) return isClock(e.arguments[0]);
        return false;
      }
      if (ts.isConditionalExpression(e)) {
        return isClock(e.whenTrue) || isClock(e.whenFalse);
      }
      if (
        ts.isBinaryExpression(e) &&
        (e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
          e.operatorToken.kind === ts.SyntaxKind.BarBarToken)
      ) {
        return isClock(e.left) || isClock(e.right);
      }
      return false;
    };

    const isMethodCallee = (access: ts.PropertyAccessExpression): boolean =>
      ts.isCallExpression(access.parent) && access.parent.expression === access;

    const isDifference = (expr: ts.Expression): boolean => {
      const e = strip(expr);
      if (
        ts.isBinaryExpression(e) &&
        e.operatorToken.kind === ts.SyntaxKind.MinusToken
      ) {
        return isClock(e.left) || isClock(e.right);
      }
      if (
        ts.isCallExpression(e) &&
        ts.isPropertyAccessExpression(e.expression) &&
        e.expression.name.text === "minus"
      ) {
        return (
          isClock(e.expression.expression) ||
          (e.arguments[0] !== undefined && isClock(e.arguments[0]))
        );
      }
      return false;
    };

    const isClockDuration = (expr: ts.Expression): boolean => {
      const e = strip(expr);
      if (isDifference(e)) return true;
      if (ts.isIdentifier(e)) {
        const s = symbolAt(e);
        return s !== undefined && durationSymbols.has(s);
      }
      if (ts.isCallExpression(e)) {
        if (
          ts.isPropertyAccessExpression(e.expression) &&
          PRESERVING_METHODS.has(e.expression.name.text)
        ) {
          return (
            isClockDuration(e.expression.expression) ||
            e.arguments.some(isClockDuration)
          );
        }
        const name = calleeName(e);
        if (name !== undefined && PRESERVING_FUNCTIONS.has(name)) {
          return e.arguments.some(isClockDuration);
        }
        return false;
      }
      if (ts.isConditionalExpression(e)) {
        return isClockDuration(e.whenTrue) || isClockDuration(e.whenFalse);
      }
      if (
        ts.isBinaryExpression(e) &&
        (e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
          e.operatorToken.kind === ts.SyntaxKind.BarBarToken)
      ) {
        return isClockDuration(e.left) || isClockDuration(e.right);
      }
      return false;
    };

    /** A clock's instant, a duration measured from one, or arithmetic over either. */
    const carriesTime = (expr: ts.Expression): boolean => {
      const e = strip(expr);
      if (isClock(e) || isClockDuration(e)) return true;
      if (ts.isBinaryExpression(e)) {
        const op = e.operatorToken.kind;
        if (
          op === ts.SyntaxKind.PlusToken ||
          op === ts.SyntaxKind.MinusToken ||
          op === ts.SyntaxKind.AsteriskToken ||
          op === ts.SyntaxKind.SlashToken
        ) {
          return carriesTime(e.left) || carriesTime(e.right);
        }
      }
      return false;
    };

    const isRate = (expr: ts.Expression, motion = false): boolean => {
      const e = strip(expr);
      const unit = unitOf(checker, e);
      if (unit !== null) return unit.endsWith("/s");
      if (
        ts.isCallExpression(e) &&
        ts.isPropertyAccessExpression(e.expression) &&
        PRESERVING_METHODS.has(e.expression.name.text)
      ) {
        return isRate(e.expression.expression, motion);
      }
      if (
        ts.isCallExpression(e) &&
        calleeName(e) !== undefined &&
        PRESERVING_FUNCTIONS.has(calleeName(e) ?? "")
      ) {
        return e.arguments.some((arg) => isRate(arg, motion));
      }
      const names = namesOf(e);
      return (
        names.some(
          (name) => RATE_NAME.test(name) || (motion && MOTION_NAME.test(name)),
        ) && !names.some((name) => MEDIA_RATE.test(name))
      );
    };

    const isDuration = (expr: ts.Expression): boolean => {
      if (isClockDuration(expr)) return true;
      const e = strip(expr);
      const unit = unitOf(checker, e);
      if (unit !== null) return unit === "s";
      const name = nameOf(e);
      return name !== undefined && DURATION_NAME.test(name);
    };

    const containsDuration = (expr: ts.Expression): boolean => {
      let found = false;
      const visit = (node: ts.Node): void => {
        if (found || ts.isFunctionLike(node)) return;
        if (ts.isExpression(node) && (isDuration(node) || carriesTime(node))) {
          found = true;
          return;
        }
        ts.forEachChild(node, visit);
      };
      visit(expr);
      return found;
    };

    const seedInstants = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const instant = reckonedInstant(node);
        const s = instant && symbolAt(instant.name);
        if (s) clockSymbols.add(s);
      }
      ts.forEachChild(node, seedInstants);
    };
    seedInstants(sf);

    // Taint to a fixpoint over every binding in the file.
    for (let changed = true; changed; ) {
      changed = false;
      const visit = (node: ts.Node): void => {
        const [target, value] = assignmentOf(node) ?? [];
        if (target && value && ts.isIdentifier(target)) {
          const s = symbolAt(target);
          if (s) {
            if (!clockSymbols.has(s) && isClock(value)) {
              clockSymbols.add(s);
              changed = true;
            }
            if (!durationSymbols.has(s) && isClockDuration(value)) {
              durationSymbols.add(s);
              changed = true;
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    const out: Finding[] = [];
    const hit = (node: ts.Node, what: string) =>
      out.push({
        detector: "R4",
        file,
        symbol: symbolOf(node),
        line: lineOf(node),
        what,
      });

    const judge = (
      node: ts.Node,
      left: ts.Expression,
      right: ts.Expression,
      dividing: boolean,
    ): void => {
      if (
        dividing &&
        isRate(right) &&
        !isRate(left, true) &&
        !isConstantFactor(checker, left)
      ) {
        hit(node, "divides an amount by a rate");
        return;
      }
      if (
        (isRate(left, true) && isDuration(right)) ||
        (!dividing && isDuration(left) && isRate(right, true))
      ) {
        hit(node, "scales a rate by a duration");
        return;
      }
      if (
        (carriesTime(left) && !isConstantFactor(checker, right)) ||
        (carriesTime(right) && !isConstantFactor(checker, left))
      ) {
        hit(node, "scales by a time read from a clock");
      }
    };

    const isTimeTo = (expr: ts.Expression): boolean =>
      namesOf(expr).some((name) => TIME_TO_NAME.test(name));

    /** A comparison, or a sign test, of a rate or a time-to figure. */
    const judgesRate = (node: ts.Node): boolean => {
      if (
        ts.isBinaryExpression(node) &&
        COMPARISONS.has(node.operatorToken.kind)
      ) {
        /* A time to an event against zero asks whether the stated instant has passed, which is a reading. */
        const atZero = [node.left, node.right].some((side) => {
          const e = strip(side);
          return ts.isNumericLiteral(e) && Number(e.text) === 0;
        });
        return [node.left, node.right].some(
          (side) => isRate(side) || (!atZero && isTimeTo(side)),
        );
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression)
      ) {
        const method = node.expression.name.text;
        const receiver = node.expression.expression;
        if (SIGN_METHODS.has(method))
          return isRate(receiver) || isTimeTo(receiver);
        if (COMPARING_METHODS.has(method)) {
          return [receiver, ...node.arguments].some(
            (side) => isRate(side) || isTimeTo(side),
          );
        }
      }
      return false;
    };

    const isWord = (expr: ts.Node | undefined): boolean => {
      if (!expr) return false;
      const e = ts.isExpression(expr) ? strip(expr) : expr;
      if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) {
        /* Text written for display goes where any string does; a verdict goes where only a few words fit. */
        if (!/[A-Za-z]/.test(e.text)) return false;
        const expected = checker.getContextualType(e);
        return (
          expected === undefined || (expected.flags & ts.TypeFlags.String) === 0
        );
      }
      if (ts.isConditionalExpression(e))
        return isWord(e.whenTrue) || isWord(e.whenFalse);
      if (ts.isPropertyAccessExpression(e)) {
        return checker.getTypeAtLocation(e).isStringLiteral();
      }
      return false;
    };

    const returnsWord = (statement: ts.Statement): boolean => {
      let found = false;
      const visit = (node: ts.Node): void => {
        if (found || ts.isFunctionLike(node)) return;
        if (ts.isReturnStatement(node) && isWord(node.expression)) found = true;
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          namesOf(node.left).some((n) => VERDICT_NAME.test(n))
        ) {
          found = true;
        }
        ts.forEachChild(node, visit);
      };
      visit(statement);
      return found;
    };

    /** Whether the judgement picks a word: the test of a conditional or an `if` whose result is a tone or a status. */
    const picksVerdict = (node: ts.Node): boolean => {
      let child: ts.Node = node;
      let parent = node.parent;
      while (
        parent &&
        (ts.isParenthesizedExpression(parent) ||
          (ts.isPrefixUnaryExpression(parent) &&
            parent.operator === ts.SyntaxKind.ExclamationToken) ||
          (ts.isBinaryExpression(parent) &&
            (parent.operatorToken.kind ===
              ts.SyntaxKind.AmpersandAmpersandToken ||
              parent.operatorToken.kind === ts.SyntaxKind.BarBarToken)))
      ) {
        child = parent;
        parent = parent.parent;
      }
      if (!parent) return false;
      if (ts.isConditionalExpression(parent) && parent.condition === child) {
        return isWord(parent.whenTrue) || isWord(parent.whenFalse);
      }
      if (ts.isIfStatement(parent) && parent.expression === child) {
        return (
          returnsWord(parent.thenStatement) ||
          (parent.elseStatement !== undefined &&
            returnsWord(parent.elseStatement))
        );
      }
      if (
        (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) &&
        parent.initializer === child
      ) {
        return VERDICT_NAME.test(parent.name.getText());
      }
      return false;
    };

    const visit = (node: ts.Node): void => {
      if (judgesRate(node) && picksVerdict(node)) {
        out.push({
          detector: "R5",
          file,
          symbol: symbolOf(node),
          line: lineOf(node),
          what: "picks a verdict from a rate or a time to an event",
        });
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "Math" &&
        node.expression.name.text === "exp" &&
        node.arguments[0] !== undefined &&
        containsDuration(node.arguments[0])
      ) {
        hit(node, "decays a figure over a duration");
      }
      if (ts.isBinaryExpression(node)) {
        const op = node.operatorToken.kind;
        const divides =
          op === ts.SyntaxKind.SlashToken ||
          op === ts.SyntaxKind.SlashEqualsToken;
        const multiplies =
          op === ts.SyntaxKind.AsteriskToken ||
          op === ts.SyntaxKind.AsteriskEqualsToken;
        if (divides || multiplies) {
          judge(node, node.left, node.right, divides);
        }
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        SCALING_METHODS.has(node.expression.name.text) &&
        node.arguments[0] !== undefined &&
        unitOf(checker, node.expression.expression) !== null
      ) {
        judge(
          node,
          node.expression.expression,
          node.arguments[0],
          DIVIDING_METHODS.has(node.expression.name.text),
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
  }

  /**
   * Every export of `file` whose name the {@link CLOSING_RULE} reads as forward
   * and that sits on neither list, as `module#name`.
   */
  function unlistedForwardExports(
    checker: ts.TypeChecker,
    sf: ts.SourceFile,
    repoRoot: string,
  ): string[] {
    const moduleSymbol = checker.getSymbolAtLocation(sf);
    if (!moduleSymbol) return [];
    const module = moduleIdOf(sf.fileName, repoRoot);
    const out: string[] = [];
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const declaration = (
        exported.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(exported)
          : exported
      ).declarations?.[0];
      if (!declaration || declaration.getSourceFile() !== sf) continue;
      if (
        ts.isInterfaceDeclaration(declaration) ||
        ts.isTypeAliasDeclaration(declaration)
      ) {
        continue;
      }
      const name = exported.name;
      if (!CLOSING_RULE.test(name)) continue;
      const key = `${module}#${name}`;
      if (PRIMITIVE_KEYS.has(key) || key in NOT_FORWARD_PRIMITIVES) continue;
      out.push(key);
    }
    return out;
  }

  /** The sdk's own Kepler solver, which every other solver is counted against. */
  const KEPLER_IMPLEMENTATION = `${SPINE}/kepler`;

  const LOOPS = new Set([
    ts.SyntaxKind.ForStatement,
    ts.SyntaxKind.WhileStatement,
    ts.SyntaxKind.DoStatement,
    ts.SyntaxKind.ForOfStatement,
    ts.SyntaxKind.ForInStatement,
  ]);

  function isFunctionLike(node: ts.Node): node is ts.FunctionLikeDeclaration {
    return (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node)
    );
  }

  /** Whether `node` is `Math.sin(x)` or `Math.sinh(x)`, and the text of x. */
  function sineOf(node: ts.Node, sf: ts.SourceFile): string | null {
    if (
      !ts.isCallExpression(node) ||
      !ts.isPropertyAccessExpression(node.expression) ||
      !ts.isIdentifier(node.expression.expression) ||
      node.expression.expression.text !== "Math" ||
      !/^sinh?$/.test(node.expression.name.text) ||
      node.arguments.length !== 1
    ) {
      return null;
    }
    return node.arguments[0].getText(sf);
  }

  /** Whether `text` is one of the terms `node` adds or subtracts, looking through parentheses. */
  function hasTerm(node: ts.Node, text: string, sf: ts.SourceFile): boolean {
    if (ts.isParenthesizedExpression(node)) {
      return hasTerm(node.expression, text, sf);
    }
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.MinusToken ||
        node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    ) {
      return hasTerm(node.left, text, sf) || hasTerm(node.right, text, sf);
    }
    return node.getText(sf) === text;
  }

  /**
   * Whether `call`, a sine of an anomaly, sits in Kepler's equation: scaled by
   * an eccentricity and combined with that same anomaly, as in
   * `E - e * Math.sin(E)` or `e * Math.sinh(H) - H`, or in the fixed-point form
   * `E = M + e * Math.sin(E)`.
   */
  function inKeplersEquation(
    call: ts.Node,
    anomaly: string,
    sf: ts.SourceFile,
  ): boolean {
    let scaled = call;
    while (ts.isParenthesizedExpression(scaled.parent)) scaled = scaled.parent;
    const product = scaled.parent;
    if (
      !ts.isBinaryExpression(product) ||
      product.operatorToken.kind !== ts.SyntaxKind.AsteriskToken
    ) {
      return false;
    }
    let at: ts.Node = product;
    while (
      ts.isParenthesizedExpression(at.parent) ||
      (ts.isBinaryExpression(at.parent) &&
        at.parent.operatorToken.kind === ts.SyntaxKind.AsteriskToken)
    ) {
      at = at.parent;
    }
    const sum = at.parent;
    if (
      !ts.isBinaryExpression(sum) ||
      (sum.operatorToken.kind !== ts.SyntaxKind.MinusToken &&
        sum.operatorToken.kind !== ts.SyntaxKind.PlusToken)
    ) {
      return false;
    }
    const other = sum.left === at ? sum.right : sum.left;
    if (hasTerm(other, anomaly, sf)) return true;
    let top: ts.Node = sum;
    while (
      ts.isParenthesizedExpression(top.parent) ||
      (ts.isBinaryExpression(top.parent) &&
        (top.parent.operatorToken.kind === ts.SyntaxKind.MinusToken ||
          top.parent.operatorToken.kind === ts.SyntaxKind.PlusToken))
    ) {
      top = top.parent;
    }
    const holder = top.parent;
    if (
      ts.isBinaryExpression(holder) &&
      holder.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      holder.left.getText(sf) === anomaly
    ) {
      return true;
    }
    return (
      ts.isVariableDeclaration(holder) && holder.name.getText(sf) === anomaly
    );
  }

  /**
   * R3's shape rule: every function that solves Kepler's equation by iteration,
   * found by its shape rather than its name: a loop in a function that holds
   * `M = E - e sin E` (or the hyperbolic `M = e sinh H - H`).
   */
  function keplerSolverFindings(sf: ts.SourceFile, file: string): Finding[] {
    if (moduleIdOf(file, "") === KEPLER_IMPLEMENTATION) return [];
    const out: Finding[] = [];
    const inspect = (fn: ts.FunctionLikeDeclaration): void => {
      let loops = false;
      let equation = false;
      const walk = (node: ts.Node): void => {
        if (node !== fn && isFunctionLike(node)) return;
        if (LOOPS.has(node.kind)) loops = true;
        const anomaly = sineOf(node, sf);
        if (anomaly !== null && inKeplersEquation(node, anomaly, sf)) {
          equation = true;
        }
        ts.forEachChild(node, walk);
      };
      walk(fn);
      if (loops && equation) {
        out.push({
          detector: "R3",
          file,
          symbol: symbolOf(fn),
          line: lineOf(fn),
          what: "holds its own solver for Kepler's equation",
        });
      }
    };
    const visit = (node: ts.Node): void => {
      if (isFunctionLike(node)) inspect(node);
      ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
  }

  /**
   * R3's rule for an orbit carried on by hand: a mean anomaly with a product
   * added to it that holds a difference of two times or a duration, as in
   * `m0 + n * (ut - epoch)`, whether the product is written there or named
   * first.
   */
  function anomalyStepFindings(
    checker: ts.TypeChecker,
    sf: ts.SourceFile,
    file: string,
  ): Finding[] {
    if (moduleIdOf(file, "") === KEPLER_IMPLEMENTATION) return [];
    const out: Finding[] = [];

    const nameOf = (e: ts.Expression): string | undefined =>
      ts.isIdentifier(e)
        ? e.text
        : ts.isPropertyAccessExpression(e)
          ? e.name.text
          : undefined;

    const isMeanAnomaly = (expr: ts.Expression): boolean =>
      /meanAnomaly/i.test(nameOf(strip(expr)) ?? "");

    /** What a name was declared as, so a step named on one line and added on the next is still seen. */
    const resolved = (expr: ts.Expression): ts.Expression => {
      const e = strip(expr);
      if (!ts.isIdentifier(e)) return e;
      const declared = checker.getSymbolAtLocation(e)?.valueDeclaration;
      return declared &&
        ts.isVariableDeclaration(declared) &&
        declared.initializer
        ? strip(declared.initializer)
        : e;
    };

    const isSpan = (expr: ts.Expression): boolean => {
      const e = resolved(expr);
      if (DURATION_NAME.test(nameOf(strip(expr)) ?? "")) return true;
      return (
        ts.isBinaryExpression(e) &&
        e.operatorToken.kind === ts.SyntaxKind.MinusToken
      );
    };

    const isStep = (expr: ts.Expression): boolean => {
      const e = resolved(expr);
      if (
        !ts.isBinaryExpression(e) ||
        e.operatorToken.kind !== ts.SyntaxKind.AsteriskToken
      ) {
        return false;
      }
      return (
        isSpan(e.left) || isSpan(e.right) || isStep(e.left) || isStep(e.right)
      );
    };

    const visit = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.PlusToken ||
          node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) &&
        ((isMeanAnomaly(node.left) && isStep(node.right)) ||
          (isMeanAnomaly(node.right) && isStep(node.left)))
      ) {
        out.push({
          detector: "R3",
          file,
          symbol: symbolOf(node),
          line: lineOf(node),
          what: "steps an orbit's mean anomaly to another time",
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
  }

  return {
    callFindings,
    arithmeticFindings,
    unlistedForwardExports,
    keplerSolverFindings,
    anomalyStepFindings,
    symbolOf,
  };
}

export type ReckoningDetectors = ReturnType<typeof reckoningDetectors>;
