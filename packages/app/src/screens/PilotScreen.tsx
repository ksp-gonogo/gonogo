import { logger } from "@ksp-gonogo/logger";
import { BannerStackScope, StationConnectView } from "@ksp-gonogo/ui";
import { useEffect, useRef, useState } from "react";
import { pageCounter } from "../analytics/pageCounts";
import { useFollowHostAnalytics } from "../analytics/useFollowHostAnalytics";
import { StationSupersededNotice } from "../components/StationSupersededNotice";
import { onlyOnChange } from "../peer/onlyOnChange";
import { PeerClientProvider } from "../peer/PeerClientContext";
import { PeerClientService } from "../peer/PeerClientService";
import { StationInfoBroadcaster } from "../peer/StationInfoBroadcaster";
import { StationApprovalNotice } from "../stationApproval/StationApprovalNotice";
import { ScopedStationIdentity, StationNameEditor } from "../stationIdentity";
import { PeerTransport } from "../telemetry/PeerTransport";
import { useStationBrokers } from "../uplinks/useStationBrokers";
import { HostLinkBanner } from "./HostLinkBanner";
import { JoinWaiting } from "./JoinWaiting";
import { MainScreen } from "./MainScreen";
import { joinPath, normaliseCode, setJoined } from "./seatChoice";

type ConnStatus = Parameters<
  Parameters<PeerClientService["onConnectionStatus"]>[0]
>[0];

/**
 * A pilot that joined the game under `code` from the join page and reads it
 * through the host. The host serves it from a mod session of its own that
 * follows the active craft (`SitrepVantageSessions`), carried over the peer
 * link by `PeerTransport`. The same link carries the shared thread and the
 * roster.
 *
 * Until the host first approves it the page waits on the join view. After
 * that the link is not a gate on the page: a pilot is flying either way, and
 * losing mission control is a thing that happens to a spacecraft rather than
 * a reason to stop rendering the instruments.
 */
export function PilotScreen({ code }: { code: string }) {
  const [client] = useState(
    () => new PeerClientService({ seat: "pilot", fliesOwnRun: true }),
  );
  const [status, setStatus] = useState<ConnStatus>("idle");
  const [hostNotFound, setHostNotFound] = useState(false);
  const [brokerUnreachable, setBrokerUnreachable] = useState(false);
  const [brokerClosed, setBrokerClosed] = useState(false);
  const [hostChannelFailed, setHostChannelFailed] = useState(false);
  const [everConnected, setEverConnected] = useState(false);
  const [approval, setApproval] = useState(() => client.getApproval());
  const [everApproved, setEverApproved] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [hostInput, setHostInput] = useState(code);
  const unsubs = useRef<Array<() => void>>([]);

  useEffect(() => {
    document.title = "gonogo - Pilot";
  }, []);

  useEffect(() => {
    logger.setIdentity({ role: "pilot" });
  }, []);

  useEffect(() => {
    setApproval(client.getApproval());
    return client.onApprovalChange((next) => {
      setApproval(next);
      if (next === "approved") setEverApproved(true);
    });
  }, [client]);

  useFollowHostAnalytics(client);
  useStationBrokers(client);

  const connect = () => {
    setDismissed(false);
    for (const u of unsubs.current) u();
    unsubs.current = [];
    // The client repeats both reports on every retry while the host stays away.
    const showNotFound = onlyOnChange(setHostNotFound);
    const showStatus = onlyOnChange(setStatus);
    showNotFound(false);
    unsubs.current.push(
      client.onConnectionStatus((s) => {
        showStatus(s);
        if (s === "connected") {
          showNotFound(false);
          setEverConnected(true);
          pageCounter().event("pilot-joined");
        }
      }),
      client.onHostUnavailable(() => showNotFound(true)),
      client.onBrokerReachable((reachable) => setBrokerUnreachable(!reachable)),
      client.onBrokerClosed(setBrokerClosed),
      client.onHostChannelFailed(setHostChannelFailed),
    );
    client.connect(code);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-only; re-running would restart the connection on every render
  useEffect(() => {
    connect();
    return () => {
      for (const u of unsubs.current) u();
      unsubs.current = [];
      /*
       * The CONNECTION as well as the listeners: dropping the callbacks leaves
       * a live peer holding a data channel nobody reads, and the host goes on
       * counting it. A remount then leaves the host with two connections to
       * one pilot and it sends everything twice, which the text log hides (a
       * message is deduped on its id) and the radio does not: a chunk has no
       * id and the far end decodes both copies, so the operator hears a
       * stutter.
       */
      client.disconnect();
    };
  }, []);

  const [relayedTransport] = useState(() => new PeerTransport(client));

  const connected = status === "connected";
  const failed =
    hostNotFound || brokerUnreachable || brokerClosed || hostChannelFailed;

  if (!everApproved) {
    if (failed && !everConnected) {
      return (
        <ScopedStationIdentity defaultName="Pilot" seat="pilot">
          <StationConnectView
            hostInput={hostInput}
            connStatus={status}
            hostNotFound={hostNotFound}
            brokerUnreachable={brokerUnreachable}
            brokerClosed={brokerClosed}
            hostChannelFailed={hostChannelFailed}
            everConnected={everConnected}
            onHostInputChange={setHostInput}
            onConnect={(next) => {
              const typed = normaliseCode(next);
              if (typed && typed !== code) {
                setJoined(null);
                globalThis.location.assign(joinPath(typed));
                return;
              }
              connect();
            }}
            onDownloadLogs={() => logger.exportLogs()}
            nameEditor={<StationNameEditor />}
          />
        </ScopedStationIdentity>
      );
    }
    return (
      <ScopedStationIdentity defaultName="Pilot" seat="pilot">
        <StationInfoBroadcaster client={client} seat="pilot" />
        <StationSupersededNotice client={client} />
        <JoinWaiting
          code={code}
          phase={
            approval === "refused"
              ? "refused"
              : connected && approval === "pending"
                ? "pending"
                : "reaching"
          }
          onAskAgain={() => client.askAgain()}
        />
      </ScopedStationIdentity>
    );
  }

  return (
    <ScopedStationIdentity defaultName="Pilot" seat="pilot">
      <PeerClientProvider client={client}>
        {/*
         * Tells the host a PILOT is on the link, not another mission-control
         * screen. Nothing else can say it: the seat is known only to the peer
         * sitting at it, which is why `StationInfoBroadcaster` takes it as a
         * prop rather than inferring it.
         */}
        <StationInfoBroadcaster client={client} seat="pilot" />
        <BannerStackScope>
          <StationSupersededNotice client={client} />
          <StationApprovalNotice client={client} />
          {!connected && !dismissed && (
            <HostLinkBanner
              text={
                hostNotFound
                  ? `No host answering on ${code}`
                  : `Reaching the host (${code}): ${status}`
              }
              onRetry={connect}
              onDismiss={() => setDismissed(true)}
            />
          )}
          <MainScreen
            screen="pilot"
            hosting={false}
            hostLink={client}
            transport={relayedTransport}
            inviteCode={code}
          />
        </BannerStackScope>
      </PeerClientProvider>
    </ScopedStationIdentity>
  );
}
