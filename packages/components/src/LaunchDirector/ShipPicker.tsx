import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  MissionDate,
  NULL_DISPLAY,
  SearchBox,
  SelectableRow,
  Tag,
  Tooltip,
  Unit,
} from "@ksp-gonogo/ui-kit";
import { Fragment, type ReactNode, useRef, useState } from "react";
import {
  EDITOR_CRAFT_KEY,
  type LiveEditorCraft,
  type PadCraft,
  shipBlockedReason,
} from "./ships";
import {
  BlockedTag,
  CostTag,
  EmptyNote,
  PadColumn,
  SectionLabel,
  ShipCost,
  ShipDetails,
  ShipList,
  ShipMeta,
  ShipName,
} from "./styles";

/**
 * The open pad's craft, each greyed out while its funds or parts block it, and
 * a search box that narrows the list by name, in the order given. The picked craft's `detail`
 * (its crew and launch control) opens directly beneath its own row, and the
 * rows below it make room. Picking a craft further down while another is open
 * leaves the room the open one took until the pointer or focus leaves the list,
 * so the rows above the press stay where they were.
 */
export function ShipPicker({
  padCraft,
  selectedShip,
  onSelectShip,
  fundsAvailable,
  freeCrew = null,
  detail,
  showLaunched = false,
  gateReason,
  liveCraft = null,
}: {
  padCraft: readonly PadCraft[];
  selectedShip: string | null;
  onSelectShip: (name: string | null) => void;
  fundsAvailable: number;
  /** Kerbals free to fly; a craft that needs more crew than this is not ready. Null while the roster is unread. */
  freeCrew?: number | null;
  /** Shown under the selected craft's row while it is in the list. */
  detail?: ReactNode;
  /** Marks each craft that has been launched with its date, and says when the time came from a vessel of the same name. */
  showLaunched?: boolean;
  /** What the launch command's gate already says about a craft, in the game's own words, or null when it holds nothing against it. A craft it refuses is not ready. */
  gateReason?: (ship: PadCraft) => string | null;
  /** The craft open in the editor, listed first as it stands now, saved or not. */
  liveCraft?: LiveEditorCraft | null;
}) {
  const [query, setQuery] = useState("");
  const detailRef = useRef<HTMLDivElement | null>(null);
  // The room an open detail took, held under its craft's row after a pick further down.
  const [heldGap, setHeldGap] = useState<{
    after: string;
    height: number;
  } | null>(null);
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? padCraft.filter((s) => s.name.toLowerCase().includes(needle))
    : padCraft;
  const liveShown =
    liveCraft !== null &&
    (!needle || liveCraft.name.toLowerCase().includes(needle));
  const blockedReason = (s: PadCraft) => {
    const causes = [
      shipBlockedReason(s, fundsAvailable, freeCrew),
      gateReason?.(s) ?? null,
    ].filter((cause) => cause !== null);
    return causes.length === 0 ? null : causes.join("\n");
  };
  const ready = padCraft.filter((s) => blockedReason(s) === null).length;
  return (
    <PadColumn>
      <SectionLabel>
        Craft · {ready}/{padCraft.length} ready
      </SectionLabel>
      <SearchBox
        placeholder="Search craft"
        aria-label="Search craft"
        value={query}
        onChange={setQuery}
      />
      <ShipList
        onMouseLeave={() => setHeldGap(null)}
        onBlur={(event) => {
          if (
            !event.currentTarget.contains(event.relatedTarget as Node | null)
          ) {
            setHeldGap(null);
          }
        }}
      >
        {liveShown && liveCraft && (
          <Fragment>
            <SelectableRow
              layout="split"
              gap="related"
              selectedLook="outline"
              data-ship-row
              data-live-craft
              selected={selectedShip === EDITOR_CRAFT_KEY}
              onClick={() =>
                onSelectShip(
                  selectedShip === EDITOR_CRAFT_KEY ? null : EDITOR_CRAFT_KEY,
                )
              }
            >
              <ShipMeta>
                <ShipName>{liveCraft.name}</ShipName>
                <ShipDetails>
                  {liveCraft.mass === null ? (
                    NULL_DISPLAY
                  ) : (
                    <Unit value={liveCraft.mass} decimals={1} />
                  )}
                </ShipDetails>
              </ShipMeta>
              <ShipCost>
                <Tag label={liveCraft.label} />
              </ShipCost>
            </SelectableRow>
            {selectedShip === EDITOR_CRAFT_KEY && (
              <div ref={detailRef}>{detail}</div>
            )}
          </Fragment>
        )}
        {shown.length === 0 && !liveShown && (
          <EmptyNote>No craft match "{query}"</EmptyNote>
        )}
        {shown.map((s, index) => {
          const reason = blockedReason(s);
          const blocked = reason !== null;
          const picked = selectedShip === s.file;
          return (
            <Fragment key={`${s.facility}/${s.file}`}>
              <Tooltip text={reason ?? undefined}>
                <SelectableRow
                  layout="split"
                  gap="related"
                  selectedLook="outline"
                  data-ship-row
                  selected={picked}
                  aria-disabled={blocked}
                  onClick={() => {
                    if (blocked) return;
                    const openAt = shown.findIndex(
                      (c) => c.file === selectedShip,
                    );
                    const height = detailRef.current?.offsetHeight ?? 0;
                    setHeldGap(
                      !picked && openAt !== -1 && openAt < index && height > 0
                        ? { after: shown[openAt].file, height }
                        : null,
                    );
                    onSelectShip(picked ? null : s.file);
                  }}
                >
                  <ShipMeta>
                    <ShipName>{s.name}</ShipName>
                    {s.onFile && (
                      <ShipDetails>
                        {s.partCount === null ? NULL_DISPLAY : s.partCount}{" "}
                        parts ·{" "}
                        {s.totalMass === null ? (
                          NULL_DISPLAY
                        ) : (
                          <Unit value={value("t", s.totalMass)} decimals={1} />
                        )}
                        {showLaunched && s.lastLaunched !== null && (
                          <>
                            {" · launched "}
                            <MissionDate value={s.lastLaunched} />
                            {s.lastLaunchedByName && " (by name)"}
                          </>
                        )}
                      </ShipDetails>
                    )}
                  </ShipMeta>
                  <ShipCost>
                    {/* One Unit carrying the value, so the cost groups like the balance. */}
                    {s.requiresFunds !== null &&
                      s.requiresFunds > fundsAvailable && (
                        <BlockedTag>
                          <Unit value={value("funds", s.requiresFunds)} />
                        </BlockedTag>
                      )}
                    {s.requiresFunds !== null &&
                      s.requiresFunds <= fundsAvailable && (
                        <CostTag>
                          <Unit value={value("funds", s.requiresFunds)} />
                        </CostTag>
                      )}
                    {s.missingParts.length > 0 && (
                      <BlockedTag>{s.missingParts.length} locked</BlockedTag>
                    )}
                  </ShipCost>
                </SelectableRow>
              </Tooltip>
              {picked && <div ref={detailRef}>{detail}</div>}
              {!picked && heldGap?.after === s.file && (
                <div aria-hidden="true" style={{ height: heldGap.height }} />
              )}
            </Fragment>
          );
        })}
      </ShipList>
    </PadColumn>
  );
}
