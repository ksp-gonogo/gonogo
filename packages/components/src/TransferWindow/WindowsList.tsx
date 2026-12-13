import { value } from "@ksp-gonogo/sitrep-sdk";
import type { EphemerisFigure } from "@ksp-gonogo/ui-kit";
import {
  Button,
  NULL_DISPLAY,
  type ReckoningMarking,
  SelectableRow,
  Unit,
} from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { fmtCountdown, fmtDays } from "./labels";
import {
  ColDv,
  ColTof,
  ColWait,
  Expander,
  ExpLabel,
  ExpRow,
  ExpValue,
  List,
  ListItem,
  ListWrap,
  SectionHead,
} from "./styles";
import type { TransferWindowEntry } from "./transferData";

export function WindowsList({
  windows,
  selectedIndex,
  onSelect,
  orbitMarking,
  ephemerisFigure,
  destPicker,
  createAlarm,
}: {
  windows: TransferWindowEntry[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  /** The ejection figures come from the parking orbit, so they take its mark. */
  orbitMarking: ReckoningMarking | null;
  /** The window Δv rests on the two bodies' orbits alone, so it is exact where they are and as old as the catalogue where they are not. */
  ephemerisFigure: EphemerisFigure;
  /** The destination select, on this section's heading line: it scopes this list. */
  destPicker: ReactNode;
  createAlarm: ((departureUt: number) => void) | null;
}) {
  return (
    <ListWrap>
      <SectionHead>{destPicker}</SectionHead>
      <List>
        {windows.map((w) => {
          const isSel = w.index === selectedIndex;
          return (
            <ListItem key={w.index}>
              <SelectableRow
                layout="split"
                gap="section"
                selected={isSel}
                selectedLook="outline"
                aria-expanded={isSel}
                onClick={() => onSelect(w.index)}
              >
                <ColWait>
                  {w.waitSeconds === null
                    ? NULL_DISPLAY
                    : fmtCountdown(w.waitSeconds)}
                </ColWait>
                <ColDv>
                  v∞{" "}
                  {w.deltaV === null ? (
                    NULL_DISPLAY
                  ) : (
                    <Unit
                      value={ephemerisFigure(value("m/s", w.deltaV))}
                      decimals={0}
                    />
                  )}
                </ColDv>
                <ColTof>
                  {w.transferTimeSec === null
                    ? NULL_DISPLAY
                    : fmtDays(w.transferTimeSec)}
                </ColTof>
              </SelectableRow>
              {isSel && (
                <Expander>
                  <ExpRow>
                    <ExpLabel>Departs</ExpLabel>
                    <ExpValue>
                      {w.waitSeconds === null
                        ? NULL_DISPLAY
                        : `+${fmtDays(w.waitSeconds)}`}
                    </ExpValue>
                  </ExpRow>
                  <ExpRow>
                    <ExpLabel>Arrives</ExpLabel>
                    <ExpValue>
                      {w.waitSeconds === null || w.transferTimeSec === null
                        ? NULL_DISPLAY
                        : `+${fmtDays(w.waitSeconds + w.transferTimeSec)}`}
                    </ExpValue>
                  </ExpRow>
                  <ExpRow>
                    <ExpLabel>Transfer time</ExpLabel>
                    <ExpValue>
                      {w.transferTimeSec === null
                        ? NULL_DISPLAY
                        : fmtDays(w.transferTimeSec)}
                    </ExpValue>
                  </ExpRow>
                  <ExpRow>
                    <ExpLabel>Ejection Δv</ExpLabel>
                    <ExpValue>
                      {w.ejectionDeltaV === null ? (
                        NULL_DISPLAY
                      ) : (
                        <Unit
                          value={value("m/s", w.ejectionDeltaV)}
                          marked={orbitMarking}
                          decimals={0}
                        />
                      )}
                    </ExpValue>
                  </ExpRow>
                  <ExpRow>
                    <ExpLabel>Ejection angle</ExpLabel>
                    <ExpValue>
                      {w.ejectionAngleDeg === null ? (
                        NULL_DISPLAY
                      ) : (
                        <>
                          <Unit
                            value={value("°", w.ejectionAngleDeg)}
                            marked={orbitMarking}
                            decimals={0}
                          />{" "}
                          to prograde
                        </>
                      )}
                    </ExpValue>
                  </ExpRow>
                  {createAlarm && w.departureUt !== null && (
                    <Button
                      type="button"
                      onClick={() => createAlarm(w.departureUt as number)}
                    >
                      Set window alarm
                    </Button>
                  )}
                </Expander>
              )}
            </ListItem>
          );
        })}
      </List>
    </ListWrap>
  );
}
