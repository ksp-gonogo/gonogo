import { useEffect, useId, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import {
  ComboboxListbox,
  type ComboboxOption,
  filterComboboxOptions,
  flattenComboboxGroups,
  groupComboboxOptions,
  moveComboboxActiveIndex,
} from "./Combobox";
import { Field, FieldHint, FieldLabel, Input } from "./Form";
import { Text } from "./Text";

/**
 * Props for {@link SuggestField}.
 *
 * @category Form
 */
export interface SuggestFieldProps {
  /** Shown above the field and tied to it, so the field is never unlabelled. */
  label: string;
  /** The text now in the field. */
  value: string;
  /** Called with the whole new text on every edit, and with an option's key when one is picked. */
  onChange: (next: string) => void;
  /** The values offered, listed under their `group` headings and narrowed to those matching what is typed. */
  suggestions: readonly ComboboxOption[];
  /** The message saying why the current text is refused, shown under the field; setting it marks the field invalid. */
  invalid?: string;
  /** Shown faint in the empty field. */
  placeholder?: string;
}

/**
 * A single line of free text with a list of values to pick from beneath it,
 * narrowed as the operator types. Any text is kept, listed or not. Useful
 * where the usual values are known, such as the bodies and craft a plan can
 * name, but another is allowed. Used by the Flight Plan's step editor.
 *
 * The list opens on focus or Arrow Down, Enter picks the highlighted value,
 * and Escape or leaving the field closes it.
 *
 * @category Form
 */
export function SuggestField({
  label,
  value,
  onChange,
  suggestions,
  invalid,
  placeholder,
}: SuggestFieldProps) {
  const id = useId();
  const errorId = `${id}-invalid`;
  const listboxId = useId();
  const optionPrefix = useId();
  const optionId = (key: string) => `${optionPrefix}-${key}`;
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const box = useRef<HTMLDivElement>(null);

  /* Text that is already one of the values narrows nothing, so the whole list shows when the field is opened again. */
  const query = suggestions.some((s) => s.key === value) ? "" : value;
  const groups = useMemo(
    () =>
      groupComboboxOptions(filterComboboxOptions(suggestions, query), "Other"),
    [suggestions, query],
  );
  const flat = useMemo(() => flattenComboboxGroups(groups), [groups]);
  const showing = open && flat.length > 0;

  const close = () => {
    setOpen(false);
    setActiveIndex(-1);
  };
  const pick = (key: string) => {
    onChange(key);
    close();
  };

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (box.current?.contains(e.target as Node)) return;
      setOpen(false);
      setActiveIndex(-1);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === "ArrowDown") setOpen(true);
      return;
    }
    switch (e.key) {
      case "Escape":
        // The list used this Escape; an enclosing dialog must not also close on it.
        e.stopPropagation();
        close();
        break;
      case "ArrowDown":
        e.preventDefault();
        setActiveIndex((i) => moveComboboxActiveIndex(i, 1, flat.length));
        break;
      case "ArrowUp":
        e.preventDefault();
        setActiveIndex((i) => moveComboboxActiveIndex(i, -1, flat.length));
        break;
      case "Enter":
        if (activeIndex >= 0 && flat[activeIndex]) {
          e.preventDefault();
          pick(flat[activeIndex].key);
        }
        break;
    }
  };

  const active = showing && activeIndex >= 0 ? flat[activeIndex] : undefined;
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Anchor ref={box}>
        <Input
          id={id}
          type="text"
          role="combobox"
          aria-expanded={showing}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={active ? optionId(active.key) : undefined}
          aria-describedby={invalid == null ? undefined : errorId}
          aria-invalid={invalid == null ? undefined : true}
          autoComplete="off"
          value={value}
          placeholder={placeholder}
          onFocus={() => setOpen(true)}
          onBlur={close}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
            setActiveIndex(-1);
          }}
          onKeyDown={onKeyDown}
        />
        {showing && (
          <ComboboxListbox
            id={listboxId}
            groups={groups}
            flatOptions={flat}
            activeIndex={activeIndex}
            selectedKey={value}
            getOptionId={optionId}
            onHoverIndex={setActiveIndex}
            onSelectKey={pick}
            aria-label={label}
          />
        )}
      </Anchor>
      {invalid != null && (
        <FieldHint id={errorId}>
          <Text size="xs" tone="warn">
            {invalid}
          </Text>
        </FieldHint>
      )}
    </Field>
  );
}

/* The list is drawn in the field's own flow rather than over what follows, so a dialog the field sits in grows to show it instead of cutting it off. */
const Anchor = styled.div`
  position: relative;
  width: 100%;

  & > [role="listbox"] {
    position: static;
    margin-top: var(--gap-caption);
  }
`;
