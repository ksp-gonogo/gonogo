import { value } from "@ksp-gonogo/sitrep-sdk";

declare module "@ksp-gonogo/sitrep-sdk" {
  interface UnitDeclarations {
    "EC/s": {
      kind: "resourceFlow";
      dim: { readonly resource: 1; readonly s: -1 };
      ratio: 1;
    };
  }
}

/*
 * Electric charge per second is registered by the SDK, beside the table, so an
 * Uplink can write it too. Only its type is declared here, for this package.
 */

/** The unit a resource's net rate is drawn in: EC/s for electric charge, units per second for any other resource. */
export function netUnit(resource: string) {
  return resource === "ElectricCharge" ? "EC/s" : "units/s";
}

/** A resource's net rate as a figure, in the unit {@link netUnit} names. */
export function netRate(resource: string, net: number) {
  return resource === "ElectricCharge"
    ? value("EC/s", net)
    : value("units/s", net);
}
