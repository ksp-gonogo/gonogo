import type { ComponentProps } from "@ksp-gonogo/core";
import {
  registerComponent,
  safeRandomUuid,
  useTelemetry,
} from "@ksp-gonogo/core";
import type { CommsLink } from "@ksp-gonogo/sitrep-sdk";
import { observedValue } from "@ksp-gonogo/sitrep-sdk";
import { useLatestValue } from "@ksp-gonogo/sitrep-sdk/spine";
import { Badge, EmptyState, Panel, Section, Text } from "@ksp-gonogo/ui-kit";
import { useEffect, useState } from "react";
import { StationNameEditor, useStationNameOptional } from "../stationIdentity";
import { CommcastComposeView } from "./CommcastComposeView";
import { type CommcastConfig, CommcastConfigForm } from "./CommcastConfigForm";
import {
  CommcastProvider,
  useAddressBook,
  useCommcastLog,
  useCommcastNow,
  useLocalParticipant,
  useMyVantage,
  useRecipients,
  useSeparationMatrix,
} from "./CommcastContext";
import { CommcastInboxView } from "./CommcastInboxView";
import { CommcastThreadView } from "./CommcastThreadView";
import { Commcast__Frame, Commcast__Identity } from "./commcastStyles";
import { groupWith } from "./groups";
import { RadioInboundRail } from "./radio/RadioInboundRail";
import { RadioIndicator } from "./radio/RadioIndicator";
import { useRadio } from "./radio/useRadio";
import { groupSeparation, type Separation, separationsTo } from "./reveal";
import { threadFor, threadsOf } from "./threads";
import type { RecipientId } from "./types";
import { useCommcastFeed } from "./useCommcastFeed";
import { useDetectedTransmissions } from "./useDetectedTransmissions";
import { useDroppedCount } from "./useDroppedCount";
import { useMessageChime } from "./useMessageChime";

/** Which of the widget's screens the operator is on: each group is its own thread, and only its members hold it. */
type CommcastView =
  | { kind: "inbox" }
  /** Choosing who to open a group with. */
  | { kind: "compose" }
  /** Inside one group's thread; `with` names its other members where the group itself has not reached here. */
  | { kind: "thread"; groupId: string; with: readonly RecipientId[] }
  /** Choosing who to add to a group this vantage is in. */
  | { kind: "add"; groupId: string; with: readonly RecipientId[] };

function CommcastComponent({
  config,
}: Readonly<ComponentProps<CommcastConfig>>) {
  const log = useCommcastLog();
  const named = useStationNameOptional();
  const me = useMyVantage();
  const utNow = useCommcastNow();
  const pairs = useSeparationMatrix();
  const local = useLocalParticipant();
  const recipients = useRecipients(me);
  const [view, setView] = useState<CommcastView>({ kind: "inbox" });
  const feed = useCommcastFeed(log, me);
  const dropped = useDroppedCount(log);
  const openGroupId = view.kind === "thread" ? view.groupId : null;
  const landedCount = feed.log.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `landedCount` is the trigger: a message landing while the thread is open is read as it lands.
  useEffect(() => {
    if (log && openGroupId !== null) log.markRead(openGroupId);
  }, [log, openGroupId, landedCount]);
  // The book names every address, this vantage's own included, so no address reaches the screen as itself.
  const book = useAddressBook();
  const nameFor = book.nameFor;
  const threads = threadsOf(feed, me, nameFor);
  const unread = threads.reduce((total, t) => total + t.unread, 0);
  useMessageChime(
    feed.log,
    () => log?.snapshot().inbox.map((m) => m.id) ?? [],
    config?.chime !== false,
  );
  /*
   * The craft-to-ground path, standing in for a pair the separation matrix
   * has not reached. Observed only: this number is frozen into a message
   * record that is later read back as what the link WAS.
   */
  const pathReading = observedValue(useTelemetry("comms.delay"));
  // Nothing observed yet is unknown, which is not the same as a path that is not there.
  const pathHome =
    pathReading === undefined
      ? undefined
      : (pathReading.oneWaySeconds?.magnitude ?? null);
  /*
   * A confirmed loss of line of sight, and only that: no link data yet reads
   * as connected. Read ungated because `comms.link` already reveals at the
   * light-time horizon, and a second gate would hold a lost link another
   * light-time.
   */
  const noSignal = useLatestValue<CommsLink>("comms.link")?.connected === false;

  const inGroup = view.kind === "thread" || view.kind === "add" ? view : null;
  const groupId = inGroup?.groupId ?? null;
  const members: readonly RecipientId[] = inGroup
    ? (feed.groups.get(inGroup.groupId) ?? withMe(me.vantageId, inGroup.with))
    : [];
  const separation = groupSeparation(me.vantageId, members, pathHome, pairs);
  const separationSeconds = secondsOf(separation);
  const separations = separationsTo(me.vantageId, members, pathHome, pairs);
  // On the widget, not in a thread, so it hears every group; the group and separation are only for transmitting.
  const radio = useRadio({
    log,
    me,
    local,
    groupId,
    members,
    separationSeconds,
  });
  const openThread = (id: string, fallback: readonly RecipientId[]) =>
    setView({ kind: "thread", groupId: id, with: fallback });
  const detected = useDetectedTransmissions(log?.screenKey, (id) =>
    feed.groups.has(id),
  );
  // In every view's bar, because the transmission may be on a conversation that is not on screen.
  const indicator = (
    <RadioIndicator
      live={radio.reception.live}
      detected={detected}
      nameFor={nameFor}
      onOpen={(light) => openThread(light.threadKey, light.with)}
    />
  );

  /*
   * Opening a group and adding to one are the same change, sent like any
   * message so it reaches each member one light-time from here. It is the only
   * edit a group takes.
   */
  const changeMembers = (
    id: string,
    everyone: readonly RecipientId[],
    added: readonly RecipientId[],
  ) => {
    if (!log || me.vantageId === undefined || utNow === undefined) return;
    log.send(
      {
        stationKey: local.stationKey,
        name: local.name,
        seat: local.seat,
        vantageId: me.vantageId,
      },
      {
        kind: "members",
        groupId: id,
        to: everyone,
        members: everyone,
        added,
        sentUt: utNow,
        separations: separationsTo(me.vantageId, everyone, pathHome, pairs),
      },
    );
  };
  // Choosing the same people again reopens their group rather than starting a second thread with them.
  const openGroup = (picked: readonly RecipientId[]) => {
    const everyone = withMe(me.vantageId, picked);
    const held = groupWith(feed.groups, everyone);
    if (held !== undefined) {
      openThread(held, picked);
      return;
    }
    const id = safeRandomUuid();
    changeMembers(id, everyone, picked);
    openThread(id, picked);
  };
  const canChange = me.vantageId !== undefined && utNow !== undefined;

  if (!log) {
    return (
      <Panel
        panelTitle="Commcast"
        sections={<EmptyState layout="fill">No log yet</EmptyState>}
      />
    );
  }

  const identity = (
    <Commcast__Identity>
      {/* The editor needs an identity provider; without one the seat's name is shown flat. */}
      {named === undefined ? (
        <Text size="xs">{local.name}</Text>
      ) : (
        <StationNameEditor compact shownAs={local.name} />
      )}
    </Commcast__Identity>
  );

  const body = (
    // `fill`, because the log is the tile.
    <Section fill>
      <RadioInboundRail
        live={radio.reception.live}
        me={me.vantageId}
        fallbackSeconds={pathHome}
        pairs={pairs}
        nameFor={nameFor}
      />
      {/* Every view in one frame with the same geometry, so switching view never resizes the tile. */}
      <Commcast__Frame>
        {view.kind === "inbox" && (
          <CommcastInboxView
            threads={threads}
            dropped={dropped}
            book={book}
            canCompose={recipients.length > 0}
            radio={radio}
            indicator={indicator}
            onOpen={(thread) => openThread(thread.key, thread.with)}
            onCompose={() => setView({ kind: "compose" })}
          />
        )}
        {view.kind === "compose" && (
          <CommcastComposeView
            title="New message"
            commitLabel="Open"
            recipients={recipients}
            activeId={book.activeId}
            ready={canChange}
            indicator={indicator}
            onBack={() => setView({ kind: "inbox" })}
            onCommit={openGroup}
          />
        )}
        {view.kind === "add" && (
          <CommcastComposeView
            title="Add to group"
            backLabel="Thread"
            commitLabel="Add"
            recipients={recipients.filter((r) => !members.includes(r.id))}
            activeId={book.activeId}
            ready={canChange}
            indicator={indicator}
            onBack={() => openThread(view.groupId, view.with)}
            onCommit={(picked) => {
              changeMembers(
                view.groupId,
                [...members, ...picked].sort(),
                picked,
              );
              openThread(view.groupId, [...view.with, ...picked]);
            }}
          />
        )}
        {view.kind === "thread" && (
          <CommcastThreadView
            thread={threadFor(
              threads,
              view.groupId,
              view.with,
              feed.groups,
              me,
            )}
            me={me}
            utNow={utNow}
            log={log}
            noSignal={noSignal}
            book={book}
            local={local}
            radio={radio}
            indicator={indicator}
            separation={separation}
            separationSeconds={separationSeconds}
            separations={separations}
            members={members}
            onAdd={
              recipients.some((r) => !members.includes(r.id))
                ? () =>
                    setView({
                      kind: "add",
                      groupId: view.groupId,
                      with: view.with,
                    })
                : undefined
            }
            onBack={() => setView({ kind: "inbox" })}
          />
        )}
      </Commcast__Frame>
    </Section>
  );

  return (
    <Panel
      panelTitle="Commcast"
      panelAside={
        <Commcast__Identity>
          {/* Left of the identity, which is pinned to the header's end, so the count appearing moves neither it nor the title. */}
          {unread > 0 && (
            <Badge tone="info" size="sm">
              {unread} new
            </Badge>
          )}
          {identity}
        </Commcast__Identity>
      }
      sections={body}
    />
  );
}

/** A group's whole membership from the others in it, this vantage included once it knows where it is. */
function withMe(
  me: RecipientId | undefined,
  others: readonly RecipientId[],
): readonly RecipientId[] {
  return [...new Set(me === undefined ? others : [me, ...others])].sort();
}

function secondsOf(separation: Separation): number | null {
  if (separation.kind === "no-path") return null;
  if (separation.kind === "light-time") return separation.seconds;
  return 0;
}

/** Mounts its own provider so the widget works on a screen that never wired one. */
function CommcastWidget(props: Readonly<ComponentProps<CommcastConfig>>) {
  return (
    <CommcastProvider>
      <CommcastComponent {...props} />
    </CommcastProvider>
  );
}

registerComponent({
  id: "commcast",
  name: "Commcast",
  description:
    "Messages and push-to-talk radio between command centres and craft.",
  tags: ["mission-control", "comms"],
  // The bar holds one row from about 400 px, and at this height the thread shows two messages above the composer. A narrower tile wraps the bar to two rows, which is why the width is the default's.
  defaultSize: { w: 11, h: 9 },
  minSize: { w: 8, h: 9 },
  // A phone tile at half height is half of this, and still has to hold the title, the bar, two messages and the composer.
  mobileHeight: 720,
  // The inbox, composer and radio bar do not fit in half a phone's width.
  mobileWidth: "full",
  component: CommcastWidget,
  /*
   * The roster is who can be addressed and the separation how far away each
   * is; `comms.delay` is the fallback for a pair the matrix has not reached,
   * `comms.link` terminates the log, and `commcast.transmissions` lists
   * who is on the air beyond the groups this vantage is in.
   */
  channels: [
    "commandCentre.roster",
    "commandCentre.separation",
    "comms.delay",
    "comms.link",
    "commcast.transmissions",
    "vessel.identity",
  ],
  defaultConfig: { chime: true },
  configComponent: CommcastConfigForm,
  actions: [],
  pushable: false,
});

export { CommcastWidget };
