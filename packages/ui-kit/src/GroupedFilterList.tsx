import type { ReactNode } from "react";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";
import { Inline } from "./Inline";
import { ScrollArea } from "./Panel";
import { Stack } from "./Stack";
import { Tag } from "./Tag";
import { Text } from "./Text";
import { FilterRegion, type TermSegment, useRowFilter } from "./useRowFilter";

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
  /** The filter box's accessible name, such as "Add step". */
  label: string;
  /** The filter box's placeholder. Defaults to "Filter...". */
  placeholder?: string;
  /** The tallest the list grows before it scrolls, as a CSS length. Defaults to `14rem`. */
  maxHeight?: string;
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
 * Its filter is the one {@link FilterList} uses, so toggle terms come
 * through the same `filters` contribution segment.
 *
 * @category FilterList
 */
export function GroupedFilterList({
  groups,
  label,
  placeholder = "Filter...",
  maxHeight = "14rem",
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
    <FilterRegion filter={filter}>
      <ScrollArea framed maxHeight={maxHeight} aria-label={label}>
        <Stack gap="related-compact">
          {shown.length === 0 ? (
            <EmptyState>{emptyLabel}</EmptyState>
          ) : (
            shown.map((g) => (
              <Stack key={g.id} gap="related-dense">
                <Text size="xs" level="muted">
                  {g.label}
                </Text>
                <Inline gap="related-dense" wrap>
                  {g.items.map((item) => (
                    <Button
                      key={item.id}
                      variant="ghost"
                      onClick={item.onSelect}
                    >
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
                </Inline>
              </Stack>
            ))
          )}
        </Stack>
      </ScrollArea>
    </FilterRegion>
  );
}
