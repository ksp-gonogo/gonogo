import * as dimensionOperations from "./dimension";

// The two augmentable interfaces are exported for one reason: `declare module`
// merges into what a module EXPORTS, so an interface the package entry does not
// name cannot be augmented through the package name. Left out, the documented
// spelling still compiles and silently declares a second, unrelated interface.
export type { ResourceNamespaces } from "./algebra";
export {
  calendarRatio,
  isCalendarUnit,
  type KspCalendar,
  kspCalendar,
  kspYearDays,
  STOCK_KERBIN_CALENDAR,
  setKspCalendar,
} from "./calendar";
export type {
  DeclaredUnit,
  UnitDeclaration,
  UnitDeclarations,
} from "./declarations";
export {
  type KnownUnit,
  STANDARD_GRAVITY,
  UNIT_DEFINITIONS,
  type UnitDefinition,
} from "./definitions";
export { assertGuardsRegistered, isUnit, unitGuard } from "./guards";
export {
  affineVectorUnitFor,
  declaredUnitFor,
  displaySymbol,
  lookupUnit,
  namespaceOf,
  onUnitRegistered,
  type RegisteredUnit,
  registerUnit,
  resetUnitRegistry,
  type UnitPresentation,
  type UnitRegistration,
  type UnitRung,
} from "./registry";
export {
  asDeterministic,
  asStatic,
  type CheckedUnit,
  carryDeterminism,
  dynamicValue,
  hydrate,
  isDeterministicValue,
  isExactValue,
  isStaticValue,
  isValue,
  type PointUnit,
  packRun,
  type RunUnits,
  runUnits,
  type SameDimensionAs,
  staticValue,
  type UnknownUnit,
  unpackRun,
  type Value,
  type Vector3,
  value,
  vectorMagnitude,
} from "./value";

/**
 * Operations on a physical dimension: multiply and divide two, compare them,
 * key and format one, and the dimensionless dimension of a pure number. Useful
 * for working out the unit of a computed quantity, such as a distance divided
 * by a time.
 *
 * @category Units and values
 */
export const Dimension = dimensionOperations;
