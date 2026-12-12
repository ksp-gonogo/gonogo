import type { ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import styled from "styled-components";
import { Button, IconButton } from "./Button";
import { DelayRailProvider } from "./CommandDelay/DelayRailContext";
import { FLOATING_LAYER_ATTRIBUTE, FloatingHostContext } from "./floatingHost";
import { FOCUS_RESTORE_ATTRIBUTE } from "./focusRestore";
import { CloseIcon } from "./Icons";
import { ModalChromeContext, type ModalChromeValue } from "./ModalSaveBar";
import { ScrollArea } from "./Panel";
import { titleText } from "./titleText";

interface ModalEntry {
  id: string;
  title?: string;
  titleAdornment?: ReactNode;
  headerActions?: ReactNode;
  "aria-label"?: string;
  width?: string;
  expanded?: boolean;
  content: ReactNode;
}

/**
 * The title, accessible name and width of a modal dialog. Useful for labelling
 * a form or detail view the operator opens over the dashboard. Taken by the
 * `open` function that {@link useModal} returns, beside the content.
 *
 * @category Modal
 */
export interface ModalOpenOptions {
  /** The dialog's visible heading, which also names it for assistive technology. Without one, give `aria-label`. */
  title?: string;
  /** Drawn beside the `title`, outside the name it gives the dialog. Ignored without a `title`. */
  titleAdornment?: ReactNode;
  /** Controls drawn in the header's row of buttons, beside Close. They do not take the focus when the dialog opens. */
  headerActions?: ReactNode;
  /** Names a dialog that has no visible `title`. Ignored when `title` is given. */
  "aria-label"?: string;
  /** CSS length for the dialog max-width. Defaults to 560px. Ignored when `expanded`. */
  width?: string;
  /** Fills the window apart from a small margin, so a content that needs room (a chart, a map, an editor) has it. */
  expanded?: boolean;
}

/**
 * The functions that open and close modal dialogs. Useful for showing the
 * operator a form or detail view over the dashboard. Returned by
 * {@link useModal}.
 *
 * @category Modal
 */
export interface ModalContextValue {
  /** Opens a dialog showing `content` on top of any already open, and returns its id. */
  open: (content: ReactNode, options?: ModalOpenOptions) => string;
  /** Closes the dialog with this id, whether or not it is on top. Does nothing for an id already closed. */
  close: (id: string) => void;
}

const ModalContext = createContext<ModalContextValue | null>(null);

/** The id `open()` hands back is only ever compared against this module's own stack, so a counter is sufficient. */
let modalSeq = 0;

/**
 * Holds the stack of open modal dialogs and renders them into `document.body`.
 * Useful for showing the operator forms and detail views over the dashboard.
 * The dashboard mounts one at its root, so a widget on the dashboard calls
 * {@link useModal} without mounting its own. Anywhere else, such as a test that
 * renders a widget with a config form, wrap the tree in one: `useModal` needs
 * it above it.
 *
 * Each dialog has a title bar with a close button, a scrolling body, and an
 * optional sticky footer set with {@link useModalSaveBar} or
 * {@link useModalChrome}. Escape, the close button and a click on the backdrop
 * close only the topmost dialog; when its content has reported unsaved
 * changes, they show a "Discard unsaved changes?" prompt instead. Focus is
 * trapped inside the dialog and returns to the opener when it closes.
 *
 * @category Modal
 * @categoryDescription Modal
 * Dialogs over the dashboard. A widget's settings form is one: it saves its
 * settings through the dialog's save bar (`useModalSaveBar`), and the dialog
 * asks before discarding edits that were not saved. This page covers opening a
 * dialog, the save bar and footer, and telling whether the content has unsaved
 * changes.
 */
export function ModalProvider({ children }: Readonly<{ children: ReactNode }>) {
  const [modals, setModals] = useState<ModalEntry[]>([]);

  const open = useCallback(
    (content: ReactNode, options?: ModalOpenOptions): string => {
      const id = `modal-${++modalSeq}`;
      setModals((prev) => [
        ...prev,
        {
          id,
          title: options?.title,
          titleAdornment: options?.titleAdornment,
          headerActions: options?.headerActions,
          "aria-label": options?.["aria-label"],
          width: options?.width,
          expanded: options?.expanded,
          content,
        },
      ]);
      return id;
    },
    [],
  );

  const close = useCallback((id: string) => {
    setModals((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const value = useMemo(() => ({ open, close }), [open, close]);

  return (
    <ModalContext.Provider value={value}>
      {children}
      {modals.map((m, i) => (
        <ModalDialog
          key={m.id}
          entry={m}
          isTop={i === modals.length - 1}
          onClose={() => close(m.id)}
        />
      ))}
    </ModalContext.Provider>
  );
}

/**
 * The functions to open and close modal dialogs, for showing the operator a
 * form or a detail view over the dashboard. Used by the settings button and
 * the alarms button. `open(content, options)` pushes a dialog
 * showing `content` and returns its id; `options` takes a `title`, an
 * `aria-label` for a dialog with no visible title, and a CSS `width` for the
 * dialog's max-width (560px by default). `close(id)` removes that dialog.
 * Throws when called outside a {@link ModalProvider}.
 *
 * @example
 * ```tsx
 * const { open } = useModal();
 * <Button onClick={() => open(<FlightDetails />, { title: "Flight History" })}>
 *   History
 * </Button>
 * ```
 *
 * @category Modal
 */
export function useModal(): ModalContextValue {
  const ctx = useContext(ModalContext);
  if (!ctx) throw new Error("useModal must be used inside <ModalProvider>");
  return ctx;
}

interface ModalDialogProps {
  entry: ModalEntry;
  /** Only the topmost of a stack answers the keyboard. */
  isTop: boolean;
  onClose: () => void;
}

const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function ModalDialog({ entry, isTop, onClose }: Readonly<ModalDialogProps>) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const isTopRef = useRef(isTop);
  isTopRef.current = isTop;

  // Focus goes back to whatever opened the dialog once it closes.
  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    return () => {
      if (!opener?.isConnected) return;
      // A tooltip on the opener reads this attribute and stays shut: the focus is handed back, not moved there by the operator.
      document.documentElement.setAttribute(FOCUS_RESTORE_ATTRIBUTE, "");
      try {
        opener.focus();
      } finally {
        document.documentElement.removeAttribute(FOCUS_RESTORE_ATTRIBUTE);
      }
    };
  }, []);
  const titleId = useId();
  // Dismiss only when both press and release land on the backdrop, so a text selection dragged out of the dialog does not close it.
  const downOnBackdropRef = useRef(false);

  // Footer and dirty state registered by content via useModalChrome.
  const [footer, setFooter] = useState<ReactNode>(null);
  const [dirty, setDirty] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const confirmingRef = useRef(confirming);
  confirmingRef.current = confirming;

  const chrome = useMemo<ModalChromeValue>(() => ({ setFooter, setDirty }), []);

  // Every close path funnels here, so unsaved changes show the discard confirmation instead.
  const requestClose = useCallback(() => {
    if (dirtyRef.current) {
      setConfirming(true);
      return;
    }
    onClose();
  }, [onClose]);

  // While the discard confirmation is open, Escape cancels it rather than closing the modal.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || !isTopRef.current) return;
      if (confirmingRef.current) {
        e.stopPropagation();
        setConfirming(false);
        return;
      }
      requestClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [requestClose]);

  // Move focus into the confirmation when it appears.
  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);

  /*
   * Trap focus inside the dialog. The focusable set is read on every Tab, so a
   * control that renders late or becomes disabled is judged as it is now.
   */
  useEffect(() => {
    function handleTab(e: KeyboardEvent) {
      const el = dialogRef.current;
      if (e.key !== "Tab" || !isTopRef.current || !el) return;
      const focusable = el.querySelectorAll<HTMLElement>(FOCUSABLE);
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        }
        return;
      }
      if (document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    }
    document.addEventListener("keydown", handleTab);
    return () => document.removeEventListener("keydown", handleTab);
  }, []);

  /*
   * Focus enters the dialog on mount and again when the discard confirmation
   * closes. It must not follow `footer`: a form that rebuilds its footer on
   * every keystroke would otherwise pull focus out of the field being typed in.
   */
  useEffect(() => {
    if (!confirming) {
      /* Whatever sits beside the title is there for its tooltip, which opening the dialog should not pop open, and a tooltip would take the first Escape. */
      Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [],
      )
        .find(
          (element) =>
            !element.matches('[role="img"]') &&
            !element.closest("[data-modal-adornment]"),
        )
        ?.focus();
    }
  }, [confirming]);

  return (
    <>
      {createPortal(
        // Interactive, so it cannot also be role="presentation"; keyboard users close with Escape.
        <Backdrop
          ref={setLayer}
          {...{ [FLOATING_LAYER_ATTRIBUTE]: "" }}
          onMouseDown={(e) => {
            downOnBackdropRef.current = e.target === e.currentTarget;
          }}
          onMouseUp={(e) => {
            // Through requestClose, so the dirty guard can intercept.
            if (downOnBackdropRef.current && e.target === e.currentTarget) {
              requestClose();
            }
            downOnBackdropRef.current = false;
          }}
        >
          <Dialog
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={entry.title ? titleId : undefined}
            aria-label={entry.title ? undefined : entry["aria-label"]}
            $width={entry.width}
            $expanded={entry.expanded}
          >
            <DialogHeader>
              {entry.title && (
                <DialogTitleRow>
                  <DialogTitle id={titleId}>{entry.title}</DialogTitle>
                  {entry.titleAdornment && (
                    <TitleAdornment data-modal-adornment>
                      {entry.titleAdornment}
                    </TitleAdornment>
                  )}
                </DialogTitleRow>
              )}
              <HeaderButtons>
                {entry.headerActions && (
                  <span data-modal-adornment>{entry.headerActions}</span>
                )}
                {/* Takes focus when the dialog opens, so a tip of its own would take the first Escape; the empty data-tooltip tells the button to draw none. */}
                <IconButton
                  onClick={requestClose}
                  aria-label="Close"
                  data-tooltip=""
                >
                  <CloseIcon size={16} />
                </IconButton>
              </HeaderButtons>
            </DialogHeader>
            <DialogBody>
              {/* Content opened here sits outside every widget tile, so it needs its own command rail */}
              <DelayRailProvider>
                <ModalChromeContext.Provider value={chrome}>
                  <FloatingHostContext.Provider value={layer}>
                    {entry.content}
                  </FloatingHostContext.Provider>
                </ModalChromeContext.Provider>
              </DelayRailProvider>
            </DialogBody>
            {footer && !confirming && <DialogFooter>{footer}</DialogFooter>}
            {confirming && (
              <DialogFooter
                role="alertdialog"
                aria-label="Discard unsaved changes?"
              >
                <DiscardPrompt>Discard unsaved changes?</DiscardPrompt>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => setConfirming(false)}
                >
                  Keep editing
                </Button>
                <Button
                  variant="primary"
                  ref={confirmRef}
                  type="button"
                  onClick={() => {
                    setConfirming(false);
                    onClose();
                  }}
                >
                  Discard
                </Button>
              </DialogFooter>
            )}
          </Dialog>
        </Backdrop>,
        document.body,
      )}
    </>
  );
}

const Backdrop = styled.div`
  position: fixed;
  inset: 0;
  background: color-mix(in srgb, var(--color-shadow) 72%, transparent);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-modal);
`;

const Dialog = styled.div<{ $width?: string; $expanded?: boolean }>`
  background: var(--color-surface-panel);
  border: var(--border-width-hairline) solid var(--color-border-strong);
  border-radius: var(--radius-floating);
  min-width: min(320px, 100vw - 16px);
  max-width: ${({ $width }) => $width ?? "560px"};
  width: 90vw;
  /* The dvh line is the visible viewport on a phone, where vh is the height with the browser bars away. */
  max-height: 80vh;
  max-height: 80dvh;
  display: flex;
  flex-direction: column;
  box-shadow: var(--shadow-modal);
  ${({ $expanded }) =>
    $expanded
      ? `
    width: calc(100vw - 48px);
    max-width: none;
    height: calc(100vh - 48px);
    height: calc(100dvh - 48px);
    max-height: none;
  `
      : ""}
`;

const DialogHeader = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--inset-modal-bar);
  border-bottom: var(--border-width-hairline) solid var(--color-border-subtle);
  flex-shrink: 0;
`;

const HeaderButtons = styled.div`
  display: flex;
  margin-inline-start: auto;
  align-items: center;
  gap: var(--gap-related);
  flex-shrink: 0;
`;

const DialogTitleRow = styled.div`
  display: flex;
  align-items: center;
  gap: var(--gap-related);
  min-width: 0;
`;

const TitleAdornment = styled.span`
  display: inline-flex;
  align-items: center;
`;

const DialogTitle = styled.h2`
  margin: 0;
  ${titleText}
`;

const DialogBody = styled(ScrollArea)`
  margin-inline: 0;

  [data-scroll-area-inner] {
    padding: var(--inset-modal-body);
    /* A tab strip or table inside reaches the dialog's edges, not just the body's content column. */
    --bleed-inline: var(--inset-modal-body);
    -webkit-overflow-scrolling: touch;
  }

  /* Content that asks for a minimum width (a form row, a table) must not push the body wider than a phone: it wraps or scrolls inside the dialog instead of scrolling the whole body sideways. */
  [data-scroll-area-inner] > * {
    min-width: 0;
  }
`;

/* Sticky action region. Lives outside DialogBody so it never scrolls away. */
const DialogFooter = styled.div`
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--gap-control-row);
  padding: var(--inset-modal-bar);
  border-top: var(--border-width-hairline) solid var(--color-border-subtle);
  flex-shrink: 0;
`;

const DiscardPrompt = styled.span`
  margin-right: auto;
  font-size: var(--font-size-compact);
  color: var(--color-text-primary);
`;
