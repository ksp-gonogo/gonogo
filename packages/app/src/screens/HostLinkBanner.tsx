import { BannerPill, Button } from "@ksp-gonogo/ui";

/**
 * Says the screen has not reached the host, naming which host, with the
 * control that tries again and, where the instruments can do without the host,
 * one that sets the banner aside. It is drawn in the screen's banner stack so
 * it never sits over the screen's own text.
 */
export function HostLinkBanner({
  text,
  onRetry,
  onDismiss,
}: {
  text: string;
  onRetry: () => void;
  onDismiss?: () => void;
}) {
  return (
    <BannerPill
      accent="var(--color-warn-mark)"
      anchor="stack"
      interactive
      role="status"
      actions={
        <>
          <Button onClick={onRetry}>Retry</Button>
          {onDismiss ? <Button onClick={onDismiss}>Dismiss</Button> : null}
        </>
      }
    >
      <span>{text}</span>
    </BannerPill>
  );
}
