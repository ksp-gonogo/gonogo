/**
 * The propagation provider's path source, or `undefined` while none is set,
 * which means the provider's answers are not known.
 *
 * The one place this panel names where the source comes from, so every read of
 * it follows when the source moves.
 */
export { usePathSource } from "@ksp-gonogo/sitrep-client";
