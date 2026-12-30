import type { DataSourceStatus, RelayedRun } from "@ksp-gonogo/core";
import type {
  ContractFinish,
  DataKeyMeta,
  FlightChapterRecord,
  FlightRecord,
} from "@ksp-gonogo/data";
import type { LayerReuse, ModeLayer } from "@ksp-gonogo/sitrep-client";
import type { AlarmSnapshot } from "../alarms/types";
import type { RunningUplink } from "../uplinks/loaderState";
import type { HostUplinkFailure } from "../uplinks/loadFailures";

/**
 * Flight-history RPC ops. The host owns the canonical FlightRecord store
 * (BufferedDataSource); stations call these via `flight-rpc-request` to
 * read or mutate flights remotely. Result shapes match the corresponding
 * BufferedDataSource methods so PeerClientDataSource can be a thin
 * forwarder.
 */
export type FlightRpcOp =
  | { op: "list" }
  | { op: "listContractFinishes" }
  | { op: "get"; id: string }
  | { op: "getCurrent" }
  | { op: "export"; id: string }
  | { op: "delete"; id: string }
  | { op: "clearAll" }
  | { op: "setStarred"; id: string; starred: boolean }
  | { op: "pruneKeepLatest"; keepCount: number }
  | {
      op: "addChapter";
      flightId: string;
      chapter: Omit<FlightChapterRecord, "id"> & { id?: string };
    }
  | {
      op: "updateChapter";
      flightId: string;
      chapterId: string;
      patch: Partial<Omit<FlightChapterRecord, "id">>;
    }
  | { op: "removeChapter"; flightId: string; chapterId: string };

export type { ContractFinish, DataSourceStatus, FlightRecord };

export interface PeerSchemaSource {
  id: string;
  name: string;
  keys: DataKeyMeta[];
}

/** The seat a host screen sits at: mission control's main screen, or a pilot. */
export type HostSeat = "main" | "pilot";

export type PeerMessage =
  // Sent by the host as the first message on every new connection so the
  // station can compare versions and surface a banner on mismatch. Always
  // emitted before `schema`. `sessionToken` is fresh per host page-load so
  // stations can distinguish "transient broker hiccup, same host process"
  // from "host restarted": used to clear stale GO/NO-GO votes that would
  // otherwise re-broadcast from station memory on reconnect.
  // `generation` is the mod's grant count for the host role at the moment this
  // host claimed it: a station that hears from two hosts stays with the higher.
  | {
      type: "hello";
      version: string;
      buildTime: string;
      sessionToken: string;
      generation: number;
    }
  | {
      type: "schema";
      sources: PeerSchemaSource[];
    }
  | { type: "status"; sourceId: string; status: DataSourceStatus }
  | { type: "data"; sourceId: string; key: string; value: unknown }
  | {
      type: "query-range-request";
      requestId: string;
      sourceId: string;
      key: string;
      tStart: number;
      tEnd: number;
      flightId?: string;
    }
  | {
      type: "query-range-response";
      requestId: string;
      t: number[];
      v: unknown[];
      error?: string;
    }
  /* Host → one station, just before the host closes its connection: another
     page with the same stationKey has connected and now holds the station.
     One station identity holds one live connection, so the page told this
     stops reconnecting until its operator takes the station back. */
  | { type: "station-superseded" }
  /* Host → every station, on a fixed beat while the connection is open. A
     station that hears nothing from the host for `HOST_SILENCE_MS` treats the
     link as lost, whatever the browser's connection state still says. */
  | { type: "host-heartbeat" }
  /* Station → host, the first message on every connection: the station's
     secret, which the host remembers its approval against. A station that
     sends none reads but is never approved. */
  | { type: "station-credential"; credential: string }
  /* Host → one station: where the main screen's approval of it stands. Sent
     after each `station-info`, and as "refused" just before the host closes
     the connection, so the page stops reconnecting until its operator asks
     again. A pending or refused station reads but has every command refused. */
  | { type: "station-approval"; state: "pending" | "approved" | "refused" }
  /* Host → one station: a message by which it acted was refused, because the
     main screen has not approved it. For the writes with no reply of their
     own (a vote, an abort, an alarm change, a widget push); a command, a
     flight request, an Uplink call and a note are refused on their own
     reply. `refused` is the refused message's `type`. */
  | { type: "station-write-refused"; refused: string; reason: string }
  /* Page → host, on a connection that asks to join nothing: what a join page
     shows on its cards before the visitor picks a seat. Answered with
     `game-facts` without approval, so it carries nothing a card does not. */
  | { type: "game-lookup" }
  /* Host → the page that sent `game-lookup`: the seat the host screen sits
     at, how many stations are connected and how many pilots are aboard, the
     host included. */
  | { type: "game-facts"; hostSeat: HostSeat; stations: number; pilots: number }
  /* Host → every approved peer, on joining and whenever the host screen
     switches seat. A game whose host sits as a pilot has no main screen to
     push widgets to. */
  | { type: "host-seat"; seat: HostSeat }
  // Station → host: relay a single call through to a host-side handle
  // registered for `uplinkId` (see `@ksp-gonogo/core`'s
  // `registerUplinkHandle`/`getUplinkHandle`). ONE generic pair serves every
  // Uplink, rather than a hardcoded request/response pair each (in-game
  // script dispatch, camera WebRTC offer/answer signalling): a station
  // never talks to the underlying system directly (see the app's "main
  // screen is the sole KSP data consumer" constraint), so any Uplink action
  // a station triggers has to relay through the host and come back.
  // `method`/`args` are opaque to the peer layer; each Uplink's own client
  // code owns casting them to its real shape. requestId-correlated like
  // `query-range-*`.
  | {
      type: "uplink-relay-request";
      requestId: string;
      uplinkId: string;
      method: string;
      args: unknown;
    }
  | {
      type: "uplink-relay-response";
      requestId: string;
      result?: unknown;
      error?: string;
      // Free-form bag for Uplink-specific error classification that doesn't
      // fit a plain string (e.g. distinguishing a script-author fault from a
      // transport fault). The peer layer never reads this; it exists purely
      // so the calling Uplink's own client code can pull typed fields back
      // out. Absent when there's no error, or when the Uplink has nothing
      // extra to say.
      errorMeta?: Record<string, unknown>;
    }
  // Host → station: the operator's technical-analytics consent. Sent to
  // each station on connect (right after schema) and re-broadcast whenever
  // the host's consent changes. Stations apply it to their own browser
  // Axiom transport: they never read a local consent value, they follow
  // the host. Privacy-first: a station defaults to disabled until this
  // arrives. `runId` is the analytics run the station stamps on its own
  // entries, present only while analytics is on.
  | { type: "analytics-consent"; enabled: boolean; runId?: string }
  // Host -> peer: the command centre the main screen is standing at, sent on
  // connect and whenever it moves. A pilot on a session of its own never sees
  // the host's frames, so this is the only way it learns which centre its
  // words are timed against. `null` until the host's session has been placed.
  | { type: "host-command-centre"; centreId: string | null }
  /* Station → host: the station is planning by itself, under this name, or `null` once it is not. */
  | { type: "station-planning"; name: string | null }
  /* Host → stations: every screen planning by itself, the host as `"host"` and each station by its stationKey. */
  | { type: "planners"; planners: { id: string; name: string }[] }
  // Host -> peer: everything the dashboard's mode shows, sent on connect and
  // whenever the mode's source on the main screen supplies it again. The
  // frames are the mod's own `stream-data` shape with the mode's id in
  // `meta.mode`, and a station fills a store of its own from them. `null` in
  // live mode and before a source has supplied anything.
  | {
      type: "mode-layer";
      layer: ModeLayer | null;
      /** Present when `layer` leaves out what the station already holds of the layer sent before it. */
      reuse?: LayerReuse;
    }
  /*
   * A `mode-layer` message as gzipped JSON, which is how a layer is sent
   * wherever both ends can gzip: a predicted flight's frames are about a
   * megabyte as JSON and about an eighth of that packed. `gz` is sent as a
   * `Uint8Array` and arrives as an `ArrayBuffer`. A layer too large to send
   * in one second goes as several of these a second apart, each saying which
   * `part` it is, and the station unpacks them once it has the last.
   */
  | {
      type: "mode-layer-packed";
      gz: Uint8Array | ArrayBuffer;
      part?: { index: number; of: number };
    }
  // Host -> peer: the live run the main screen flies, so a station reads the
  // same modelled figures of the craft. `null` while the host has none. Sent
  // whole on connect, and to a station that holds no run.
  | { type: "live-run"; run: RelayedRun | null }
  /* Host -> peer: the parts of the run that changed since the one the station holds. */
  | { type: "live-run-patch"; patch: import("./runPatch").RunPatch }
  /* Either of the two above, gzipped as a layer is, in pieces when it is too large to send at once. */
  | {
      type: "live-run-packed";
      gz: Uint8Array | ArrayBuffer;
      part?: { index: number; of: number };
    }
  /*
   * Host -> peer: the planning run the hosting screen flies, as what changed
   * since share `base`, numbered `seq`. `delta` is in the form planningToWire
   * gives, whole (with no `base`) on connect and when asked, and `null` once
   * the host flies none.
   */
  | { type: "planning-share"; seq: number; base?: number; delta: unknown }
  /* The message above, gzipped as a layer is, in pieces when it is too large to send at once. */
  | {
      type: "planning-share-packed";
      gz: Uint8Array | ArrayBuffer;
      part?: { index: number; of: number };
    }
  /* Peer -> host: send the planning run whole, since a change came for a share this screen does not hold. */
  | { type: "planning-share-ask" }
  /* Peer -> host: a change to the planning run the host flies, in the form planningToWire gives. */
  | { type: "planning-input"; input: unknown }
  // Host -> peer: the Uplinks the main screen runs, sent on connect and
  // whenever the set changes. A station loads exactly this set. `null` until
  // the main screen's loader has settled.
  | { type: "host-uplinks"; uplinks: RunningUplink[] | null }
  // Host -> peer: the installed Uplinks that failed to load on the main
  // screen, sent on connect and whenever the set changes. Empty while the main
  // screen is running normally.
  | { type: "host-uplink-failures"; failures: HostUplinkFailure[] }
  // Host -> peer: the main screen's saved flight plans and which is applied to
  // which craft, sent on connect and whenever either changes. A station or
  // pilot screen shows them and cannot change them.
  // Station -> host: a change to the flight plans, which the main screen stores
  // and tells every peer, as it does an alarm added on a station. A pilot seat's
  // are refused: it shows plans and does not make them.
  | {
      type: "flight-plan-save";
      plan: import("@ksp-gonogo/components").FlightPlan;
    }
  | { type: "flight-plan-remove"; id: string }
  | {
      type: "flight-plan-apply";
      /** The game save the craft is in, by its folder name. */
      save: string;
      craft: string;
      planId?: string;
      /** Present when the plan is applied without being sent to the craft. */
      unsent?: true;
    }
  | {
      type: "flight-plan-launch";
      save: string;
      /** The craft id being launched. */
      craft: string;
      /** A plan to launch it with and record against it, or `"none"` to launch it with none; absent takes the craft's own. */
      planId?: string;
      ut?: number;
    }
  | {
      type: "flight-plan-send";
      /** The game save the craft is in, by its folder name. */
      save: string;
      craft: string;
    }
  | {
      type: "flight-plan-carry";
      craft: {
        save: string;
        vesselId: string;
        name: string;
        onPad: boolean;
        launchUt?: number;
      };
    }
  | {
      type: "flight-plans";
      plans: import("@ksp-gonogo/components").FlightPlan[];
      applied: Record<string, string>;
      applies: import("@ksp-gonogo/components").FlightPlanSet["applies"];
      fired: import("@ksp-gonogo/components").FlightPlanSet["fired"];
      latches?: import("@ksp-gonogo/components").FlightPlanSet["latches"];
      unsent?: import("@ksp-gonogo/components").FlightPlanSet["unsent"];
      editorCraft?: import("@ksp-gonogo/components").FlightPlanSet["editorCraft"];
    }
  // Station → host on connect and whenever the user renames the station.
  // Host keys peer id → name for grid attribution and abort reporting.
  // `version` + `buildTime` are optional so a pre-versioned station still
  // wire-compatible: the host treats absence as "unknown".
  | {
      type: "station-info";
      name: string;
      version?: string;
      buildTime?: string;
      // Stable per-device identity. Survives refreshes; the per-session
      // peer id (which the broker sees) is fresh on every load. The host
      // uses this to evict the previous peerId for the same device when a
      // refreshed station rejoins, so the GO/NO-GO list doesn't show the
      // station twice while waiting for the broker to reap the old conn.
      // Optional for back-compat: pre-stationKey clients still work.
      stationKey?: string;
      // Which seat this peer is sitting at. Absent means mission control,
      // matching this message's existing back-compat posture: every client
      // that predates the pilot seat is at a command centre by construction.
      seat?: import("@ksp-gonogo/sitrep-sdk/spine").Seat;
      // The command centre a screen reading the game over its own connection
      // stands at, which the host cannot see. Absent for a station reading
      // through the host, whose centre is its session's.
      centre?: string;
    }
  /* Station → host whenever the local GO/NO-GO vote changes. `null` means no
     GO/NO-GO widget is mounted on that screen, which is also what a screen
     sends when its widget is removed. A screen whose vote is null stays
     listed but is not in the poll: it neither blocks a countdown nor counts
     towards one. `epoch` is the timeline epoch the station's screen showed
     when the vote was cast, so a GO resent after a load the station was away
     for is not counted on the new flight. */
  | { type: "gonogo-vote"; status: "go" | "no-go" | null; epoch?: number }
  /* Host → stations when the poll reads GO: at least one screen has voted GO
     and none has voted NO-GO. `remainingMs` is the time left at the moment
     of sending; a station counts it down from the frame's arrival on its own
     clock, so screens agree whatever their clocks read. */
  | { type: "gonogo-countdown-start"; remainingMs: number }
  /* Host → stations whenever the action the host fires at T-0 changes, and to a
     station as it joins. `label` is the action's display name, or `null` when
     nothing fires. */
  | { type: "gonogo-on-go"; label: string | null }
  /* Host → stations when the operator resets the poll: every vote is cleared
     and a countdown in flight is gone. `reopened` is true when the craft has
     already launched, so the station offers its vote again beside ABORT. */
  | { type: "gonogo-reset"; reopened: boolean }
  // Host → stations when a vote flips to NO-GO during an active countdown or when a station disconnects mid-countdown.
  | {
      type: "gonogo-countdown-cancel";
      reason?: string;
      hold?: import("../goNoGo/notice").CountdownHold;
    }
  /* Host → stations once the action fired at T-0 has been taken or refused,
     after the reset that clears the votes. `action` is its display name, or
     `null` when nothing fires. */
  | {
      type: "gonogo-outcome";
      action: string | null;
      sent: boolean;
      /** The sentence saying why a T-0 action was not sent, when the game or the stream refused it. */
      why?: string;
    }
  // Station → host after launch, when the operator hits the big red ABORT
  // button. Host re-sends the action group execution for `f.abort`. `epoch` is
  // the timeline epoch the station's screen showed when it was pressed.
  | { type: "gonogo-abort"; epoch?: number }
  // Host → stations: someone triggered the abort. Carries the name so all
  // screens can show who did it.
  | { type: "gonogo-abort-notify"; stationName: string; t: number }
  // Push-to-main: a station mirrors one of its widgets onto the main
  // screen's modal dashboard. Config is passed through to the main's
  // registered component; input mappings stay station-local. `width` and
  // `height` are the widget's grid units on the station's grid, the main
  // modal uses them as the ideal size and scales uniformly if it can't
  // fit everything without scrolling.
  | {
      type: "widget-push";
      widgetInstanceId: string;
      componentId: string;
      config: Record<string, unknown>;
      width: number;
      height: number;
    }
  | { type: "widget-recall"; widgetInstanceId: string }
  // Internal mission alarms. The main screen owns the canonical list and
  // warp-step ladder; stations get a live snapshot and can add/update/
  // delete entries.
  // Host → stations: full snapshot on every change (alarms list, observed
  // warp state, unscheduled-warp flag). Not incremental: the list is
  // small and the round-trips are rare.
  | {
      type: "alarm-snapshot";
      snapshot: AlarmSnapshot;
    }
  // Host → stations: one-shot fire event at the alarm's UT. Lets clients
  // flash a visible cue without waiting for the next snapshot.
  | { type: "alarm-fired"; id: string; name: string; ut: number }
  // Station → host: create a new alarm. v2 carries a typed `trigger`
  // (time or threshold). Host returns a fresh id in the next snapshot.
  // `onFire` is optional; an empty array (or omission) means "no side
  // effect". On `alarm-update.patch`, an empty array is the clear sentinel
  // and `undefined` leaves the field unchanged.
  | {
      type: "alarm-add";
      name: string;
      notes?: string;
      trigger: import("../alarms/types").AlarmTrigger;
      // Present when an Uplink widget on the station asked for the alarm rather
      // than the operator. Carried so the row reads the same on both screens:
      // without it an alarm an Uplink requested from a station would arrive
      // anonymous, and the host's dedupe would have nothing to key on.
      requestedBy?: import("../alarms/types").AlarmRequestedBy;
      /** The event a station's warp-to choice set the alarm for, which the host keeps to one row. */
      eventKey?: string;
      onFire?: import("../alarms/types").AlarmFireAction[];
    }
  | {
      type: "alarm-update";
      id: string;
      patch: {
        name?: string;
        notes?: string;
        trigger?: import("../alarms/types").AlarmTrigger;
        onFire?: import("../alarms/types").AlarmFireAction[];
      };
    }
  | { type: "alarm-delete"; id: string }
  // Station → host: user dismissed a fired alarm. No-op on the host if the
  // alarm has already been ack'd (or doesn't exist), so two stations racing
  // to dismiss the same alarm collapse to a single removal.
  | { type: "alarm-acknowledge"; id: string }
  // Station → host: user dismissed the "unscheduled warp" warning.
  | { type: "alarm-ack-unscheduled-warp" }
  // Station → host: user pressed a warp control on the station dashboard.
  // The host records the requested index so the unscheduled-warp detector
  // doesn't false-positive on a legitimate station-initiated change.
  | { type: "alarm-warp-intent"; index: number }
  // Screen → host: an alarm banner control not about one alarm; `seconds` is the warp-margin value.
  | {
      type: "alarm-control";
      action:
        | "acknowledge-cancelled"
        | "warp-to-begin"
        | "warp-to-first-signal"
        | "warp-to-cancel"
        | "warp-margin";
      seconds?: number;
    }
  // ──────────────────────────────────────────────────────────────────────
  // Maneuver-planner conditional triggers. Host owns the canonical list,
  // observes the chosen telemetry key on each tick, and dispatches the
  // burn when the threshold first holds. Stations get the full snapshot
  // on every change; arming and cancelling is request-only.
  // ──────────────────────────────────────────────────────────────────────
  | {
      type: "trigger-snapshot";
      snapshot: import("@ksp-gonogo/components").TriggerSnapshot;
    }
  | {
      type: "trigger-arm";
      dataKey: string;
      op: import("@ksp-gonogo/components").ThresholdOp;
      value: number;
      inputs: import("@ksp-gonogo/components").FrozenPlanInputs;
    }
  | { type: "trigger-cancel"; id: string }
  // ──────────────────────────────────────────────────────────────────────
  // Default mode is "broadcast-all" so a station on an old bundle still
  // receives every key. A v2 station immediately sends `peer-data-mode`
  // with `mode: "selective"` after handshake, and follows up with
  // `peer-data-subscribe` for keys its widgets care about. The host
  // gates per-peer sends on the union of that peer's subscribed keys.
  // ──────────────────────────────────────────────────────────────────────
  | { type: "peer-data-mode"; mode: "selective" | "broadcast-all" }
  | {
      type: "peer-data-subscribe";
      sourceId: string;
      keys: string[];
    }
  | {
      type: "peer-data-unsubscribe";
      sourceId: string;
      keys: string[];
    }
  // ──────────────────────────────────────────────────────────────────────
  // Flight history RPC. Stations call into the host's BufferedDataSource
  // through `flight-rpc-request`; the host replies with `flight-rpc-response`
  // keyed by `requestId`. `flight-change` is a host → station push so
  // station-side `useFlight()` mirrors the main screen's current flight.
  // ──────────────────────────────────────────────────────────────────────
  | {
      type: "flight-rpc-request";
      requestId: string;
      op: FlightRpcOp;
    }
  | {
      type: "flight-rpc-response";
      requestId: string;
      result?: unknown;
      error?: string;
    }
  | { type: "flight-change"; flight: FlightRecord | null }
  // Host → stations whenever the persisted flight list could have changed
  // shape (mutation by either side). Empty payload, recipients reload via
  // their own `listFlights()`. Stations get this on their own mutations
  // too so the modal stays consistent without the station having to
  // optimistically reload after every RPC.
  | { type: "flight-list-changed" }
  // ──────────────────────────────────────────────────────────────────────
  // Mission notes: the host owns one list per command centre and sends each
  // station the list of the centre it stands at, in full, on every change.
  // Stations send mutations as `note-add`, `note-update`, `note-delete`,
  // `note-reorder`; the host applies them and answers the sender with
  // `note-result`. Templated `{{key.path}}` tags inside `body` are
  // resolved client-side at render time against the local data feed.
  // ──────────────────────────────────────────────────────────────────────
  | {
      type: "notes-snapshot";
      snapshot: import("../notes/types").NotesSnapshot;
    }
  | { type: "note-add"; ref: string; body: string }
  | {
      type: "note-update";
      ref: string;
      id: string;
      body: string;
      baseVersion: number;
    }
  | { type: "note-delete"; ref: string; id: string; baseVersion: number }
  | {
      type: "note-reorder";
      ref: string;
      id: string;
      afterId: string | null;
      baseVersion: number;
    }
  // Host → the one station that sent the mutation `ref`. A refusal carries
  // the note as the host now holds it, or null when it no longer exists.
  | {
      type: "note-result";
      ref: string;
      ok: boolean;
      current?: import("../notes/types").Note | null;
      /** Refused because the main screen has not approved this station yet. */
      awaitingApproval?: true;
    }

  // ──────────────────────────────────────────────────────────────────────
  // Sitrep telemetry-stream forwarding. The host taps its own
  // TelemetryClient (SitrepPeerRelay, one live subscriber to the mod,
  // never a second connection) and relays every `stream-data`/`event`
  // frame it receives VERBATIM to connected stations, wrapped here. No
  // re-timestamping: `message.meta.validAt`/`deliveredAt` are the exact
  // values the mod computed for the HOST's own vantage, so a station's
  // TimelineStore/ViewClock fits the identical UT<->wall observations the
  // host's own clock did.
  // v1 is eager broadcast-all (mirrors this file's existing
  // `peer-data-mode` broadcast-all default): every carried topic is sent
  // to every connected station unconditionally; there is no
  // sitrep-subscribe/unsubscribe pair yet.
  // ──────────────────────────────────────────────────────────────────────
  | {
      type: "sitrep-frame";
      message: import("@ksp-gonogo/sitrep-sdk").ServerMessage;
      /** Set when numbers the packer cannot write ride in `message` as tagged strings (see `wideNumbers.ts`). */
      wide?: true;
      /** Set on a frame replayed from the host's history, which describes the past and is not the newest word on the link. */
      replay?: true;
      /** The host's `Date.now()` as it sent the frame, from which a station reads how far frames queue on the way. */
      sentAt?: number;
    }
  // Host -> station: the host's own stream restarted from a new game process,
  // whose timeline epoch counts from zero. A station's store refuses frames
  // from an epoch below the one it holds, so the station rebuilds its client
  // and store and subscribes again.
  | { type: "sitrep-reset" }
  // Host -> station: whether the host's own stream to the mod is open. A
  // station's commands go to the mod through the host, so with the host's
  // stream down they cannot be sent, and the station greys its command
  // controls the way the host does.
  | { type: "sitrep-link"; connected: boolean }
  // Station -> host: what this station's mounted widgets are reading. A
  // station's own widgets are the only thing that knows what a station needs,
  // and they know it at mount time, so the subscribe call a widget already
  // makes IS the request; nothing declares a topic ahead of time. The host
  // refcounts these across connections and holds a matching subscription on
  // its own client, so a topic is pulled from the mod while any screen reads
  // it and not otherwise.
  //
  // Re-sent in full on every fresh connection, exactly as
  // `WebSocketTransport` re-subscribes its live topics on every socket open:
  // the host's per-connection claims die with the old `DataConnection`.
  //
  // `sitrep-set-vantage` below: the host holds one upstream session PER
  // vantage anything asks for, so the mod stays one-vantage-per-session while
  // a relay message can give different peers different vantages.
  | {
      type: "sitrep-subscribe";
      topic: string;
    }
  // Peer -> host: observe from `vantage` instead of the host's own vantage.
  // A pilot asks for the craft it is aboard so its instruments run at that
  // craft's light-time rather than the ground's; a peer that never asks reads
  // the host's, which is what every station did before this existed.
  //
  // `null` hands the connection back to the host's session. Sent on connect
  // and on every change, and re-sent on reconnect for the same reason
  // `sitrep-subscribe` is: the host's per-connection state dies with the old
  // `DataConnection`.
  | {
      type: "sitrep-set-vantage";
      vantage: string | null;
    }
  | {
      type: "sitrep-unsubscribe";
      topic: string;
    }
  // Station -> host: the rate tier this station's widgets ask for on a topic it
  // has subscribed. The host asks the mod for the fastest tier any screen asks
  // for. Re-sent after the subscribes on every fresh connection, for the reason
  // `sitrep-subscribe` is.
  // Station -> host: how this station is keeping up, every two seconds while
  // connected. The host lowers the rate it sends the station fast Topics at
  // when the station falls behind (`stationPace.ts`).
  | {
      type: "station-pace";
      /** How late the station's timers fire, in milliseconds. */
      loopLagMs: number;
      /** How long the station takes to draw a frame, in milliseconds. */
      frameMs: number;
      /** How much longer the latest frame took to arrive than the quickest one recently, in milliseconds. */
      backlogMs: number;
    }
  | {
      type: "sitrep-set-rate";
      topic: string;
      tier: import("@ksp-gonogo/sitrep-sdk").DataRateTier;
    }
  // Station -> host: the frames of `topic` with `validAt` in `[fromUt, toUt]`,
  // for a chart that draws further back than the station keeps. The station
  // holds only the window its widgets draw; the host holds the full run.
  | {
      type: "sitrep-history-request";
      /** The station's own correlation key, echoed on the response. */
      id: string;
      topic: string;
      fromUt: number;
      toUt: number;
    }
  // Host -> station: the answer to one `sitrep-history-request`, oldest first.
  // Empty when the host holds nothing in the range or the station reads from a
  // vantage the host keeps no run for.
  | {
      type: "sitrep-history-response";
      id: string;
      /** The frames as JSON text (see `packedHistory.ts`). Absent for frames that hold bytes, which go in `frames`. */
      json?: Uint8Array;
      /** Set when `json` is gzipped. */
      gzipped?: true;
      /** The frames themselves, for an answer JSON text cannot carry. */
      frames?: import("@ksp-gonogo/sitrep-sdk").StreamData<unknown>[];
      /** Set when numbers the link cannot write ride in `json` or `frames` as tagged strings (see `wideNumbers.ts`). */
      wide?: true;
    }
  // Station -> host: fire a mapped Sitrep command (`useCommand`'s carried
  // branch) through the host's own live TelemetryClient, the host is the
  // only thing that ever talks to the mod server, so this is a one-way
  // pass-through, not a second dispatch origin. Correlated by the
  // STATION's own `TelemetryClient`-minted `requestId` (the `cN` counter
  // already embedded in the `command-request` the station's `PeerTransport`
  // is asked to send), reused as the PeerJS correlation key rather than
  // inventing a second id; safe because the host always replies
  // per-connection (`conn.send`), never `broadcast`, so two stations'
  // independently-counted `"c0"`s never cross paths.
  | {
      type: "sitrep-command-request";
      requestId: string;
      command: string;
      label: string;
      topic: string;
      /**
       * Per-call vantage override, already a field on the mod's own
       * `CommandRequest`: `""` means the session vantage, `"meta"` pins instant
       * dispatch. Carried across the hop so a station's override survives
       * instead of silently re-defaulting to the host's.
       */
      vantage?: string;
      /**
       * What this station had last received from the mod. Carried across the
       * hop because the host re-dispatches through its own client, whose run,
       * timeline and vessel are always current, and the mod has to judge the
       * station's own view of them.
       */
      seenBootId?: string;
      seenEpoch?: number;
      seenVesselId?: string;
      args: unknown;
    }
  // Station -> host: several commands sent together, which the host dispatches
  // as one `command-group` so they stay one message to the mod. Each member
  // keeps the station's own request id and is answered under it by the same
  // `sitrep-command-response` and `sitrep-command-error` frames a command sent
  // alone is.
  | {
      type: "sitrep-command-group";
      groupId: string;
      /** The vantage every member is sent from, as on `sitrep-command-request`. */
      vantage?: string;
      members: {
        requestId: string;
        command: string;
        label: string;
        topic: string;
        /** As on `sitrep-command-request`. */
        seenBootId?: string;
        seenEpoch?: number;
        seenVesselId?: string;
        args: unknown;
      }[];
    }
  // Station -> host: the station's commands still waiting on an answer after
  // its link dropped or its page reloaded. The host answers each id under the
  // frames above, once, on the connection that sent this.
  | {
      type: "sitrep-claim";
      requestIds: string[];
    }
  | {
      /**
       * Carries a refusal as well as a success, in the mod's own shape
       * (`CommandResult` with `success: false`): the mod refuses on its response
       * channel, so the host does too, and the station's `TelemetryClient`
       * reaches `refused` down the same branch the host's did. Sent as an error
       * instead, a refusal arrived stripped to `code` and `message`, losing the
       * typed reason and the numbers behind it. See
       * `PeerHostService.handleSitrepCommand`.
       */
      type: "sitrep-command-response";
      requestId: string;
      result: unknown;
      /** The points of a path answer's paths, taken out of `result` by `packPaths`. It arrives as an `ArrayBuffer`. */
      points?: Uint8Array;
      meta: import("@ksp-gonogo/sitrep-sdk").Meta;
    }
  | {
      /**
       * The mod accepted a station's command for its flight to the craft: the
       * mod's own `command-accepted` frame, relayed under the station's request
       * id, so the station times its loss deadline from the mod's figures and
       * hears any warning the mod accepted it with.
       */
      type: "sitrep-command-accepted";
      requestId: string;
      oneWaySeconds?: number;
      predictedReplyUt?: number;
      expiresAtUt?: number;
      warning?: string;
    }
  | {
      /**
       * The host could not get an answer: no live client, the dispatch machinery
       * broke, the host's own transport gave up. Never a refusal, which is an
       * answer and travels above.
       */
      type: "sitrep-command-error";
      requestId: string;
      code: string;
      message: string;
    }
  // ──────────────────────────────────────────────────────────────────────
  // D6: Uplink bundle-byte conduit. A station has no route to an Uplink's
  // author host (see the app's "main screen is the sole KSP/author-host
  // consumer" constraint): the loader's `fetchBytes(url)` seam
  // (packages/app/src/uplinks/loader.ts) must go through the host instead
  // of a direct `fetch(bundleUrl)` on a station. The host downloads each
  // bundleUrl ONCE (`BundleFetchCache`, see
  // `PeerHostService.handleUplinkBundleRequest`), SHA-256-verifies it
  // against the requester's `expectedHash`, and redistributes the SAME
  // verified bytes to every station that asks for that url.
  // requestId-correlated like `query-range-*`/`uplink-relay-*`.
  //
  // Wire shape: `bytes` is sent as a raw `Uint8Array` and arrives as an
  // `ArrayBuffer`, NOT base64: PeerJS's default "binary" serialization
  // (BinaryPack) packs a `Uint8Array` natively and unpacks it as a plain
  // `ArrayBuffer`; base64 would only add ~33%
  // overhead on a channel that already carries binary natively. A fetch or
  // hash-mismatch failure is a distinct `error` variant (no `bytes`) rather
  // than a thrown exception on the wire, same convention as
  // `query-range-response`/`flight-rpc-response`.
  // ──────────────────────────────────────────────────────────────────────
  | {
      type: "uplink-bundle-request";
      requestId: string;
      bundleUrl: string;
      expectedHash: string;
      /**
       * The base path the requesting station's app is served under (`/rc/` on
       * the hosted site). A same-origin `bundleUrl` is written against it, and
       * the host serves the same files under its own base, so the host swaps
       * one for the other before it fetches.
       */
      appBase?: string;
    }
  /*
   * Sent just before an `uplink-bundle-response` that carries bytes. PeerJS
   * delivers a large message only once its last piece is in, so this is how a
   * station knows the size of what is arriving and can count the pieces
   * against it. Nothing else is sent between the two.
   */
  | {
      type: "uplink-bundle-size";
      requestId: string;
      byteLength: number;
    }
  | {
      type: "uplink-bundle-response";
      requestId: string;
      bytes?: Uint8Array | ArrayBuffer;
      error?: string;
    }
  /*
   * The manifest that sits beside a third-party client bundle. Its url can be
   * a development address only the main screen's network reaches, so a station
   * asks the main screen for the parsed document instead of fetching it.
   */
  | {
      type: "uplink-manifest-request";
      requestId: string;
      manifestUrl: string;
      /** The base path the station's app is served under, as on `uplink-bundle-request`. */
      appBase?: string;
    }
  | {
      type: "uplink-manifest-response";
      requestId: string;
      manifest?: unknown;
      error?: string;
    };

/**
 * A frame off a peer data channel as a protocol message, and `null` for
 * anything that does not carry a `type` to dispatch on.
 *
 * PeerJS hands `data` through as `unknown`: the channel is a pipe and the
 * sender is another browser, so nothing on this side has checked what arrived.
 * A frame with no `type` reaches no handler, and dropping it here is the same
 * outcome the dispatcher's default arm reaches, stated once.
 */
/** How often the host sends a station a `host-heartbeat`. */
export const HOST_HEARTBEAT_MS = 2_000;

/** How long a station goes without hearing the host before it reports the link lost. */
export const HOST_SILENCE_MS = 6_000;

export function asPeerMessage(raw: unknown): PeerMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  return typeof Reflect.get(raw, "type") === "string"
    ? (raw as PeerMessage)
    : null;
}
