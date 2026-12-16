import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import styled from "styled-components";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";
import { Inline } from "./Inline";
import { ScrollArea } from "./Panel";
import { Stack } from "./Stack";
import { Tag } from "./Tag";
import { Text } from "./Text";
import { FilterRegion, type TermSegment, useRowFilter } from "./useRowFilter";
import { visuallyHiddenRules } from "./VisuallyHidden";

/**
 * One choice in a {@link GroupedFilterList}: the words on its button, what
 * pressing it does, and any further words it can be found by. Taken in the
 * `items` of a {@link FilterGroup}.
 *
 * @category FilterList
 */
export interface FilterGroupItem {
  /** Stable key for the item within its group. */
  id: string;
  /** The words on the item's button. */
  label: string;
  /** Called when the operator presses the item. */
  onSelect: () => void;
  /** More words the filter matches the item by, beside its label and its group's. */
  searchText?: string;
  /** Fixed properties of the item, each drawn as a {@link Tag} after its label, such as "Optional". The filter matches them as well. None when omitted. */
  tags?: readonly string[];
}

/**
 * A titled group of choices in a {@link GroupedFilterList}, such as the
 * steps one source offers. Taken in the `groups` of a
 * {@link GroupedFilterList}.
 *
 * @category FilterList
 */
export interface FilterGroup {
  /** Stable key for the group. */
  id: string;
  /** The heading drawn over the group's choices. */
  label: string;
  /** The choices listed under the heading, in the order drawn. */
  items: readonly FilterGroupItem[];
}

/**
 * Props for {@link GroupedFilterList}. Useful for offering the operator a
 * set of choices from several sources at once. Taken by
 * {@link GroupedFilterList}.
 *
 * @category FilterList
 */
export interface GroupedFilterListProps {
  /** The groups, in display order. A group none of whose items match is left out. */
  groups: readonly FilterGroup[];
  /** The filter box's accessible name, such as "Add step", drawn above the box unless `labelHidden` is set. */
  label: string;
  /** Keeps `label` as the filter box's name without drawing it, for a list whose heading is already on show, such as inside a disclosure whose trigger reads the same. Defaults to `false`. */
  labelHidden?: boolean;
  /** The filter box's placeholder. Defaults to "Filter...". */
  placeholder?: string;
  /** The tallest the list grows before it scrolls, as a CSS length. Defaults to `14rem`. */
  maxHeight?: string;
  /** How many lines of buttons a group shows before its last line ends in a "Show N more" button, as lines are drawn at the list's width. While the filter is narrowing the list, every match is shown. Defaults to 4. */
  maxLines?: number;
  /** Shown when no item matches. Defaults to "Nothing matches the filter". */
  emptyLabel?: ReactNode;
  /** The contribution segment to pull toggle terms from. Defaults to the universal `filters`. */
  segment?: TermSegment;
}

/**
 * An open list of choices as buttons, grouped under headings, with the kit's
 * filter bar above it: typing narrows it to the choices whose words, or whose
 * group's heading, contain what was typed. The list scrolls inside a capped
 * height. Useful for letting the operator read every choice in the open,
 * from several sources, and still find one fast. Used by the Flight Plan's
 * Add step, whose groups are core's steps, the waits and each Uplink's steps.
 *
 * A group that runs past `maxLines` lines ends its last line in a "Show N
 * more" button, which opens the rest in place.
 *
 * Its filter is the one {@link FilterList} uses, so toggle terms come
 * through the same `filters` contribution segment.
 *
 * @category FilterList
 */
export function GroupedFilterList({
  groups,
  label,
  labelHidden = false,
  placeholder = "Filter...",
  maxHeight = "14rem",
  maxLines = 4,
  emptyLabel = "Nothing matches the filter",
  segment = "filters",
}: GroupedFilterListProps) {
  const filter = useRowFilter({ segment, label, placeholder });
  const shown = groups.flatMap((g) => {
    const items = g.items.filter((item) =>
      filter.matches(
        `${g.label} ${item.label} ${item.tags?.join(" ") ?? ""} ${item.searchText ?? ""}`,
      ),
    );
    return items.length > 0 ? [{ ...g, items }] : [];
  });
  return (
    <GroupedFilterList__Root data-label-hidden={labelHidden ? "" : undefined}>
      <FilterRegion filter={filter}>
        <ScrollArea framed maxHeight={maxHeight} aria-label={label}>
          <GroupedFilterList__Groups gap="related-compact">
            {shown.length === 0 ? (
              <EmptyState>{emptyLabel}</EmptyState>
            ) : (
              shown.map((g) => (
                <Stack key={g.id} gap="related-dense">
                  <Text size="xs" level="muted">
                    {g.label}
                  </Text>
                  <CappedRun
                    items={g.items}
                    maxLines={maxLines}
                    unbounded={filter.active}
                  />
                </Stack>
              ))
            )}
          </GroupedFilterList__Groups>
        </ScrollArea>
      </FilterRegion>
    </GroupedFilterList__Root>
  );
}

/* With labelHidden, the filter box's label leaves the layout but stays its accessible name. The list itself holds no label element, so only the filter box's is hidden. */
const GroupedFilterList__Root = styled.div`
  &[data-label-hidden] label {
    ${visuallyHiddenRules}
  }
`;

/* Keeps the first heading and the last line of buttons off the frame's border, which the scroll area insets at its sides alone. */
const GroupedFilterList__Groups = styled(Stack)`
  padding-block: var(--gap-related-compact);
`;

/** One group's buttons, cut to `maxLines` lines as they wrap with the last line ending in a "Show N more" button. */
function CappedRun({
  items,
  maxLines,
  unbounded,
}: {
  items: readonly FilterGroupItem[];
  maxLines: number;
  unbounded: boolean;
}) {
  /* How many items fit above the button, or `undefined` while every item is drawn to be measured. */
  const [limit, setLimit] = useState<number | undefined>(undefined);
  const [expanded, setExpanded] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const run = useRef<HTMLSpanElement>(null);
  const focusAt = useRef<number | undefined>(undefined);
  const open = expanded || unbounded;
  const shown = open || limit === undefined ? items : items.slice(0, limit);
  const hidden = items.length - shown.length;
  const key = items.map((i) => i.id).join("\u0000");
  const seen = useRef(key);

  useLayoutEffect(() => {
    if (seen.current !== key) {
      seen.current = key;
      if (limit !== undefined) {
        setLimit(undefined);
        return;
      }
    }
    const el = run.current;
    /* A list that is not laid out, such as one in a hidden tab, has nothing to measure. */
    if (open || !el || !box.current?.clientWidth) return;
    const kids = Array.from(el.children) as HTMLElement[];
    const tops = [...new Set(kids.map((k) => k.offsetTop))].sort(
      (a, b) => a - b,
    );
    if (tops.length <= maxLines) return;
    if (limit === undefined) {
      const lastLine = tops[maxLines - 1] ?? 0;
      const inLines = kids.filter((k) => k.offsetTop <= lastLine).length;
      setLimit(Math.max(1, inLines - 1));
    } else {
      setLimit(Math.max(0, limit - 1));
    }
  });

  useLayoutEffect(() => {
    const el = box.current;
    if (open || !el || typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === 0 || el.clientWidth === width) return;
      width = el.clientWidth;
      setLimit(undefined);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [open]);

  useLayoutEffect(() => {
    if (!expanded || focusAt.current === undefined) return;
    const target = run.current?.children[focusAt.current];
    focusAt.current = undefined;
    if (target instanceof HTMLElement) target.focus();
  }, [expanded]);

  return (
    <div ref={box}>
      <Inline gap="related-dense" wrap>
        <span ref={run} style={{ display: "contents" }}>
          {shown.map((item) => (
            <Button key={item.id} variant="ghost" onClick={item.onSelect}>
              {item.tags && item.tags.length > 0 ? (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "var(--gap-glyph)",
                  }}
                >
                  {item.label}
                  {item.tags.map((tag) => (
                    <Tag key={tag} label={tag} />
                  ))}
                </span>
              ) : (
                item.label
              )}
            </Button>
          ))}
          {hidden > 0 ? (
            <Button
              variant="ghost"
              onClick={() => {
                focusAt.current = shown.length;
                setExpanded(true);
              }}
            >
              {`Show ${hidden} more`}
            </Button>
          ) : null}
        </span>
      </Inline>
    </div>
  );
}
