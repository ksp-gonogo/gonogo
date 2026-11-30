import { DeclinedEmptyState, FramedDisplay } from "@ksp-gonogo/ui-kit";
import { OrbitDiagram } from "../shared/OrbitDiagram";
import type { ManeuverPreviewProps } from "./ManeuverPreview";
import { isSequence } from "./planning";
import { DiagramWrap } from "./styles";

export function ManeuverDiagram({
  plan,
  currentOrbit,
  currentTrajectory,
  body,
  preset,
  burnTrueAnomaly,
  diagram,
  prograde,
  radial,
  setPrograde,
  setRadial,
  orbitMarking,
}: Pick<
  ManeuverPreviewProps,
  | "plan"
  | "currentOrbit"
  | "currentTrajectory"
  | "body"
  | "preset"
  | "burnTrueAnomaly"
  | "diagram"
  | "prograde"
  | "radial"
  | "setPrograde"
  | "setRadial"
  | "orbitMarking"
>) {
  // An open orbit has no apoapsis and no closed-orbit snapshot to wait for.
  const open = (diagram.ecc ?? 0) >= 1 || (diagram.sma ?? 1) < 0;
  if (!plan || !diagram.PeR) return null;
  if (!open && (!currentOrbit || !diagram.ApR)) return null;
  // Every curve here extrapolates the current orbit, so a refusal withholds the whole drawing.
  if (currentTrajectory?.shape === "withheld") {
    return (
      <DiagramWrap>
        <FramedDisplay padded style={FRAME_STYLE}>
          <DeclinedEmptyState
            declined={currentTrajectory.declined}
            layout="fill"
          />
        </FramedDisplay>
      </DiagramWrap>
    );
  }
  const customWithHandles =
    preset === "custom-apo" ||
    preset === "custom-peri" ||
    preset === "custom-ut";
  // A sequence draws its transfer ellipse dashed and its final orbit solid.
  const projected = isSequence(plan) ? plan.transferEllipse : plan.projected;
  const secondaryProjected = isSequence(plan) ? plan.finalProjected : null;
  return (
    <DiagramWrap>
      <FramedDisplay style={FRAME_STYLE}>
        <OrbitDiagram
          variant="mini"
          // The seam's arc when it gave one; null lets the diagram draw its own conic.
          trajectoryPath={
            currentTrajectory?.shape === "arc" ? currentTrajectory.points : null
          }
          trajectoryFarEnd={
            currentTrajectory?.shape === "arc" ? currentTrajectory.farEnd : null
          }
          sma={diagram.sma ?? 0}
          ecc={diagram.ecc ?? 0}
          apoapsis={diagram.ApR ?? 0}
          periapsis={diagram.PeR}
          craft={{
            [orbitMarking?.kind ?? "current"]: diagram.trueAnomaly ?? 0,
          }}
          argPe={diagram.argPe ?? 0}
          bodyColor={body?.color}
          bodyRadius={body?.radius}
          projected={
            projected
              ? {
                  sma: projected.sma,
                  ecc: projected.eccentricity,
                  apoapsis: projected.ApR,
                  periapsis: projected.PeR,
                }
              : null
          }
          secondaryProjected={
            secondaryProjected
              ? {
                  sma: secondaryProjected.sma,
                  ecc: secondaryProjected.eccentricity,
                  apoapsis: secondaryProjected.ApR,
                  periapsis: secondaryProjected.PeR,
                }
              : null
          }
          maneuverHandles={
            burnTrueAnomaly !== null && customWithHandles
              ? {
                  burnTrueAnomaly,
                  prograde,
                  radial,
                  onPrograde: setPrograde,
                  onRadial: setRadial,
                }
              : null
          }
        />
      </FramedDisplay>
    </DiagramWrap>
  );
}

const FRAME_STYLE = { flex: 1, minHeight: 0, minWidth: 0 } as const;
