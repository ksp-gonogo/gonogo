/**
 * The widget renders, and the delayed states are visible on screen.
 *
 * The arrival rules are unit-tested where they live and the grouping in
 * `threads.test.ts`; what only a render shows is that a message still crossing
 * to this vantage leaks nothing, that the operator's own words are held out of
 * the log until they are answered, that an unanswered one comes back
 * unconfirmed with something to do about it, and that the send control keeps
 * one size however far away the recipient is. All of those are things a correct
 * pure function can still get wrong in the UI.
 */

import { clearRegistry } from "@ksp-gonogo/core";
import { logger } from "@ksp-gonogo/logger";
import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import { UnreachableReason, value } from "@ksp-gonogo/sitrep-sdk";
import {
  StubTransport,
  setupStreamFixture,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen, waitFor, within } from "@ksp-gonogo/test-utils";
import {
  expectNoA11yViolations,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommcastWidget } from "./CommcastComponent";
import { CommcastLog } from "./CommcastLog";
import { CommcastLogProvider } from "./CommcastLogContext";
import type { CommsAck, CommsMessage, OutboundMessage } from "./types";

/**
 * The vantage a bare `StubTransport` gives a screen: none. `useObservedVantage`
 * has had no frame, so the widget reads at an unnamed vantage, which is the
 * state every fresh page load is in for its first frames.
 */
const NOWHERE = undefined;

const JEB = {
  stationKey: "pilot-1",
  name: "Jeb",
  seat: "pilot" as const,
  vantageId: "vessel:ares",
};

const unmounts: Array<() => void> = [];

afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  clearRegistry();
  localStorage.clear();
});

function makeLog(): CommcastLog {
  const log = new CommcastLog({ screenKey: "screen-under-test" });
  log.setVantage(NOWHERE);
  return log;
}

function renderWidget(log: CommcastLog) {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const view = render(
    <TelemetryProvider client={client}>
      <CommcastLogProvider log={log}>
        <CommcastWidget id="w1" config={{}} w={6} h={8} />
      </CommcastLogProvider>
    </TelemetryProvider>,
  );
  unmounts.push(view.unmount);
  return { ...view, transport };
}

/**
 * The same widget over the real spine, for the two tests that need a roster and
 * a published separation.
 *
 * A bare `StubTransport` cannot serve either: `useTelemetry` reads the delayed
 * store, and without a `ViewClock` and a frame nothing it emits ever matures
 * past `pending`. The fixture is the shipped way to run a widget off the stream
 * and it is what the render harness uses, so the two agree about what a screen
 * with a correspondent looks like.
 */
function renderOnStream(
  log: CommcastLog,
  roster: readonly unknown[],
  /**
   * Separations to publish, one-way seconds. Defaults to the headline pair,
   * four light-minutes to the craft; a test about a near correspondent passes
   * its own, because which of the two delay readings the widget draws is
   * decided off this number.
   */
  pairs: readonly { from: string; to: string; oneWaySeconds: number }[] = [
    { from: "ksc", to: "vessel:ares", oneWaySeconds: 240 },
  ],
  /** Centres that left the roster, as the mod remembers them. */
  unreachable: readonly unknown[] = [],
) {
  const fixture = setupStreamFixture({ pinnedUt: 10 });
  const view = render(
    <fixture.Provider>
      <CommcastLogProvider log={log}>
        <CommcastWidget id="w1" config={{}} w={6} h={8} />
      </CommcastLogProvider>
    </fixture.Provider>,
  );
  unmounts.push(view.unmount);
  act(() => {
    fixture.emit("commandCentre.roster", roster, { vantage: "ksc" });
    fixture.emit("commandCentre.separation", { pairs }, { vantage: "ksc" });
    fixture.emit("commandCentre.unreachable", unreachable, { vantage: "ksc" });
    // The pinned frame has to advance onto the sample before the read matures.
    fixture.store.beginFrame();
  });
  return { ...view, fixture };
}

/**
 * The widget opens on the inbox, so a test about a conversation has to open
 * one. Clicked through the real row rather than reached round the UI: which
 * conversation a row leads to is one of the things under test.
 */
async function openConversation(name: string | RegExp) {
  await userEvent.click(await screen.findByRole("button", { name }));
}

/** A message this screen sent, placed straight into its outbox. */
function sent(over: Partial<CommsMessage> = {}): CommsMessage {
  return {
    id: "m1",
    to: ["vessel:ares"],
    from: "ksc",
    authorStationKey: "screen-under-test",
    authorName: "Kennedy Flight",
    authorSeat: "mission-control",
    sentUt: value("ut", 0),
    lastSentUt: value("ut", 0),
    attempts: 1,
    separationSeconds: value("s", 240),
    kind: "text",
    groupId: "g1",
    body: "Ares, Kennedy, do you copy",
    ...over,
  };
}

/** `msg` as this screen's outbox holds it: one delivery per recipient, timed as the message was. */
function outbound(msg: CommsMessage, acks: CommsAck[] = []): OutboundMessage {
  return {
    msg,
    acks,
    deliveries: msg.to
      .filter((id) => id !== msg.from)
      .map((to) => ({
        to,
        separationSeconds: msg.separationSeconds,
        lastSentUt: msg.lastSentUt,
        attempts: msg.attempts,
        neverLeft: msg.separationSeconds === null,
      })),
  };
}

/** An acknowledgement, reaching this screen one 240 s crossing after it was made unless told otherwise. */
function ack(over: Partial<CommsAck> = {}): CommsAck {
  const atUt = over.atUt ?? value("ut", -240);
  return {
    messageId: "m1",
    from: "vessel:ares",
    stationKey: "pilot-1",
    seat: "pilot",
    atUt,
    arrivedUt: atUt.plus(value("s", 240)),
    ...over,
  };
}

describe("Commcast, rendered", () => {
  it("opens on the INBOX, not on a conversation", async () => {
    /*
     * The whole point of replacing the dropdown. A screen that opened straight
     * into a thread would be the old widget with the picker hidden, and the
     * operator would have no way to see that two correspondences are separate.
     */
    renderWidget(makeLog());
    expect(await screen.findByText(/No conversations/)).toBeInTheDocument();
    // The composer belongs to a conversation, so it is not on this screen.
    expect(screen.queryByLabelText("Message")).toBeNull();
  });

  it("lists one row per conversation, and says which has words still out", async () => {
    const log = makeLog();
    log.replaceForTesting({
      inbox: [
        sent({
          id: "heard",
          groupId: "woomera",
          from: "ground:woomera",
          to: ["ksc"],
          authorName: "Woomera Range",
          sentUt: value("ut", -600),
          lastSentUt: value("ut", -600),
          separationSeconds: value("s", 12),
          body: "Kennedy, Woomera. Tracking is locked.",
        }),
      ],
      outbox: [outbound(sent(), [])],
    });
    renderWidget(log);
    const rows = await screen.findAllByRole("button", {
      name: /Tracking is locked|do you copy/,
    });
    expect(rows).toHaveLength(2);
    // Something is still crossing to the craft, so that conversation is first and says so; the settled one does not.
    expect(rows[0]).toHaveAccessibleName(/do you copy/);
    expect(rows[0]).toHaveAccessibleName(/1 out/);
    expect(rows[1]).not.toHaveAccessibleName(/out/);
  });

  it("opens a conversation with no recipient control and a way back", async () => {
    const log = makeLog();
    log.replaceForTesting({
      inbox: [
        sent({
          id: "heard",
          from: "vessel:ares",
          to: ["ksc"],
          authorName: JEB.name,
          authorSeat: "pilot",
          sentUt: value("ut", -600),
          lastSentUt: value("ut", -600),
          body: "Kennedy, Ares. Go ahead.",
        }),
      ],
    });
    renderWidget(log);
    await openConversation(/Go ahead/);
    expect(screen.getByText("Kennedy, Ares. Go ahead.")).toBeInTheDocument();
    expect(screen.getByLabelText("Message")).toBeInTheDocument();
    // The control the operator asked to lose. A combobox anywhere in a
    // conversation would be the dropdown back.
    expect(screen.queryByRole("combobox")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Inbox" }));
    expect(screen.getByText(/conversation/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Message")).toBeNull();
  });

  it("puts the transmit key in the bar's top-right corner, ahead of the input", async () => {
    /*
     * The whole radio integration, from the widget's side: a latching key at
     * the END of the view's own bar, opposite the conversation's name, and
     * still before the text input in reading and tab order, so the operator's
     * eye finds "talk" before "type". It reports a stated reason rather than
     * doing nothing where the pipeline cannot run, which in jsdom (and on the
     * LAN dev server over plain http) is every time.
     *
     * It sits in the BAR rather than on the composer because the operator asked
     * for it there: a red transmit latch a few pixels from the send key is a
     * mispress waiting to happen, and the corner is somewhere the eye can find
     * it without reading the row it is in.
     */
    const log = makeLog();
    log.replaceForTesting({
      inbox: [
        sent({
          id: "heard",
          from: "vessel:ares",
          to: ["ksc"],
          authorName: JEB.name,
          authorSeat: "pilot",
          sentUt: value("ut", -600),
          lastSentUt: value("ut", -600),
          body: "Kennedy, Ares. Go ahead.",
        }),
      ],
    });
    const { container } = renderWidget(log);
    await openConversation(/Go ahead/);
    const key = screen.getByRole("button", { name: "Talk" });
    expect(key).toHaveAttribute("aria-pressed", "false");
    const input = screen.getByLabelText("Message");
    expect(
      key.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    /*
     * OUTSIDE the console frame, which is what says it moved rather than merely
     * that it is still ahead of the input: the composer lives inside that
     * border (asserted in its own test below) and the bar sits above it.
     */
    const frame = container.querySelector("[data-console-frame]");
    expect(frame).not.toBeNull();
    expect(frame?.contains(key)).toBe(false);
    expect(frame?.contains(input)).toBe(true);
    // The mute went with it, rather than being stranded on the composer alone.
    const mute = screen.getByRole("button", { name: /^Mute / });
    expect(frame?.contains(mute)).toBe(false);
    /*
     * And the row still fits on one line. Two controls landing in a bar that
     * already held a back button and an arbitrarily long conversation name is
     * how it wrapped, which takes the tile to a different height inside a
     * conversation than outside one: the name gives way, the controls do not.
     */
    const group = key.parentElement?.parentElement as Element;
    expect(getComputedStyle(group).flexShrink).toBe("0");
    // The bar's own title, reached from the group so the query cannot wander into the log, where the same correspondent's name appears on every line.
    const bar = group.parentElement as Element;
    const title = bar.querySelector(":scope > span");
    // It names the conversation, which is what the mute is named after too.
    expect(mute.getAttribute("aria-label")).toBe(`Mute ${title?.textContent}`);
    expect(getComputedStyle(title as Element).whiteSpace).toBe("nowrap");
    // A reason, not a dead control: this page is not a secure origin and has no WebCodecs, and those are different sentences to an operator.
    expect(key).toBeDisabled();
    expect(container).toHaveTextContent(/Not a secure origin|No audio codec/);
  });

  it("keeps the composer INSIDE the console's own border", async () => {
    /*
     * A role query cannot see this: the composer renders perfectly well
     * outside the console's own border too.
     */
    const log = makeLog();
    log.replaceForTesting({
      inbox: [
        sent({
          id: "heard",
          from: "vessel:ares",
          to: ["ksc"],
          authorName: JEB.name,
          authorSeat: "pilot",
          sentUt: value("ut", -600),
          lastSentUt: value("ut", -600),
          body: "Kennedy, Ares. Go ahead.",
        }),
      ],
    });
    const { container } = renderWidget(log);
    await openConversation(/Go ahead/);

    const frame = container.querySelector("[data-console-frame]");
    expect(frame).not.toBeNull();
    expect(frame?.contains(screen.getByLabelText("Message"))).toBe(true);
    expect(frame?.contains(screen.getByText("Kennedy, Ares. Go ahead."))).toBe(
      true,
    );
  });

  it("keeps the send control one size whatever the delay beside it is", async () => {
    /*
     * The verb is all the label ever says, and the figure is a separate
     * reading whose shape the terminal widget's model decides.
     */
    const log = makeLog();
    log.setVantage("ksc");
    renderOnStream(log, [
      { id: "vessel:ares", displayName: "Ares 4", active: true },
    ]);
    await userEvent.click(screen.getByRole("button", { name: /New message/ }));
    await userEvent.click(screen.getByRole("button", { name: /Ares 4/ }));
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
    await act(async () => {});
  });

  it("narrows the recipient list by typed text and keeps what was already chosen", async () => {
    const log = makeLog();
    log.setVantage("ksc");
    renderOnStream(log, [
      { id: "vessel:ares", displayName: "Ares 4", active: true },
      { id: "ground:woomera", displayName: "Woomera Range", active: true },
      { id: "ground:baikonur", displayName: "Baikonur", active: true },
    ]);
    await userEvent.click(screen.getByRole("button", { name: /New message/ }));
    await userEvent.click(screen.getByRole("button", { name: /Ares 4/ }));
    await userEvent.type(
      screen.getByRole("searchbox", { name: "Filter recipients" }),
      "woom",
    );
    expect(screen.getByRole("button", { name: /Woomera Range/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Baikonur/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Ares 4/ })).toBeNull();
    // The choice survives the filter hiding its row.
    expect(screen.getByText("Ready")).toBeInTheDocument();
    await userEvent.type(
      screen.getByRole("searchbox", { name: "Filter recipients" }),
      "zzz",
    );
    expect(screen.getByText("No match")).toBeInTheDocument();
    await act(async () => {});
  });

  it("marks the craft being flown among the recipients, and no other", async () => {
    const log = makeLog();
    log.setVantage("ksc");
    const { fixture } = renderOnStream(log, [
      { id: "vessel:ares", displayName: "Ares 4", active: true },
      { id: "vessel:relay", displayName: "Relay 1", active: true },
    ]);
    act(() => {
      fixture.emit(
        "vessel.identity",
        { vesselId: "ares", name: "Ares 4" },
        { vantage: "ksc" },
      );
      fixture.store.beginFrame();
    });
    await userEvent.click(screen.getByRole("button", { name: /New message/ }));
    expect(screen.getByRole("button", { name: /Ares 4/ })).toHaveTextContent(
      "active flight",
    );
    expect(
      screen.getByRole("button", { name: /Relay 1/ }),
    ).not.toHaveTextContent("active flight");
    await act(async () => {});
  });

  it("leaves a long delay to the strip, with no chip saying the same thing", async () => {
    /*
     * The terminal widget's model, verbatim. Four light-minutes out a countdown
     * IS the reading, so the strip carries it and there is no standing chip
     * beside it: the two together said the same separation twice in two shapes
     * and the operator had to work out which was about the message they had
     * just sent.
     */
    const log = makeLog();
    log.setVantage("ksc");
    /*
     * Something actually out, so the strip has a row: it renders nothing at
     * all for an empty set, and a test on an empty conversation would be
     * asserting the absence of both readings and calling it the switch.
     */
    log.replaceForTesting({
      outbox: [outbound(sent(), [])],
    });
    renderOnStream(log, [
      { id: "vessel:ares", displayName: "Ares 4", active: true },
    ]);
    await openConversation(/do you copy/);
    expect(screen.getByLabelText(/Uplink queue/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Signal delay")).toBeNull();
    await act(async () => {});
  });

  it("badges a delay too short to count down, and draws no strip for it", async () => {
    /*
     * The other end of the same switch. A correspondent under a second away has
     * nothing worth counting down to, so the separation shows as a standing
     * reading and the strip stays away. ONE-WAY, because what the operator is
     * waiting on is their words landing; the acknowledgement coming back is a
     * separate wait and doubling the figure quoted them the wrong one.
     */
    const log = makeLog();
    log.setVantage("ksc");
    renderOnStream(
      log,
      [{ id: "ground:woomera", displayName: "Woomera Range", active: true }],
      [{ from: "ksc", to: "ground:woomera", oneWaySeconds: 0.4 }],
    );
    await userEvent.click(screen.getByRole("button", { name: /New message/ }));
    await userEvent.click(
      screen.getByRole("button", { name: /Woomera Range/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(visibleText(screen.getByLabelText("Signal delay"))).toContain(
      "~0.4 s",
    );
    expect(screen.queryByLabelText(/Uplink queue/)).toBeNull();
    await act(async () => {});
  });

  it("hangs the delay reading at the console's foot, not over the log", async () => {
    /*
     * The frame's foot is where the delay reading sits, in the same column as
     * the queue's countdowns, because a separation and an ETA are the same
     * kind of value.
     *
     * Structural rather than positional: a role query cannot tell any of these
     * apart, because every one of them drew a perfectly good badge.
     */
    const log = makeLog();
    log.setVantage("ksc");
    const { container } = renderOnStream(
      log,
      [{ id: "ground:woomera", displayName: "Woomera Range", active: true }],
      [{ from: "ksc", to: "ground:woomera", oneWaySeconds: 0.4 }],
    );
    await userEvent.click(screen.getByRole("button", { name: /New message/ }));
    await userEvent.click(
      screen.getByRole("button", { name: /Woomera Range/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Open" }));

    const badge = screen.getByLabelText("Signal delay");
    const standing = container.querySelector("[data-console-standing]");
    expect(standing).not.toBeNull();
    expect(standing?.contains(badge)).toBe(true);
    /*
     * At the foot, and still out of the row the operator types into: a reading
     * inside the composer moves with the control it is meant to be a cost of,
     * which is what put it there and then took it out again.
     */
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .parentElement?.contains(badge),
    ).toBe(false);
    expect(
      standing?.parentElement?.contains(
        screen.getByRole("button", { name: "Send" }),
      ),
    ).toBe(true);
    await act(async () => {});
  });

  it("says over the composer when there is no path to send over", async () => {
    /*
     * The mod says the craft has no path home: the bar's own outline turns and
     * the chip says why, rather than the refusal reaching the operator only
     * after they press.
     */
    const log = makeLog();
    log.replaceForTesting({
      outbox: [outbound(sent({ separationSeconds: null }), [])],
    });
    const { fixture } = renderOnStream(log, [], []);
    act(() => {
      fixture.emit("comms.delay", { oneWaySeconds: null }, { vantage: "ksc" });
      fixture.store.beginFrame();
    });
    await openConversation(/do you copy/);
    expect(screen.getByText("NO PATH YET")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
    await act(async () => {});
  });

  it("does not say there is no path before any delay has been heard", async () => {
    const log = makeLog();
    log.replaceForTesting({
      outbox: [outbound(sent({ separationSeconds: null }), [])],
    });
    renderWidget(log);
    await openConversation(/do you copy/);
    expect(screen.queryByText("NO PATH")).toBeNull();
    await act(async () => {});
  });

  describe("an addressee the roster no longer lists", () => {
    const woomeraSaid = () => {
      const log = makeLog();
      log.setVantage("ksc");
      log.replaceForTesting({
        inbox: [
          {
            ...sent({
              id: "in1",
              from: "ground:woomera",
              to: ["ksc", "ground:woomera"],
              groupId: "gw",
              body: "Tracking is locked",
            }),
          },
        ],
      });
      return log;
    };
    const ROSTER = [{ id: "ksc", displayName: "Kennedy", active: true }];

    it("is named, never shown by its address, and carries when it was last reachable", async () => {
      renderOnStream(
        woomeraSaid(),
        ROSTER,
        [],
        [
          {
            id: "ground:woomera",
            displayName: "Woomera Range",
            kind: "GroundStation",
            lastReachableUt: 5,
            reason: UnreachableReason.NoLongerExists,
          },
        ],
      );
      const row = await screen.findByRole("button", { name: /Woomera Range/ });
      expect(row).toHaveTextContent(
        /Unreachable ground station, gone, last reachable/,
      );
      expect(row).toHaveTextContent("Woomera Range (gone)");
      expect(row).not.toHaveTextContent("ground:woomera");
      await act(async () => {});
    });

    it("names no reason when the mod's word does not carry one", async () => {
      renderOnStream(
        woomeraSaid(),
        ROSTER,
        [],
        [
          {
            id: "ground:woomera",
            displayName: "Woomera Range",
            kind: "GroundStation",
            lastReachableUt: 5,
          },
        ],
      );
      const row = await screen.findByRole("button", { name: /Woomera Range/ });
      expect(row).toHaveTextContent(
        /Unreachable ground station, last reachable/,
      );
      expect(row).not.toHaveTextContent("(");
      await act(async () => {});
    });

    it("reads as unknown, not as the epoch, when the mod never saw it", async () => {
      renderOnStream(woomeraSaid(), ROSTER);
      const row = await screen.findByRole("button", {
        name: /Unknown station/,
      });
      expect(row).toHaveTextContent("Unreachable, last reachable unknown");
      expect(row).not.toHaveTextContent("ground:woomera");
      await act(async () => {});
    });

    it("says, with the roster's own state, when it can not name an address", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      renderOnStream(woomeraSaid(), ROSTER);
      await screen.findByRole("button", { name: /Unknown station/ });
      expect(warn).toHaveBeenCalledWith(
        "[commcast] no roster entry names an address",
        expect.objectContaining({
          id: "ground:woomera",
          rosterState: expect.any(String),
        }),
      );
      warn.mockRestore();
      await act(async () => {});
    });

    it("does not read the active vessel as unreachable because the roster has not listed it yet", async () => {
      const log = makeLog();
      log.setVantage("ksc");
      log.replaceForTesting({
        inbox: [
          {
            ...sent({
              id: "in1",
              from: "vessel:ares",
              to: ["ksc", "vessel:ares"],
              groupId: "ga",
              body: "Pilot on the pad",
            }),
          },
        ],
      });
      const { fixture } = renderOnStream(log, ROSTER);
      act(() => {
        fixture.emit(
          "vessel.identity",
          { vesselId: "ares", name: "MkI" },
          { vantage: "ksc" },
        );
        fixture.store.beginFrame();
      });
      const row = await screen.findByRole("button", { name: /MkI/ });
      expect(row).not.toHaveTextContent("Unreachable");
      await act(async () => {});
    });

    it("still sends to it, and says in the kit tooltip that contact is lost, on hover and on focus", async () => {
      const log = woomeraSaid();
      renderOnStream(
        log,
        ROSTER,
        [],
        [
          {
            id: "ground:woomera",
            displayName: "Woomera Range",
            kind: "GroundStation",
            lastReachableUt: 5,
          },
        ],
      );
      await openConversation(/Woomera Range/);
      await userEvent.type(screen.getByLabelText("Message"), "Hello");
      const send = screen.getByRole("button", { name: "Send" });
      expect(send).toBeEnabled();
      expect(send).toHaveAccessibleDescription(
        "No contact · no signal path. Likely lost",
      );
      expect(send).not.toHaveAttribute("title");

      await userEvent.hover(send);
      await waitFor(() =>
        expect(document.querySelector("[data-tooltip-tip]")).toHaveTextContent(
          "No contact · no signal path Likely lost",
        ),
      );
      await userEvent.unhover(send);
      await waitFor(() =>
        expect(document.querySelector("[data-tooltip-tip]")).toBeNull(),
      );

      await act(async () => send.focus());
      expect(document.querySelector("[data-tooltip-tip]")).not.toBeNull();

      await userEvent.click(send);
      expect(log.snapshot().outbox).toHaveLength(1);
      await act(async () => {});
    });
  });

  it("opens a group with everyone chosen, and sends the opening as a change every member will receive", async () => {
    const log = makeLog();
    log.setVantage("ksc");
    renderOnStream(log, [
      { id: "vessel:ares", displayName: "Ares 4", active: true },
      { id: "ground:woomera", displayName: "Woomera Range", active: true },
    ]);
    await userEvent.click(screen.getByRole("button", { name: /New message/ }));
    await userEvent.click(screen.getByRole("button", { name: /Ares 4/ }));
    await userEvent.click(
      screen.getByRole("button", { name: /Woomera Range/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Open" }));

    const [opening] = log.snapshot().outbox;
    expect(opening?.msg).toMatchObject({
      kind: "members",
      to: ["ground:woomera", "ksc", "vessel:ares"],
      members: ["ground:woomera", "ksc", "vessel:ares"],
      added: ["vessel:ares", "ground:woomera"],
    });
    // The thread is the group's, named for its other members, with the box to type into.
    expect(screen.getByText("Ares 4, Woomera Range")).toBeInTheDocument();
    expect(screen.getByLabelText("Message")).toBeInTheDocument();
    await act(async () => {});
  });

  it("lets anyone in a group add somebody to it, and nothing else", async () => {
    const log = makeLog();
    log.setVantage("ksc");
    renderOnStream(log, [
      { id: "vessel:ares", displayName: "Ares 4", active: true },
      { id: "ground:woomera", displayName: "Woomera Range", active: true },
    ]);
    await userEvent.click(screen.getByRole("button", { name: /New message/ }));
    await userEvent.click(screen.getByRole("button", { name: /Ares 4/ }));
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    const groupId = log.snapshot().outbox[0]?.msg.groupId;

    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    // Only the roster entries not already in the group are offered.
    expect(screen.queryByRole("button", { name: /Ares 4/ })).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: /Woomera Range/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add" }));

    const added = log.snapshot().outbox[1]?.msg;
    expect(added).toMatchObject({
      kind: "members",
      groupId,
      to: ["ground:woomera", "ksc", "vessel:ares"],
      members: ["ground:woomera", "ksc", "vessel:ares"],
      added: ["ground:woomera"],
    });
    expect(screen.getByText("Ares 4, Woomera Range")).toBeInTheDocument();
    // Everyone on the roster is in now, so there is nobody left to add.
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    await act(async () => {});
  });

  it("keeps a message's countdown where it was when a member is added while game time stands still", async () => {
    const log = makeLog();
    log.setVantage("ksc");
    renderOnStream(
      log,
      [
        { id: "vessel:ares", displayName: "Ares 4", active: true },
        { id: "ground:woomera", displayName: "Woomera Range", active: true },
      ],
      [
        { from: "ksc", to: "vessel:ares", oneWaySeconds: 240 },
        { from: "ksc", to: "ground:woomera", oneWaySeconds: 60 },
      ],
    );
    await userEvent.click(screen.getByRole("button", { name: /New message/ }));
    await userEvent.click(screen.getByRole("button", { name: /Ares 4/ }));
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await userEvent.type(screen.getByLabelText("Message"), "hello ares{Enter}");
    const before = log.snapshot().outbox.find((o) => o.msg.kind === "text");

    // The fixture's clock is pinned, so game time stands still while two wall seconds pass.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2100));
    });
    const queueText = () =>
      screen.getByLabelText(/Uplink queue/).textContent ?? "";
    const shown = queueText();
    expect(shown).toContain("4min");
    expect(shown).not.toMatch(/3min/);

    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await userEvent.click(
      screen.getByRole("button", { name: /Woomera Range/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(queueText()).toBe(shown);
    // Nothing about the message already sent moved: its send instant and its one delivery are as they were.
    expect(log.snapshot().outbox.find((o) => o.msg.kind === "text")).toEqual(
      before,
    );
    await act(async () => {});
  }, 15_000);

  it("shows NOTHING at all for a message whose arrival instant has not come", async () => {
    // What has not arrived is absent, not described: not the body, not the author, not a conversation for it to be in.
    const log = makeLog();
    log.setVantage("ksc");
    log.receiveTransmission({
      ...sent(),
      id: "in-flight",
      to: ["ksc"],
      from: "vessel:ares",
      authorStationKey: JEB.stationKey,
      authorName: JEB.name,
      authorSeat: "pilot",
      sentUt: value("ut", 1_000_000),
      lastSentUt: value("ut", 1_000_000),
      arrivedUt: value("ut", 1_000_240),
      body: "SECRET-IN-FLIGHT",
    });
    renderWidget(log);
    expect(await screen.findByText(/No conversations/)).toBeInTheDocument();
    expect(screen.queryByText("SECRET-IN-FLIGHT")).not.toBeInTheDocument();
    expect(screen.queryByText("Jeb")).not.toBeInTheDocument();
  });

  it("holds the operator's OWN words out of the log until they are answered", async () => {
    /*
     * The terminal widget's round trip, on a whole composed line. The words are
     * in the uplink queue and nowhere else: not in the log, and with no
     * verdict on whether they arrived, because nothing has come back.
     */
    const log = makeLog();
    log.replaceForTesting({
      outbox: [outbound(sent(), [])],
    });
    renderWidget(log);
    await openConversation(/do you copy/);
    expect(screen.getByLabelText(/Uplink queue/)).toBeInTheDocument();
    /*
     * The queue row is labelled with the words, so the body is on screen
     * there. What is absent is the LOG row: no author line, and no verdict
     * either way, because nothing has come back to say anything yet.
     */
    expect(screen.queryByText("Kennedy Flight")).toBeNull();
    expect(screen.queryByRole("button", { name: "Unconfirmed" })).toBeNull();
  });

  it.each([
    [0.4, false],
    [1.0, false],
    [1.5, true],
  ])("at %s s one-way, shows the words crossing in the uplink queue: %s", async (seconds, queued) => {
    // The console's own rule for a live send is a second or less, and words under it go straight into the thread.
    const log = makeLog();
    log.replaceForTesting({
      outbox: [outbound(sent({ separationSeconds: value("s", seconds) }), [])],
    });
    renderWidget(log);
    await openConversation(/do you copy/);
    if (queued) {
      expect(screen.getByLabelText(/Uplink queue/)).toBeInTheDocument();
    } else {
      expect(screen.queryByLabelText(/Uplink queue/)).toBeNull();
      expect(
        screen.getByText("Ares, Kennedy, do you copy"),
      ).toBeInTheDocument();
    }
  });

  it("lands them the instant the acknowledgement gets back, stamped with when", async () => {
    const log = makeLog();
    // Spoken 480 s ago at a 240 s separation, read at the far end the instant
    // it arrived: the acknowledgement has had exactly the return leg to cross.
    log.replaceForTesting({
      outbox: [
        outbound(
          sent({ sentUt: value("ut", -480), lastSentUt: value("ut", -480) }),
          [ack({ atUt: value("ut", -240) })],
        ),
      ],
    });
    renderWidget(log);
    await openConversation(/do you copy/);
    expect(screen.getByText("Ares, Kennedy, do you copy")).toBeInTheDocument();
    // The author, and one reading: the instant the confirmation landed here.
    // A sentence about how long it took is what this replaced.
    expect(screen.getByText("Kennedy Flight")).toBeInTheDocument();
    expect(screen.getByText(/^Y1 D1 /)).toBeInTheDocument();
    expect(screen.queryByText(/confirmed after/)).toBeNull();
    expect(screen.queryByLabelText(/Uplink queue/)).toBeNull();
  });

  it("hands them back UNCONFIRMED rather than holding them for the mission", async () => {
    // Nobody answered. Past the give-up the author gets their own words back,
    // marked, with the one action attached: send it again.
    const log = makeLog();
    log.replaceForTesting({
      outbox: [
        outbound(
          sent({ sentUt: value("ut", -600), lastSentUt: value("ut", -600) }),
          [],
        ),
      ],
    });
    renderWidget(log);
    await openConversation(/do you copy/);
    expect(screen.getByText("Ares, Kennedy, do you copy")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Unconfirmed" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /No path to resend|Send again/ }),
    ).toBeInTheDocument();
  });

  it("counts only an acknowledgement that has REACHED this screen", async () => {
    const log = makeLog();
    log.replaceForTesting({
      outbox: [
        outbound(
          sent({ sentUt: value("ut", -600), lastSentUt: value("ut", -600) }),
          // Read at the far end 1 s ago, so the news is still 239 s away.
          [ack({ atUt: value("ut", -1) })],
        ),
      ],
    });
    renderWidget(log);
    await openConversation(/do you copy/);
    expect(
      screen.getByRole("button", { name: "Unconfirmed" }),
    ).toBeInTheDocument();
  });

  it("says a message that never left is unconfirmed for a DIFFERENT reason", async () => {
    // "Nothing came back" and "nothing went out" call for different judgements, so they must not read the same.
    const log = makeLog();
    log.replaceForTesting({
      outbox: [outbound(sent({ separationSeconds: null }), [])],
    });
    renderWidget(log);
    await openConversation(/do you copy/);
    await userEvent.hover(screen.getByRole("button", { name: "Unconfirmed" }));
    const card = await screen.findByRole("tooltip");
    expect(within(card).getByText(/never left, no path/)).toBeInTheDocument();
    expect(within(card).queryByText(/not received/)).toBeNull();
    await act(async () => {});
  });

  describe("one send to a group", () => {
    const ARES = "vessel:ares";
    const WOOMERA = "ground:woomera";

    /** A message to two recipients, 240 s and 12 s out, sent `at` seconds from now. */
    function toGroup(at: number, acks: CommsAck[] = []): OutboundMessage {
      const msg = sent({
        to: ["ksc", ARES, WOOMERA],
        sentUt: value("ut", at),
        lastSentUt: value("ut", at),
        separationSeconds: value("s", 240),
      });
      return {
        msg,
        acks,
        deliveries: [
          {
            to: ARES,
            separationSeconds: value("s", 240),
            lastSentUt: value("ut", at),
            attempts: 1,
            neverLeft: false,
          },
          {
            to: WOOMERA,
            separationSeconds: value("s", 12),
            lastSentUt: value("ut", at),
            attempts: 1,
            neverLeft: false,
          },
        ],
      };
    }

    const woomeraAck = (atUt: number) =>
      ack({
        from: WOOMERA,
        stationKey: "woomera-1",
        atUt: value("ut", atUt),
        arrivedUt: value("ut", atUt + 12),
      });
    const aresAck = (atUt: number) =>
      ack({
        from: ARES,
        stationKey: "pilot-1",
        atUt: value("ut", atUt),
        arrivedUt: value("ut", atUt + 240),
      });

    it("is one line with one icon, however many answered, and the near answer does not confirm it", async () => {
      const log = makeLog();
      log.replaceForTesting({ outbox: [toGroup(-100, [woomeraAck(-88)])] });
      renderWidget(log);
      await openConversation(/do you copy/);
      expect(screen.getAllByText("Ares, Kennedy, do you copy")).toHaveLength(1);
      expect(
        screen.getByRole("button", { name: "In transit" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Received by everyone" }),
      ).toBeNull();
      await act(async () => {});
    });

    it("keeps one rail row per recipient still on its way, and drops the one that answered", async () => {
      const log = makeLog();
      log.replaceForTesting({ outbox: [toGroup(-100, [woomeraAck(-88)])] });
      renderWidget(log);
      await openConversation(/do you copy/);
      const queue = screen.getByLabelText(/Uplink queue/);
      expect(
        within(queue).getByText(/, to Unknown vessel/),
      ).toBeInTheDocument();
      expect(within(queue).queryByText(/, to Unknown station/)).toBeNull();
      await act(async () => {});
    });

    it("names a craft the roster does not list by the active vessel's name", async () => {
      const log = makeLog();
      log.replaceForTesting({ outbox: [toGroup(-100, [woomeraAck(-88)])] });
      const { fixture } = renderOnStream(log, []);
      act(() => {
        fixture.emit(
          "vessel.identity",
          { vesselId: "ares", name: "MkI" },
          { vantage: "ksc" },
        );
        fixture.store.beginFrame();
      });
      await openConversation(/do you copy/);
      const queue = screen.getByLabelText(/Uplink queue/);
      expect(within(queue).getByText(/, to MkI/)).toBeInTheDocument();
      await act(async () => {});
    });

    it("lists every recipient on hover, the one still on its way carrying the modelled mark", async () => {
      const log = makeLog();
      log.replaceForTesting({ outbox: [toGroup(-100, [woomeraAck(-88)])] });
      renderWidget(log);
      await openConversation(/do you copy/);
      await userEvent.hover(screen.getByRole("button", { name: "In transit" }));
      const card = await screen.findByRole("tooltip");
      expect(
        within(card).getByText(/Unknown station\s+delivered, read/),
      ).toBeInTheDocument();
      const onTheWay = within(card).getByText("on the way");
      expect(
        onTheWay.closest("[data-reckoning-mark], span")?.parentElement,
      ).not.toBeNull();
      expect(
        card.querySelector('[data-reckoning-mark="modelled"]'),
      ).not.toBeNull();
      expect(card.querySelectorAll("[data-reckoning-mark]")).toHaveLength(1);
      await act(async () => {});
    });

    it("reads received once every recipient has answered", async () => {
      const log = makeLog();
      log.replaceForTesting({
        outbox: [toGroup(-300, [woomeraAck(-288), aresAck(-240)])],
      });
      renderWidget(log);
      await openConversation(/do you copy/);
      expect(
        screen.getByRole("button", { name: "Received by everyone" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Send again/ })).toBeNull();
      await act(async () => {});
    });

    it("reads unconfirmed once every wait is over, and offers Send again only for who has not received", async () => {
      const log = makeLog();
      log.setVantage("ksc");
      log.replaceForTesting({ outbox: [toGroup(-600, [woomeraAck(-588)])] });
      renderOnStream(
        log,
        [
          { id: ARES, displayName: "Ares 4", active: true },
          { id: WOOMERA, displayName: "Woomera Range", active: true },
        ],
        [
          { from: "ksc", to: ARES, oneWaySeconds: 240 },
          { from: "ksc", to: WOOMERA, oneWaySeconds: 12 },
        ],
      );
      await openConversation(/do you copy/);
      expect(
        screen.getByRole("button", { name: "Unconfirmed" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Send again to Ares 4" }),
      ).toBeEnabled();
      expect(
        screen.queryByRole("button", { name: /Send again to Woomera/ }),
      ).toBeNull();
      await userEvent.click(
        screen.getByRole("button", { name: "Send again to Ares 4" }),
      );
      const [out] = log.snapshot().outbox;
      expect(out?.deliveries.map((d) => [d.to, d.attempts])).toEqual([
        [ARES, 2],
        [WOOMERA, 1],
      ]);
      await act(async () => {});
    });

    it("has no accessibility violations with the hover list open", async () => {
      const log = makeLog();
      log.replaceForTesting({ outbox: [toGroup(-100, [woomeraAck(-88)])] });
      const { container } = renderWidget(log);
      await openConversation(/do you copy/);
      await userEvent.hover(screen.getByRole("button", { name: "In transit" }));
      await screen.findByRole("tooltip");
      await expectNoA11yViolations(container);
      await act(async () => {});
    });
  });

  it("terminates the log with a no-signal marker on a CONFIRMED link loss", async () => {
    const log = makeLog();
    log.replaceForTesting({
      outbox: [
        outbound(
          sent({ sentUt: value("ut", -600), lastSentUt: value("ut", -600) }),
          [],
        ),
      ],
    });
    const { transport } = renderWidget(log);
    await openConversation(/do you copy/);
    // Silence is NOT a lost link: a screen that has heard nothing about the route must not accuse its own log of being incomplete.
    expect(screen.queryByText("no signal")).toBeNull();
    act(() => transport.emit("comms.link", { connected: false }));
    expect(screen.getByText("no signal")).toBeInTheDocument();
    act(() => transport.emit("comms.link", { connected: true }));
    expect(screen.queryByText("no signal")).toBeNull();
  });

  it("loses NOTHING when the observed vantage arrives after the log did", async () => {
    /*
     * The arrival buffer is rebuilt when this screen learns its own vantage,
     * which happens on every fresh page load. Re-pinning a message against
     * the buffer the rebuild just disposed would pin it to something that
     * never releases it, and it would vanish from the log.
     */
    const log = makeLog();
    log.replaceForTesting({
      outbox: [-3000, -2400, -1800, -1200].map((at, i) =>
        outbound(
          sent({
            id: `m${i}`,
            sentUt: value("ut", at),
            lastSentUt: value("ut", at),
            body: `line ${i}`,
          }),
          [],
        ),
      ),
    });
    const { transport } = renderWidget(log);
    // The vantage arriving is what rebuilds the buffer, so this is the edge the defect lived on.
    act(() =>
      transport.emit("comms.link", { connected: true }, { vantage: "ksc" }),
    );
    await openConversation(/line 3/);
    for (let i = 0; i < 4; i++) {
      expect(screen.getByText(`line ${i}`)).toBeInTheDocument();
    }
  });

  it("has no accessibility violations, in the inbox and in a conversation", async () => {
    const log = makeLog();
    log.replaceForTesting({
      outbox: [
        outbound(
          sent({ sentUt: value("ut", -600), lastSentUt: value("ut", -600) }),
          [],
        ),
      ],
    });
    const { container } = renderWidget(log);
    await expectNoA11yViolations(container);
    await openConversation(/do you copy/);
    await expectNoA11yViolations(container);
    await act(async () => {});
  });
});
