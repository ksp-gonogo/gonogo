import { Button } from "@ksp-gonogo/ui-kit";
import { useEffect, useId, useRef, useState } from "react";
import styled from "styled-components";
import type {
  HostUplinkFailure,
  UplinkFailureReport,
  UplinkLoadFailure,
} from "./loadFailures";

const COPIED_MS = 2000;

function ReportLine({ report }: Readonly<{ report: UplinkFailureReport }>) {
  const [copy, setCopy] = useState<"idle" | "copied" | "refused">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const detailsId = useId();
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copyDetails() {
    try {
      await navigator.clipboard.writeText(report.details);
      setCopy("copied");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopy("idle"), COPIED_MS);
    } catch {
      setCopy("refused");
    }
  }

  return (
    <>
      <Report>
        {report.url && (
          <ItemFix>
            {report.to === "gonogo"
              ? "Report it to Gonogo: "
              : "Report it to its author: "}
            <ReportLink href={report.url} target="_blank" rel="noreferrer">
              {report.url.replace(/^https?:\/\//i, "")}
            </ReportLink>
          </ItemFix>
        )}
        <Button type="button" onClick={() => void copyDetails()}>
          {copy === "copied" ? "Copied" : "Copy details"}
        </Button>
      </Report>
      {copy === "refused" && (
        <>
          <ItemFix as="label" htmlFor={detailsId}>
            Details
          </ItemFix>
          <Details
            id={detailsId}
            readOnly
            rows={3}
            value={report.details}
            onFocus={(e) => e.currentTarget.select()}
          />
        </>
      )}
    </>
  );
}

type Props =
  | Readonly<{ audience: "main"; failures: readonly UplinkLoadFailure[] }>
  | Readonly<{
      audience: "station";
      failures: readonly HostUplinkFailure[];
    }>;

/**
 * The page shown in place of the dashboard while an installed Uplink stops
 * Gonogo starting, naming each Uplink with why and the one thing that fixes it.
 * For an Uplink that stopped while the game was running it also says where to
 * report it and copies the details for the report.
 * It has no way past it. On a station it names the same Uplinks and says the
 * main screen is the one that cannot start. Used by the main screen's start gate and by the
 * station screen while its main screen is in this state.
 */
export function UplinkLoadFailureScreen(props: Props) {
  const { audience } = props;
  return (
    <Wrap
      aria-label={audience === "main" ? "Uplink problems" : "Host needs fixing"}
    >
      <Frame role="alert">
        <Title>
          {audience === "main" ? "Gonogo can't start" : "The host can't start"}
        </Title>
        <List>
          {props.audience === "main"
            ? props.failures.map((f) => (
                <Item key={f.id}>
                  <ItemName>
                    {f.name}
                    {f.name === f.id ? "" : <Id> {f.id}</Id>}
                  </ItemName>
                  <ItemWhy>{f.why}</ItemWhy>
                  {f.fix && <ItemFix>{f.fix}</ItemFix>}
                  {f.report && <ReportLine report={f.report} />}
                </Item>
              ))
            : props.failures.map((f) => (
                <Item key={f.id}>
                  <ItemName>
                    {f.name}
                    {f.name === f.id ? "" : <Id> {f.id}</Id>}
                  </ItemName>
                </Item>
              ))}
        </List>
      </Frame>
    </Wrap>
  );
}

const Wrap = styled.main`
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--gutter-screen);
  background: var(--color-surface-app);
  color: var(--color-text-primary);
`;

const Frame = styled.section`
  width: 100%;
  max-width: 40rem;
  display: flex;
  flex-direction: column;
  gap: var(--gap-related-comfortable);
  padding: var(--inset-surface-standalone);
  background: var(--color-surface-sunken);
  border: var(--border-width-hairline) solid var(--color-nogo-status);
  border-radius: var(--radius-regular);
`;

const Title = styled.h1`
  margin: 0;
  font-size: var(--font-size-lg);
`;

const List = styled.ul`
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--gap-related-comfortable);
`;

const Item = styled.li`
  display: flex;
  flex-direction: column;
  gap: var(--gap-caption);
  padding: var(--inset-surface-standalone);
  background: var(--color-surface-raised);
  border-radius: var(--radius-regular);
`;

const ItemName = styled.span`
  font-weight: var(--font-weight-semibold);
  overflow-wrap: anywhere;
`;

const Id = styled.span`
  color: var(--color-text-muted);
  font-weight: 400;
  font-size: var(--font-size-sm);
`;

const ItemFix = styled.span`
  color: var(--color-text-muted);
  font-size: var(--font-size-base);
  overflow-wrap: anywhere;
`;

const ItemWhy = styled.span`
  font-size: var(--font-size-base);
  overflow-wrap: anywhere;
`;

const Report = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--gap-related-comfortable);
`;

const ReportLink = styled.a`
  color: var(--color-text-primary);
  text-decoration: underline;
  overflow-wrap: anywhere;

  &:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }
`;

const Details = styled.textarea`
  display: block;
  width: 100%;
  font: inherit;
`;
