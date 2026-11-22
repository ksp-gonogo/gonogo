// styleguide-emdash.test.ts allows the em dash here and nowhere else.
/**
 * The null token, the dash that means "no value to show": nothing has arrived
 * yet, or the game confirmed there is none. It does not say which, so a widget
 * that has to tell them apart reads the reading's `state` and says so in
 * words. Useful for showing the operator an empty figure wherever only a string
 * fits: a formatter's return value, a template fallback, an attribute value.
 * Used by the tape and the band instruments, and by the Uplink page generator
 * for a table cell with nothing in it. For a bare JSX node use `NullValue`.
 * It is also published as `@ksp-gonogo/ui-kit/null-display`, a module with no
 * imports, so a Node process can read it where the root barrel cannot load.
 *
 * @category Unit
 */
export const NULL_DISPLAY = "—";
