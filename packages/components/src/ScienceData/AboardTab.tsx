import { AugmentSlot } from "@ksp-gonogo/core";
import {
  type CarriedCurrency,
  datedFrom,
  dynamicValue,
} from "@ksp-gonogo/sitrep-sdk";
import {
  DataTable,
  type DataTableColumn,
  EmptyState,
  FilterRegion,
  HeldFigure,
  NULL_DISPLAY,
  type ReckoningMarking,
  ScrollArea,
  Stack,
  Text,
  Unit,
  useElementSize,
  useRowFilter,
  useSlotBound,
} from "@ksp-gonogo/ui-kit";
import type {
  ExperimentBreakdownEntry,
  KerbalHeldResult,
  ParsedExperiment,
} from "./parsers";

export interface AboardTabProps {
  body: string | undefined;
  situation: string | undefined;
  situationLocale: string;
  /** The locale was withheld because `vessel.surface` stopped being current, not because it never carried a biome. */
  localeHeld: boolean;
  /** The held mark on a locale kept through a scene load. */
  localeMark: ReckoningMarking | null;
  breakdown: ExperimentBreakdownEntry[] | null;
  experiments: ParsedExperiment[] | null;
  sciCount: number | undefined;
  sciDataAmount: number | undefined;
  compact: boolean;
  /** What the ledgers were last reported by, so a held ledger draws held figures. */
  ledgerFrom: readonly CarriedCurrency[];
  /** Results held by kerbals outside the vessel, which no ledger above counts. */
  kerbalHeld: readonly KerbalHeldResult[];
  /** What `eva.crew` was last reported by, so a held list draws held figures. */
  kerbalFrom: readonly CarriedCurrency[];
}

/** A ledger figure dated by the readings the ledger was read from. */
function dated<UnitSymbol extends string>(
  from: readonly CarriedCurrency[],
  unit: UnitSymbol,
  amount: number,
) {
  return datedFrom(from, dynamicValue(unit, amount));
}

/** The ledger width, in CSS pixels, from which the Biome column has room beside the others. */
const BIOME_COLUMN_MIN_WIDTH = 360;

/** The ledger width, in CSS pixels, from which the Data column has room beside Subject and Remaining. */
const DATA_COLUMN_MIN_WIDTH = 240;

const breakdownColumns = (
  from: readonly CarriedCurrency[],
  ledgerWidth: number,
): ReadonlyArray<DataTableColumn<ExperimentBreakdownEntry>> => [
  {
    key: "subject",
    header: "Subject",
    width: "100%",
    // KSP subject titles are whole sentences, so without a floor this column wraps a word per line.
    minWidth: "14ch",
    render: (b) => b.expTitle,
  },
  ...(ledgerWidth >= BIOME_COLUMN_MIN_WIDTH
    ? [
        {
          key: "biome",
          header: "Biome",
          render: (b: ExperimentBreakdownEntry) =>
            b.biome || <Text level="muted">{NULL_DISPLAY}</Text>,
        },
      ]
    : []),
  ...(ledgerWidth >= DATA_COLUMN_MIN_WIDTH
    ? [
        {
          key: "data",
          header: "Data",
          align: "end" as const,
          width: "9ch",
          render: (b: ExperimentBreakdownEntry) =>
            b.dataMits === null ? (
              <Text level="muted">{NULL_DISPLAY}</Text>
            ) : (
              <Unit value={dated(from, "Mit", b.dataMits)} />
            ),
        },
      ]
    : []),
  {
    key: "remaining",
    header: "Remaining",
    align: "end",
    width: "10ch",
    render: (b) =>
      b.remainingPotential === null ? (
        <Text level="muted">{NULL_DISPLAY}</Text>
      ) : b.remainingPotential > 0 ? (
        <Unit value={dated(from, "science", b.remainingPotential)} />
      ) : (
        <Text level="muted">complete</Text>
      ),
  },
];

/** The fallback list, used when the breakdown channel has nothing but raw stored results do. */
const experimentColumns = (
  from: readonly CarriedCurrency[],
): ReadonlyArray<DataTableColumn<ParsedExperiment>> => [
  {
    key: "subject",
    header: "Subject",
    width: "100%",
    // KSP subject titles are whole sentences, so without a floor this column wraps a word per line.
    minWidth: "14ch",
    render: (e) => e.title,
  },
  {
    key: "data",
    header: "Data",
    align: "end",
    width: "9ch",
    render: (e) =>
      e.dataAmount === null ? (
        <Text level="muted">{NULL_DISPLAY}</Text>
      ) : (
        <Unit value={dated(from, "Mit", e.dataAmount)} />
      ),
  },
];

function localeSuffixOf(locale: string, held: boolean): string {
  if (locale) return ` · ${locale}`;
  // A withheld locale names itself so it does not read like a vessel that never reported a biome.
  if (held) return " · locale held";
  return "";
}

/** The breakdown when the vessel reports one, else the raw stored results, else the empty state. */
function AboardLedger({
  breakdown,
  experiments,
  slotFilled,
  from,
  ledgerWidth,
}: Readonly<{
  ledgerWidth: number;
  breakdown: ExperimentBreakdownEntry[] | null;
  experiments: ParsedExperiment[] | null;
  slotFilled: boolean;
  from: readonly CarriedCurrency[];
}>) {
  if (breakdown !== null) {
    return (
      <DataTable
        caption="Science aboard the active vessel, by subject"
        empty="No subject matches the filter."
        columns={breakdownColumns(from, ledgerWidth)}
        rows={breakdown}
        rowKey={(b) => b.subjectId}
        rowDetail={
          slotFilled
            ? (b) => (
                <AugmentSlot
                  name="science-data.aboard-row"
                  props={{ subjectId: b.subjectId }}
                />
              )
            : undefined
        }
      />
    );
  }
  if (experiments !== null) {
    return (
      <DataTable
        caption="Science results stored aboard the active vessel"
        empty="No result matches the filter."
        columns={experimentColumns(from)}
        rows={experiments}
        rowKey={(e) => e.subjectId}
      />
    );
  }
  return <EmptyState>No science data aboard</EmptyState>;
}

/** What kerbals outside the vessel are holding, each under the kerbal who holds it. Renders nothing when none holds a result. */
function KerbalHeldList({
  held,
  from,
}: Readonly<{
  held: readonly KerbalHeldResult[];
  from: readonly CarriedCurrency[];
}>) {
  if (held.length === 0) return null;
  return (
    <Stack as="ul" aria-label="Science held by kerbals outside the vessel">
      {held.map((result) => (
        <li key={result.key}>
          <Text size="sm">
            {result.kerbal} holds {result.title}
            {result.dataAmount !== null && (
              <>
                {" · "}
                <Unit value={datedFrom(from, result.dataAmount)} />
              </>
            )}
          </Text>
        </li>
      ))}
    </Stack>
  );
}

/** The active vessel's onboard ledger, with the situation line it was taken in. */
export function AboardTab({
  body,
  situation,
  situationLocale,
  localeHeld,
  localeMark,
  breakdown,
  experiments,
  sciCount,
  sciDataAmount,
  compact,
  ledgerFrom,
  kerbalHeld,
  kerbalFrom,
}: Readonly<AboardTabProps>) {
  // An unbound slot gets no detail row at all, rather than an empty one under every row.
  const slotFilled = useSlotBound("science-data.aboard-row");
  const filter = useRowFilter({ placeholder: "Filter subjects..." });
  const shownBreakdown = (breakdown ?? []).filter((b) =>
    filter.matches(`${b.expTitle} ${b.biome} ${b.situation}`),
  );
  const shownExperiments = (experiments ?? []).filter((e) =>
    filter.matches(e.title),
  );
  const localeSuffix = localeSuffixOf(situationLocale, localeHeld);
  const hasBreakdown = breakdown !== null && breakdown.length > 0;
  const hasExperiments = experiments !== null && experiments.length > 0;

  /* Zero until measured, so the narrow form is what first paints at the default size. */
  const { ref: ledgerRef, size: ledgerSize } = useElementSize<HTMLDivElement>({
    w: 0,
    h: 0,
  });

  const ledger = (
    <ScrollArea>
      <div ref={ledgerRef}>
        <AboardLedger
          ledgerWidth={ledgerSize.w}
          breakdown={hasBreakdown ? shownBreakdown : null}
          experiments={hasExperiments ? shownExperiments : null}
          slotFilled={slotFilled}
          from={ledgerFrom}
        />
      </div>
    </ScrollArea>
  );

  return (
    <Stack fill>
      <Text
        level="muted"
        size="sm"
        role="status"
        aria-live="polite"
        aria-label="Current situation for science"
      >
        {body && situation ? (
          localeMark && situationLocale ? (
            <>
              {`${body} · ${situation} · `}
              <HeldFigure caption={localeMark.caption}>
                {situationLocale}
              </HeldFigure>
            </>
          ) : (
            `${body} · ${situation}${localeSuffix}`
          )
        ) : (
          "Awaiting situation telemetry"
        )}
      </Text>
      {!compact && typeof sciCount === "number" && (
        <Text size="xs" level="muted">
          {sciCount} record{sciCount === 1 ? "" : "s"}
          {typeof sciDataAmount === "number" && (
            <>
              {" · "}
              <Unit value={dated(ledgerFrom, "Mit", sciDataAmount)} /> collected
            </>
          )}
        </Text>
      )}
      {hasBreakdown || hasExperiments ? (
        <FilterRegion filter={filter} fill>
          {ledger}
        </FilterRegion>
      ) : (
        ledger
      )}
      <KerbalHeldList held={kerbalHeld} from={kerbalFrom} />
    </Stack>
  );
}
