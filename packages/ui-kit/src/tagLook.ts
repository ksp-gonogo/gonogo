import { css } from "styled-components";

/* The shape and lettering Tag and FilterChip share, so the two cannot drift apart. */
export const tagLook = css`
  border-radius: var(--radius-regular);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  letter-spacing: calc(0.08em * var(--tracking-scale));
  text-transform: uppercase;
`;
