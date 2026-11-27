import { createContext } from "react";

/**
 * The element a floating layer portals into: a modal dialog's own layer while
 * one is open around it, or null for the document body. A layer portalled to
 * the body sits on the dropdown rung, under every open dialog, so a menu
 * opened from inside a dialog has to join that dialog's layer instead.
 */
export const FloatingHostContext = createContext<HTMLElement | null>(null);
