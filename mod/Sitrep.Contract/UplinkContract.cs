using System;
using System.Collections.Generic;
#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract
{
    /// <summary>
    /// How a channel's samples are delivered to a client.
    /// <see cref="LossyLatest"/> is the default: a client that falls behind
    /// receives only the freshest sample per topic. <see cref="ReliableOrdered"/>
    /// delivers every sample, in order, and never coalesces one away: kOS
    /// terminal output needs it, because a dropped keystroke is wrong in a way
    /// a dropped telemetry tick is not.
    /// </summary>
    /// <category>Channels and emission</category>
    public enum Delivery
    {
        /// <summary>Coalesced to the freshest sample per topic; an older sample not yet sent is dropped.</summary>
        LossyLatest,

        /// <summary>Every sample delivered, in the order it was published, none coalesced away.</summary>
        ReliableOrdered,
    }

    /// <summary>
    /// Whether a channel or command rides the signal delay signal delay,
    /// declared per channel and per command rather than inferred from a topic
    /// name. Everything is <see cref="Delayed"/> unless it is a ground-side
    /// fact with no analogue in flight, such as <c>scansat.available</c>
    /// (whether SCANsat is installed at all), which is <see cref="TrueNow"/>.
    ///
    /// <para>One enum serves both directions, because it is one question: is
    /// this datum's subject aboard a craft across the gap, or here on the
    /// ground. A channel declares it on <see cref="ChannelDeclaration.Delay"/>
    /// and a command on <see cref="SitrepCommandAttribute.Delay"/>, and the
    /// same subject gets the same value both ways round: <c>time.warp</c> is a
    /// <see cref="TrueNow"/> channel and <c>time.setWarpIndex</c> a
    /// <see cref="TrueNow"/> command, and the <c>alarm.scet.*</c> channels and
    /// the commands that set those alarms likewise.</para>
    /// </summary>
    /// <category>Channels and emission</category>
    public enum DelayRole
    {
        /// <summary>Delivered after the one-way signal delay between the subject and the command centre, and withheld while the subject is out of contact.</summary>
        Delayed,

        /// <summary>Delivered immediately, bypassing the signal delay and any loss of contact.</summary>
        TrueNow,
    }

    /// <summary>
    /// How a channel's samples relate in time, which decides what a reader may do
    /// between two of them: draw a line, hold a step, or neither.
    ///
    /// <para>Every <see cref="ChannelDeclaration"/> states one, and a value may
    /// override it with <see cref="SitrepSampleKindAttribute"/> where it differs
    /// from the channel around it.</para>
    /// </summary>
    /// <category>Channels and emission</category>
    public enum SampleKind
    {
        /// <summary>The value moves between samples. A reader may draw a line between two, interpolate, and carry it forward with a model where one is declared.</summary>
        Continuous,

        /// <summary>The value stands until the next sample changes it. A reader draws a step and never interpolates.</summary>
        Discrete,

        /// <summary>Each sample is one occurrence at its own time. A reader draws points and never a line or a step, and nothing carries it forward.</summary>
        Event,
    }

    /// <summary>
    /// Where a command came from, as a handler registered with
    /// <see cref="IUplinkHost.AddSessionCommandHandler{TArgs,TResult}"/> sees it.
    /// </summary>
    /// <category>Channels and emission</category>
    public sealed class CommandOrigin
    {
        /// <summary>
        /// The id of the connection that sent the command, the same value a
        /// <see cref="ViewerContext.SessionId"/> carries for that connection, or
        /// empty when the command did not come from a client session.
        /// </summary>
        public string SessionId { get; }

        /// <summary>
        /// The correlation id the sender gave the command, or empty when it gave
        /// none. The sender chose it, so it identifies the command for the
        /// sender's own bookkeeping and proves nothing about who sent it.
        /// </summary>
        public string RequestId { get; }

        /// <summary>Creates an origin for a command sent by session <paramref name="sessionId"/>.</summary>
        public CommandOrigin(string sessionId, string requestId)
        {
            SessionId = sessionId;
            RequestId = requestId;
        }
    }

    /// <summary>
    /// The session a frame is about to reach, as a
    /// <see cref="ChannelDeclaration.ViewerFilter"/> sees it.
    /// </summary>
    /// <category>Channels and emission</category>
    public sealed class ViewerContext
    {
        /// <summary>
        /// The command centre the session observes from, as a
        /// <c>commandCentre.roster</c> id (<c>"ground:&lt;name&gt;"</c>,
        /// <c>"vessel:&lt;guid&gt;"</c>): the one it chose, or Gonogo's
        /// default for a connection that has not chosen.
        /// </summary>
        public string Vantage { get; }

        /// <summary>
        /// The connection's own id, opaque and stable for as long as it stays
        /// connected: for a filter that keeps what this session itself caused,
        /// such as a command it sent from another vantage.
        /// </summary>
        public string SessionId { get; }

        /// <summary>Creates a context for session <paramref name="sessionId"/> at <paramref name="vantage"/>.</summary>
        public ViewerContext(string vantage, string sessionId)
        {
            Vantage = vantage;
            SessionId = sessionId;
        }
    }

    /// <summary>
    /// One channel an Uplink declares in its <see cref="UplinkManifest"/>. The
    /// declaration, not the call that registers the channel's source, is what
    /// sets its <see cref="Delivery"/>, <see cref="Emission"/> and
    /// <see cref="Delay"/>, and a source registered for a topic with no
    /// declaration is refused.
    /// <internal>
    /// ChannelEngine.AddChannelSource looks the declaration up by Topic when
    /// the Uplink calls it during Register.
    /// </internal>
    /// </summary>
    /// <category>Channels and emission</category>
    /// <categoryDescription>
    /// How an Uplink declares a channel and feeds it: its delivery and delay role,
    /// when a changed value is worth sending, and the samplers, publishers and
    /// dynamic namespaces that put values on it. Read here when adding a channel to
    /// an <see cref="UplinkManifest"/> or when one emits too often or too rarely.
    /// </categoryDescription>
    public sealed class ChannelDeclaration
    {
        /// <summary>
        /// The channel's topic id, such as <c>vessel.flight</c>. For a template
        /// passed to <see cref="IUplinkHost.RegisterDynamicNamespace"/> this is
        /// ignored: every concrete topic under the namespace gets its own.
        /// </summary>
        public string Topic { get; set; } = "";

        /// <summary>
        /// How the channel's samples reach a client. Defaults to
        /// <see cref="Delivery.LossyLatest"/>.
        /// </summary>
        public Delivery Delivery { get; set; } = Delivery.LossyLatest;

        /// <summary>
        /// When Gonogo puts a sample for this channel on the wire: its
        /// cadence, deadband and keyframe rules. Required: there is no default,
        /// so every declaration must set one.
        /// </summary>
        public EmissionPolicy Emission { get; set; } = null!;

        /// <summary>
        /// Whether this channel rides the signal delay signal delay. Defaults to
        /// <see cref="DelayRole.Delayed"/>, the same default a command takes on
        /// <see cref="SitrepCommandAttribute.Delay"/>. Set it explicitly on every
        /// declaration, so the disposition can be read off the declaration
        /// rather than inferred from the default.
        /// </summary>
        public DelayRole Delay { get; set; } = DelayRole.Delayed;

        /// <summary>
        /// How the channel's samples relate in time. Required, with no default:
        /// whether a reader may draw between two samples is a fact about the
        /// channel that only its author knows. A value that differs from it
        /// declares its own with <see cref="SitrepSampleKindAttribute"/>.
        /// </summary>
        public required SampleKind Kind { get; set; }

        /// <summary>
        /// What this save must have unlocked before the channel can carry
        /// anything: the same requirement descriptors a command declares,
        /// resolved by the same evaluators, and published per channel on
        /// <c>system.uplink.gates</c>, so a client can name the missing tech or
        /// building instead of drawing an empty value.
        ///
        /// <para>State it on every declaration, <see cref="Requirement.None"/>
        /// for a channel nothing in the game gates. Most channels have no gate, and an explicit None is what shows that was decided rather
        /// than forgotten.</para>
        ///
        /// <para>A channel's requirement is evaluated with no arguments, so it
        /// may not declare <see cref="CommandRequirement.Needs"/>, with one
        /// exception: a dynamic namespace's requirement may need
        /// <see cref="ChannelArguments.SubTopic"/>. It is then evaluated for
        /// each subscribed topic under the namespace and published under that
        /// full topic, beside the namespace's own entry.</para>
        /// <internal>
        /// Null is read as None, so an Uplink built against an older Minor
        /// loads unchanged; core's own declarations are held to stating it by
        /// ChannelRequiresDeclaredTests.
        /// </internal>
        /// </summary>
        public CommandRequirement[]? Requires { get; set; }

        /// <summary>
        /// Opt-in for a channel that is legitimately empty from its very first
        /// tick (<c>vessel.target</c> with no target selected, <c>vessel.dock</c>
        /// with no docking port aligned, <c>vessel.crew</c> with no crew
        /// aboard): a real, present subject whose value can simply be null, as
        /// opposed to "no subject yet" (the main menu, or before the flight
        /// scene is ready).
        ///
        /// <para>With the default <c>false</c>, a null from a channel that has
        /// never emitted a real value is not sent, so the client never learns
        /// the channel is empty and keeps waiting for its first value. Set
        /// <c>true</c>, the first null is sent as a confirmed-empty sample (a
        /// null payload), so the client can show that there is no data rather
        /// than that it is still waiting.</para>
        /// </summary>
        public bool AbsenceIsData { get; set; } = false;

        /// <summary>
        /// The opposite reading of the same null, for a channel whose subject
        /// keeps existing while the game stops being able to report it: a null
        /// from the channel's source means "no reading available", never
        /// "confirmed nothing", so Gonogo sends neither a value nor an empty
        /// sample and the channel goes quiet.
        ///
        /// <para>The client reads that silence as a held value: missed
        /// keyframes move the topic's <c>Reading</c> to the state that carries
        /// the last real observation and the UT it was made at, and a
        /// subscriber that connects during the silence is served that same last
        /// sample stamped <see cref="Staleness.Held"/>. A confirmed-empty
        /// sample would instead assert that the subject has no value, which for
        /// <c>career.facilities</c> means telling an operator in orbit that the
        /// space centre they built has no buildings.</para>
        ///
        /// <para>Contradicts <see cref="AbsenceIsData"/>, which says a null is a
        /// real absence worth announcing. If both are set this one wins,
        /// because a channel that cannot be read has nothing to announce.
        /// Defaults to <c>false</c>.</para>
        /// </summary>
        public bool NullIsUnreadable { get; set; } = false;

        /// <summary>
        /// Opt in to the binary lane (<see cref="BinaryLane"/>): this channel's
        /// payload is opaque bytes, and Gonogo sends it as a
        /// <see cref="StreamBinary"/> frame instead of JSON-encoding it into a
        /// <c>stream-data</c> envelope.
        ///
        /// <para>The source must then return either a single <c>byte[]</c> or an
        /// ordered collection of them (the batch form, and the one to prefer:
        /// the per-frame envelope is what costs, not the bytes). Anything else
        /// disables the owning Uplink the same way an unserializable JSON
        /// payload does.</para>
        ///
        /// <para>The binary lane is used only when this is set. Neither the
        /// payload's type nor the topic name is inspected, so a <c>byte[]</c>
        /// from a channel without it is published as a JSON number array.</para>
        ///
        /// <para>Defaults to <c>false</c>, the JSON envelope.</para>
        /// </summary>
        public bool OpaquePayload { get; set; } = false;

        /// <summary>
        /// Opt-in predicate for a <see cref="Delivery.ReliableOrdered"/>
        /// channel whose samples are a diff stream relative to earlier samples
        /// (the kOS terminal's full-repaint-or-incremental-diff frames) rather
        /// than a sequence of independently meaningful events
        /// (<c>crash.lastCrash</c>). Return <c>true</c> for a sample that is
        /// self-contained.
        ///
        /// <para>When set, a late or returning subscriber's catch-up is the last
        /// delivered sample this predicate accepted, rather than whatever is
        /// latest, which for a diff stream could be a bare diff with no baseline
        /// to apply it to. Null (the default) catches up on the latest
        /// sample.</para>
        /// <internal>
        /// ChannelEngine tracks the last sample already past the reveal gate
        /// (ChannelEngine.FlushReveal) as Courier's per-topic sticky-keyframe
        /// cache entry. Without it a reconnecting kOS terminal renders a
        /// corrupted or black screen.
        /// </internal>
        /// </summary>
        public Func<object?, bool>? IsKeyframe { get; set; }

        /// <summary>
        /// Opt-in per-session filter: given a sample's payload and the session it
        /// is about to reach, returns the payload that session may receive, or
        /// <c>null</c> to withhold the frame from it.
        ///
        /// <para>For a channel whose value is not the same for every viewer: an
        /// alarm armed at one command centre states what that centre is watching,
        /// which another centre could not yet know. Applied on every path a frame
        /// takes to a session, the catch-up on subscribe and every later delivery
        /// alike, so no consumer has to remember to redact.</para>
        ///
        /// <para>Return a new object rather than editing the one passed in: the
        /// same payload goes to every session. A null payload never reaches the
        /// filter. Called off the main thread, so it must not read live game
        /// state. Null (the default) sends every session the same payload.</para>
        ///
        /// <para>This limits what each session is sent but does not secure it: a
        /// session chooses its own vantage.</para>
        /// </summary>
        public Func<object, ViewerContext, object?>? ViewerFilter { get; set; }

        /// <summary>
        /// Declares that topics under this dynamic namespace are keyed by
        /// vessel, <c>&lt;prefix&gt;&lt;guid&gt;.&lt;field&gt;</c>, so each
        /// topic is delayed by its own craft's signal delay. Any namespace that is
        /// per-vessel must set it.
        ///
        /// <para>The default delays every topic by the active vessel's
        /// signal delay, which for anything keyed by vessel is wrong in the
        /// direction that leaks: a Munar base's payload arrives at the delay of
        /// whatever craft the player happens to be flying, usually shorter.
        /// Nothing goes missing and nothing reports an error; the value simply
        /// turns up early.</para>
        ///
        /// <para>This is the same routing a craft's <c>trackingStation.vessel.</c> topics get,
        /// available to any Uplink that declares it. Ignored on a static channel
        /// declaration, whose one topic is not keyed by anything.</para>
        /// <internal>
        /// Recorded under that craft's own Courier node rather than the single
        /// main node. No test that asserts a payload arrived can see the
        /// default's failure.
        /// </internal>
        /// </summary>
        public bool PerVesselNode { get; set; } = false;

        /// <summary>
        /// Turns this namespace's key segment into the id of the vessel that
        /// owns it, for a namespace whose key is not itself a vessel id.
        ///
        /// <para>Without this, <see cref="PerVesselNode"/> reads the segment
        /// after the prefix as a vessel id. That is right for a namespace keyed
        /// by craft and wrong for one keyed by anything else: a namespace keyed
        /// by, say, a processor id would resolve to a vessel no delay is ever
        /// measured for, a quieter failure than the wrong delay. Null keeps the
        /// segment-is-the-id reading.</para>
        ///
        /// <para>Return null for a key that cannot be placed yet, and its readings
        /// are held and commands to it refused until it can be. The active craft's
        /// delay is never used in its place. Never invent an id: a vessel with no
        /// measured delay is held, not timed.</para>
        ///
        /// <para><b>Must not read live game state.</b> It is called off the main
        /// thread while resolving a topic, and a Unity read from there throws.
        /// Maintain a snapshot during the Uplink's own main-thread pass and have
        /// this read that.</para>
        /// </summary>
        public Func<string, string?>? VesselIdForKey { get; set; }

        /// <summary>
        /// Declares that topics under this dynamic namespace are keyed by lens,
        /// <c>&lt;prefix&gt;&lt;key&gt;.&lt;field&gt;</c>, so each topic, and any
        /// command whose Subject names one, takes the delay from the command
        /// centre to the place that lens stands: a ground station, or a craft.
        /// Requires <see cref="LensSiteForKey"/>.
        ///
        /// <para>Without it a lens on a craft or at a ground station is delayed
        /// as the active craft, so a probe lens at Duna is aimed at KSC's near-zero
        /// delay, and a lens at a ground station has no delay at all. Useful for a
        /// camera Uplink whose commands must reach each lens after the delay
        /// to that lens. Cannot be combined with <see cref="PerVesselNode"/> or
        /// <see cref="HeldAtHome"/>.</para>
        /// </summary>
        public bool PerLensNode { get; set; } = false;

        /// <summary>
        /// Turns a lens key into the id of the command centre the lens stands at:
        /// <c>"ground:&lt;name&gt;"</c> for a lens at a ground station, or
        /// <c>"vessel:&lt;guid&gt;"</c> for a lens on a craft, the same ids
        /// <c>commandCentre.roster</c> lists. Return null for a key that cannot be
        /// placed yet: no delay to that lens is known, so its readings are held
        /// and a command naming it is refused until it is placed.
        ///
        /// <para>A placed lens is held and refused the same way while no delay to
        /// its site is known from the centre concerned: a ground station with no
        /// route from it, or a craft no link to it has been measured for. A
        /// centre commanding a lens at its own site has no delay.</para>
        ///
        /// <para><b>Must not read live game state.</b> It is called off the main
        /// thread while resolving a topic, so maintain a snapshot during the
        /// Uplink's own main-thread pass and have this read that.</para>
        /// </summary>
        public Func<string, string?>? LensSiteForKey { get; set; }

        /// <summary>
        /// Whether this channel's samples are held aboard the subject through a
        /// loss of signal and replayed on reacquisition, rather than discarded.
        ///
        /// <para>Defaults to <c>true</c>, following from <see cref="Delay"/>:
        /// <see cref="DelayRole.Delayed"/> already asserts the channel carries a
        /// flight-side fact that ground learns at signal delay, and a flight-side
        /// fact is one the craft's own instruments produced and could have
        /// written down. A <see cref="DelayRole.TrueNow"/> channel is never
        /// withheld, so there is nothing to hold and this has no effect on
        /// it.</para>
        ///
        /// <para>Set it <c>false</c> for a <see cref="DelayRole.Delayed"/>
        /// channel whose value was never aboard: the session's warp rate, the
        /// game's calendar, a roster of every other craft in the universe.
        /// Replaying those would have the craft dump a recording of facts it
        /// could not observe. A non-recording channel is not silent about the
        /// outage: its first post-blackout sample carries <see
        /// cref="Meta.GapSinceUt"/>, so the hole is stated rather than drawn
        /// through.</para>
        /// </summary>
        public bool Recordable { get; set; } = true;

        /// <summary>
        /// Whether this channel describes whichever craft is active, so that every
        /// craft keeps its own record of it. Each reading is kept with the craft it
        /// describes and reaches each command centre after that craft's own signal
        /// delay, and a screen reading the channel is shown the active craft's
        /// record, which moves with a switch of craft at once. Useful for a
        /// channel that reads the active craft's own systems, so a switch shows
        /// what the new craft last sent rather than nothing.
        ///
        /// <para>A reading published with <see cref="IChannelPublisher.Publish"/>
        /// is the active craft's. A reading of another craft is published with
        /// <see cref="ICraftReadingPublisher.PublishFor"/>, on the same publisher,
        /// and is kept whether or not any screen reads the channel.</para>
        ///
        /// <para>Only for a <see cref="DelayRole.Delayed"/> channel on no node of
        /// its own: it cannot be combined with <see cref="PerVesselNode"/>,
        /// <see cref="PerLensNode"/> or <see cref="HeldAtHome"/>.</para>
        /// </summary>
        public bool FollowsActiveCraft { get; set; } = false;

        /// <summary> Declares that this channel's value is a fact held at the
        /// home command (the career ledger, the space centre's facilities and
        /// rosters) rather than aboard a craft. Each command centre learns a
        /// change after its own delay to home: a ground centre at effectively
        /// zero over the ground network, a crewed vessel after its path home,
        /// the same seconds a currency award from that vessel waits to reach
        /// the ledger in the first place.
        ///
        /// <para>Requires <see cref="Delay"/> to be <see
        /// cref="DelayRole.Delayed"/>. A <see cref="DelayRole.TrueNow"/>
        /// channel reaches every command centre at once, which contradicts
        /// this flag, so Gonogo refuses an Uplink that declares both. On a dynamic
        /// namespace template it holds every topic under the prefix at home, and
        /// the template cannot also declare <see cref="PerVesselNode"/>, which
        /// records on a craft's own node.</para>
        ///
        /// <para>Never frozen by a blackout. The home command cannot lose
        /// contact with its own ledger, so an out-of-contact active vessel does
        /// not withhold it; a craft that cannot reach home learns nothing new
        /// until it can.</para>
        ///
        /// <para>Defaults to <c>false</c>.</para>
        /// </summary>
        public bool HeldAtHome { get; set; } = false;

        /// <summary>
        /// Declares that a value of this channel, once it has been delivered, is
        /// a record the home command holds, such as a map a craft has scanned
        /// and downlinked. The channel is still read at the active craft's
        /// delay, and a value the craft has not yet sent home is not in it.
        /// Useful for a channel whose values stay true when the craft that made
        /// them is not the one on screen: a mode that answers for a craft, such
        /// as the Planning mode of the vehicle editor, leaves these Topics to the
        /// live game and does not mark them "not known". A change of active craft
        /// leaves the value standing for the same reason.
        ///
        /// <para>Has no effect on a <see cref="DelayRole.TrueNow"/> channel or a
        /// <see cref="HeldAtHome"/> one, which a mode already leaves to the live
        /// game. On a dynamic namespace template it covers every topic under the
        /// prefix.</para>
        ///
        /// <para>Defaults to <c>false</c>.</para>
        /// </summary>
        public bool KeptAtHome { get; set; } = false;

        /// <summary>
        /// Whether each command centre is sent its own samples of this channel
        /// and no other centre's, each stamped as it is made. A client reads
        /// such a channel as it is delivered, taking no signal delay off it: what
        /// a centre is sent is already what that centre knows.
        ///
        /// <para>Only Gonogo's own sources can publish an addressed sample, so
        /// a channel an Uplink declares with this set is never sent to any
        /// centre. Leave it <c>false</c>.</para>
        /// <internal>
        /// Declarative. Only core's own sources can publish an addressed sample
        /// (Sitrep.Host's IAddressedStreamHost). It is here so the generated
        /// fallback table of delay roles can list these channels, which the
        /// running mod otherwise states only on <c>system.uplinks</c>.
        /// </internal>
        /// </summary>
        public bool Addressed { get; set; } = false;

        /// <summary>
        /// Whether a value published on this channel is sent to the screens
        /// reading it as soon as it is published, without waiting for the
        /// game's next frame. Useful for showing the operator the answer to a
        /// request that is answered many times a second, where a frame's wait
        /// on each answer would set the pace.
        ///
        /// <para>Only for a <see cref="DelayRole.TrueNow"/> channel that is on
        /// no node of its own. It cannot be combined with
        /// <see cref="PerVesselNode"/>, <see cref="PerLensNode"/>,
        /// <see cref="FollowsActiveCraft"/>, <see cref="HeldAtHome"/>,
        /// <see cref="KeptAtHome"/> or <see cref="Addressed"/>, and Gonogo
        /// refuses an Uplink that declares it with any of them.</para>
        ///
        /// <para>Applies to a value published through
        /// <see cref="IChannelPublisher.Publish"/>, from any thread. Values of
        /// one channel still reach a screen in the order they were published.
        /// No other channel is sent any sooner because of it.</para>
        ///
        /// <para>Defaults to <c>false</c>.</para>
        /// </summary>
        public bool SentAtOnce { get; set; } = false;
    }

    /// <summary>
    /// One command an Uplink declares: which id it serves, and what must hold
    /// before its handler runs.
    ///
    /// <para>Whether the command rides the signal delay delay is not declared
    /// here. It is declared once, on <see cref="SitrepCommandAttribute.Delay"/>,
    /// which is also what a client's delay display reads, so the two cannot
    /// disagree.</para>
    /// </summary>
    /// <category>Commands</category>
    /// <categoryDescription>
    /// How an Uplink declares a command and what must hold before its handler runs:
    /// the declaration, the requirements a command is gated on, the evaluators that
    /// judge those requirements against the game, and the attribute that gives the
    /// command its typed arguments and reply on the client.
    /// </categoryDescription>
    public sealed class CommandDeclaration
    {
        /// <summary>
        /// The command id this declaration covers, such as
        /// <c>career.tech.unlock</c>. Required.
        /// </summary>
        public string Command { get; set; } = "";

        /// <summary>
        /// The delay disposition for a command id that carries no
        /// <c>[SitrepCommand]</c> attribute. For every attributed command the
        /// attribute decides, whatever this says, so in practice only a test
        /// double declaring an ad-hoc id has any reason to set it. Leave it
        /// unset for a real command.
        /// <internal>
        /// packages/core/src/styleguide-command-delay-single-source.test.ts
        /// fails on a manifest that restates an attributed command's
        /// disposition, because a value that looks authoritative and is not is
        /// worse to read than no value.
        /// </internal>
        /// </summary>
        public DelayRole Delay { get; set; } = DelayRole.Delayed;

        /// <summary>
        /// Preconditions Gonogo checks before the handler runs, from this
        /// declaration alone, so neither the handler nor a widget checks them
        /// itself. Empty (the default) means ungated.
        /// </summary>
        public CommandRequirement[] Requires { get; set; } = new CommandRequirement[0];

        /// <summary>
        /// The Topic this command's target lives on: a channel topic, or a
        /// dynamic namespace's topic with an <c>"{args.X}"</c> segment filled
        /// from the dispatch args (<c>X</c> names an args property/key, e.g.
        /// <c>"vessel.partActions.{args.PartId}"</c>). The command is delayed,
        /// blocked by loss of contact and delivered exactly as that topic's
        /// telemetry is, so it always agrees with whatever topic the operator
        /// is reading.
        ///
        /// <para>Empty (the default) only for a <see cref="DelayRole.TrueNow"/>
        /// command, which has no craft to address. Every other command must set
        /// one that resolves to a channel or namespace some Uplink declares.
        /// This is checked once every Uplink has registered, and a command
        /// whose subject does not resolve is marked unavailable rather than
        /// aimed at the active craft.</para>
        /// <internal>
        /// Resolved through ChannelEngine.NodeFor, the same node lookup a
        /// channel's telemetry uses.
        /// </internal>
        /// </summary>
        public string Subject { get; set; } = "";

        /// <summary>
        /// Whether a client may send this command from the meta vantage, which
        /// runs it at once with no signal delay instead of from a command centre.
        /// <c>false</c> by default, and a command sent from the meta vantage that
        /// does not set it is refused with <c>unknownVantage</c>.
        ///
        /// <para>Set it only on a command that asks a question of the career or the
        /// game and changes nothing on a craft, such as the price and build time of
        /// a craft that has not been started. A command that reaches a craft,
        /// spends from the career or needs a place to speak from must leave it
        /// unset, so the signal delay applies to it.</para>
        ///
        /// <para>Only the Uplink that owns the command can set it: an Uplink whose
        /// manifest declares a command another Uplink owns is refused at
        /// registration.</para>
        /// </summary>
        public bool AllowMetaVantage { get; set; } = false;

        /// <summary>
        /// Whether this command, pressed as the game switches vessels, runs on
        /// the vessel that is active when the mod takes it. <c>false</c> by
        /// default, and a command that does not set it is refused when the
        /// screen it was pressed on still showed the vessel the game has
        /// switched away from.
        ///
        /// <para>Set it only on a command that sets a state on whichever vessel
        /// is active and that a second press undoes. A command that cannot be
        /// undone, or that names a part or a kerbal of one vessel, must leave it
        /// unset.</para>
        /// </summary>
        public bool FollowsActiveVessel { get; set; } = false;

        /// <summary>
        /// Whether this command's handler runs on a worker thread of Gonogo's
        /// instead of the game's main thread, so its answer does not wait for
        /// the game's next frame. Useful for a command sent many times a
        /// second whose work is the Uplink's own, such as stepping a
        /// simulation the Uplink runs itself.
        ///
        /// <para>The handler must touch no game object: it is not on the
        /// game's main thread, where every read of the game has to happen.
        /// Commands that set this run one at a time, in the order they
        /// arrived, across every Uplink, so a handler that takes long holds
        /// the ones behind it.</para>
        ///
        /// <para>Only for a <see cref="DelayRole.TrueNow"/> command with no
        /// <see cref="Subject"/> that does not set
        /// <see cref="FollowsActiveVessel"/>. Gonogo refuses an Uplink that
        /// declares it on any other command. A requirement in
        /// <see cref="Requires"/> is still checked on the game's main thread
        /// before the handler runs, which costs the frame this saves, so
        /// leave <see cref="Requires"/> empty.</para>
        ///
        /// <para>Defaults to <c>false</c>.</para>
        /// </summary>
        public bool OffMainThread { get; set; } = false;
    }

    /// <summary>
    /// Requirement sets for a <see cref="ChannelDeclaration.Requires"/> or a
    /// <see cref="CommandDeclaration.Requires"/>.
    /// </summary>
    /// <category>Commands</category>
    public static class Requirement
    {
        /// <summary>Nothing in the game has to be unlocked first.</summary>
        public static CommandRequirement[] None => new CommandRequirement[0];
    }

    /// <summary>
    /// The one argument a channel requirement can read: see
    /// <see cref="ChannelDeclaration.Requires"/>.
    /// </summary>
    /// <category>Commands</category>
    public static class ChannelArguments
    {
        /// <summary>
        /// The part of a dynamic namespace's topic after its prefix, such as
        /// <c>Kerbin.1</c> under <c>scansat.coverage.</c>. A requirement on a
        /// dynamic namespace that names this in
        /// <see cref="CommandRequirement.Needs"/> is evaluated once per
        /// subscribed topic, so one namespace can lock some of its topics and
        /// not others.
        /// </summary>
        public const string SubTopic = "subTopic";
    }

    /// <summary>
    /// One precondition on a command: what is required, never how to find out.
    ///
    /// <para>A requirement is a descriptor, not a predicate: an
    /// <see cref="ICommandGateEvaluator"/> registered for its
    /// <see cref="Kind"/> resolves it against live game state.</para>
    ///
    /// <para>A client never sees a requirement; it sees the verdict derived
    /// from it, a <see cref="GateVerdict"/>.</para>
    /// <internal>
    /// Not shape-gated, same rule as CommandDeclaration and
    /// IUplinkCapabilityDeclarer: this is the Uplink-facing registration
    /// surface, not a wire type. This assembly has no KSP or Unity reference,
    /// which is why a requirement cannot be a predicate.
    /// </internal>
    /// </summary>
    /// <category>Commands</category>
    public class CommandRequirement
    {
        /// <summary>
        /// Which evaluator resolves this requirement: the
        /// <see cref="ICommandGateEvaluator.Kind"/> it is registered under. A
        /// string rather than an enum so an Uplink can declare its own kind and
        /// register its own evaluator beside its own commands.
        /// </summary>
        [SitrepUnit(Units.Id)]
        public string Kind { get; set; } = "";

        /// <summary>
        /// The <c>SpaceCenterFacility</c> member name whose level sets the
        /// limit, for the facility kinds, such as <c>LaunchPad</c>. A name
        /// rather than the enum because the enum is KSP's. Empty for a kind
        /// that names no facility.
        /// </summary>
        [SitrepUnit(Units.Id)]
        public string Facility { get; set; } = "";

        /// <summary>
        /// Which limit of that facility, e.g. <c>mass</c>, <c>partCount</c>,
        /// <c>activeCrew</c>. Evaluator-defined, so a new kind can name its own.
        /// </summary>
        [SitrepUnit(Units.Id)]
        public string Quantity { get; set; } = "";

        /// <summary>
        /// Argument paths this requirement reads, e.g. <c>craftMass</c>. Empty
        /// means the requirement is static and can be decided with no arguments
        /// at all.
        ///
        /// <para>This is what lets one declaration serve both uses. When a
        /// declared path is absent from the arguments, the requirement abstains
        /// without its evaluator being called. Evaluated with no arguments, the
        /// static requirements decide and the argument-dependent ones abstain,
        /// which tells a client in advance whether the command can be sent at
        /// all; evaluated with the full arguments of a real call, every
        /// requirement decides, which is whether that call is refused.</para>
        /// <internal>
        /// The abstention arithmetic lives here, once, deliberately. An
        /// evaluator that implemented its own abstention could get it wrong
        /// privately, and a requirement that reports Fail rather than abstaining
        /// when it simply has no arguments yet publishes its command as
        /// permanently unaddressable, which disables the control for good and
        /// looks like it is working.
        /// </internal>
        /// </summary>
        [SitrepUnit(Units.Id)]
        public string[] Needs { get; set; } = new string[0];

        /// <summary>
        /// Whether the answer depends on which command centre sent the call, so
        /// the evaluator must be an <see cref="IVantageGateEvaluator"/>. A
        /// requirement that needs the sender is decided only where a sender is
        /// known: a dispatch, and a <c>system.gate.check</c> asked from a
        /// centre. Evaluated with no sender, as the published
        /// <c>system.uplink.gates</c> set is, it abstains exactly as one whose
        /// <see cref="Needs"/> are missing does, without its evaluator being
        /// called. False for a requirement that does not read the sender.
        /// </summary>
        [SitrepUnit(Units.Flag)]
        public bool NeedsVantage { get; set; }

        /// <summary>
        /// What a client says in place of naming the missing unlock, when this
        /// requirement refuses with <see cref="CommandErrorCode.NotUnlocked"/>.
        /// For a capability several unlocks would each open, where naming one
        /// of them would mislead. A sentence for the operator, without a full
        /// stop. Null names the unlock.
        /// </summary>
        [SitrepUnit(Units.Text)]
        public string? Statement { get; set; }

        /// <summary>
        /// Whether a refusal from this requirement is advice rather than a
        /// refusal: the condition is a mod's own rule that the game does not
        /// enforce when the command runs. A Fail from an advisory requirement
        /// is published as <see cref="GateOutcome.Advise"/>, carrying its error
        /// code and detail, and never refuses a dispatch at any delay. An
        /// Unknown from it is ignored. Any other requirement that does not pass
        /// outranks it. False for a requirement whose refusal the game would
        /// make itself.
        /// </summary>
        [SitrepUnit(Units.Flag)]
        public bool Advisory { get; set; }
    }

    /// <summary>What a command gate concluded about one precondition: passed,
    /// failed, could not be decided from the arguments supplied, or could not
    /// be decided from the game's state.</summary>
    /// <category>System diagnostics</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsEnum]
#endif
    public enum GateOutcome
    {
        /// <summary>Nothing blocks this.</summary>
        Pass = 0,

        /// <summary>Blocked, with the comparison that says why.</summary>
        Fail = 1,

        /// <summary>
        /// Cannot be decided from the arguments supplied, because one it needs
        /// is missing. Not a refusal: a client that treats this as blocked
        /// disables every argument-dependent control permanently.
        /// </summary>
        Abstain = 2,

        /// <summary>
        /// Decidable in principle, but the live state needed is missing, e.g. a
        /// facility KSP does not track under the name declared. Distinct from
        /// <see cref="Abstain"/> because nothing further the caller supplies
        /// will resolve it, and distinct from <see cref="Pass"/> because an
        /// unreadable limit is not the same as no limit.
        /// </summary>
        Unknown = 3,

        /// <summary>
        /// Nothing blocks this, but an advisory requirement is not met. The
        /// command is sent when pressed at any delay; the verdict's error code
        /// and detail say what is not met, for the control to show beside it.
        /// </summary>
        Advise = 4,
    }

    /// <summary>
    /// The comparison behind a <see cref="GateOutcome.Fail"/>: the limit and the
    /// actual value, never a verdict on its own.
    ///
    /// <para>"Too heavy" does not tell an operator whether to shed 200&#160;kg or
    /// redesign. With both numbers a client can write "1.4 t over the 18 t
    /// Launch Pad limit" in the operator's own units.</para>
    /// </summary>
    /// <category>System diagnostics</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    public class LimitBreach
    {
        /// <summary>
        /// The facility whose limit was exceeded, as its KSP
        /// <c>SpaceCenterFacility</c> member name (e.g. <c>LaunchPad</c>). An id
        /// for matching; show <see cref="FacilityName"/> to an operator. Empty
        /// for a limit that belongs to no facility, such as a time-warp rate.
        /// </summary>
        [SitrepUnit(Units.Id)]
        public string Facility { get; set; } = "";

        /// <summary>
        /// The facility's name as the game writes it ("Astronaut Complex"), for
        /// the sentence an operator reads. Empty when no display name was
        /// available.
        ///
        /// <para>This is the only place the display name is published, so use
        /// it rather than mapping <see cref="Facility"/> to English on the
        /// client, which would be wrong in every other language and miss any
        /// facility KSP adds.</para>
        /// </summary>
        [SitrepUnit(Units.Text)]
        public string FacilityName { get; set; } = "";

        /// <summary>Normalised facility level, as KSP reports it. Not a tier
        /// index.</summary>
        [SitrepUnit(Units.Ratio)]
        public double FacilityLevel { get; set; }

        /// <summary>
        /// Which limit was exceeded, e.g. <c>mass</c>, <c>partCount</c>,
        /// <c>activeCrew</c> or <c>warpRate</c>. For a declared gate this is the
        /// <see cref="CommandRequirement.Quantity"/> of the requirement that
        /// failed; the vocabulary is set by whoever produced the breach, so it
        /// is open-ended.
        /// </summary>
        [SitrepUnit(Units.Id)]
        public string Quantity { get; set; } = "";

        /// <summary>
        /// The limit, in <see cref="Unit"/>. Null when the facility is unlimited.
        ///
        /// <para>Never a sentinel: KSP reports <c>float.MaxValue</c> (and
        /// <c>int.MaxValue</c>, and a <c>Vector3</c> of them) at maximum level,
        /// and those arrive here as null. A breach with no limit should not
        /// occur, since nothing can exceed an unlimited limit.</para>
        /// </summary>
        [SitrepUnit(Units.NotApplicable)]
        public double? Limit { get; set; }

        /// <summary>What the call actually asked for, same unit as <see
        /// cref="Limit"/>.</summary>
        [SitrepUnit(Units.NotApplicable)]
        public double? Actual { get; set; }

        /// <summary>
        /// The unit token <see cref="Limit"/> and <see cref="Actual"/> are in,
        /// e.g. <c>t</c> for a mass limit, <c>count</c> for a part count.
        ///
        /// <para>Carried as data because one breach type serves limits with
        /// different dimensions, so <see cref="Limit"/> and <see cref="Actual"/>
        /// have no fixed unit of their own. Read it from here, and render the
        /// comparison in the operator's own units.</para>
        /// <internal>
        /// A static [SitrepUnit] on Limit and Actual could not be right for every
        /// limit, and a wrong unit is worse than a bare readout because the
        /// client would label it with the wrong unit, so they declare NotApplicable.
        /// </internal>
        /// </summary>
        [SitrepUnit(Units.Id)]
        public string Unit { get; set; } = "";
    }

    /// <summary>
    /// The verdict of a command gate on one call or one command, plus its
    /// evidence: the <see cref="GateOutcome"/>, and for a refusal which refusal
    /// it is and why.
    /// </summary>
    /// <category>System diagnostics</category>
    [SitrepContract]
#if SITREP_CODEGEN
    // AutoExportMethods=false for the same reason CommandResult sets it: the
    // static Pass/Fail/Unknown factories are C#-side ergonomics, not wire shape,
    // and without this rtcli emits them as bogus interface members on the
    // generated TS type.
    [TsInterface(AutoExportMethods = false)]
#endif
    public class GateVerdict
    {
        /// <summary>
        /// What the gate concluded. Defaults to <see cref="GateOutcome.Pass"/>.
        /// </summary>
        [SitrepUnit(Units.Enumeration)]
        public GateOutcome Outcome { get; set; } = GateOutcome.Pass;

        /// <summary>
        /// Which refusal, for a <see cref="GateOutcome.Fail"/>: the same error
        /// code a command handler's own refusal carries, so one client sentence
        /// serves a declared gate and a handler that got far enough to look.
        ///
        /// <para>Set by the evaluator, because only the evaluator knows what it
        /// checked: a full pad and an un-upgraded Tracking Station are both a
        /// gate saying no, and they are not the same refusal.
        /// <see cref="CommandErrorCode.ModeUnavailable"/> is what
        /// <see cref="Fail(string)"/> names for an evaluator that says nothing
        /// more. Null on every outcome but a Fail.</para>
        ///
        /// <para>On the wire the root's id, with a refinement's own id beside it
        /// as <see cref="Reason"/>, as on <see cref="CommandResult"/>.</para>
        /// </summary>
#if SITREP_CODEGEN
        [TsProperty(Type = "CommandErrorCode", ForceNullable = true)]
#endif
        [SitrepUnit(Units.Enumeration)]
        [SitrepOmittedWhenNull]
        public RefusalCode? ErrorCode { get; set; }

        /// <summary>The refinement's id when <see cref="ErrorCode"/> is more specific than its root; absent otherwise.</summary>
        [SitrepUnit(Units.Id)]
        [SitrepOmittedWhenNull]
        public string? Reason => ErrorCode is { IsRoot: false } ? ErrorCode.Id : null;

        /// <summary>
        /// Set only for a numeric <see cref="GateOutcome.Fail"/>. Null is the
        /// shape a client keys on: an Abstain or an Unknown has nothing to
        /// compare, so it must not arrive carrying zeroes that render as a real
        /// limit of 0.
        /// </summary>
        public LimitBreach? Breach { get; set; }

        /// <summary>
        /// Why, when the outcome carries no numeric comparison: a
        /// <see cref="GateOutcome.Unknown"/>'s cause, or a discrete
        /// prerequisite's name. Prose for a human, never parsed.
        /// </summary>
        [SitrepUnit(Units.Text)]
        public string Detail { get; set; } = "";

        /// <summary>
        /// For a <see cref="CommandErrorCode.NotUnlocked"/> Fail, each unlock
        /// this save is missing: a tech node not researched, or a building
        /// below the level it needs. Absent on every other outcome, and on a
        /// refusal whose evaluator could not say which unlock it was.
        /// </summary>
        [SitrepOmittedWhenNull]
        public List<MissingUnlock>? Missing { get; set; }

        /// <summary>
        /// On a <see cref="CommandErrorCode.NotUnlocked"/> Fail, what to say in
        /// place of naming <see cref="Missing"/>, from the requirement that
        /// refused. Absent where the requirement states nothing.
        /// </summary>
        [SitrepUnit(Units.Text)]
        [SitrepOmittedWhenNull]
        public string? Statement { get; set; }

        /// <summary>A verdict that nothing blocks the command.</summary>
        /// <returns>A <see cref="GateOutcome.Pass"/> verdict.</returns>
        public static GateVerdict Pass() => new GateVerdict { Outcome = GateOutcome.Pass };

        /// <summary>A numeric refusal with the
        /// <see cref="CommandErrorCode.LimitReached"/> error code.</summary>
        /// <param name="breach">The limit and the value that exceeded it.</param>
        /// <returns>A <see cref="GateOutcome.Fail"/> verdict carrying <paramref name="breach"/>.</returns>
        public static GateVerdict Fail(LimitBreach breach) =>
            Fail(CommandErrorCode.LimitReached, breach);

        /// <summary>A numeric refusal with the error code of your choice.</summary>
        /// <param name="errorCode">Which refusal this is.</param>
        /// <param name="breach">The limit and the value that exceeded it.</param>
        /// <returns>A <see cref="GateOutcome.Fail"/> verdict carrying <paramref name="breach"/>.</returns>
        public static GateVerdict Fail(RefusalCode errorCode, LimitBreach breach) =>
            new GateVerdict { Outcome = GateOutcome.Fail, ErrorCode = errorCode, Breach = breach };

        /// <summary>A refusal with no numeric comparison, such as an unmet
        /// discrete prerequisite, with the
        /// <see cref="CommandErrorCode.ModeUnavailable"/> error code.</summary>
        /// <param name="detail">Why, as prose for a human.</param>
        /// <returns>A <see cref="GateOutcome.Fail"/> verdict with no <see cref="Breach"/>.</returns>
        public static GateVerdict Fail(string detail) =>
            Fail(CommandErrorCode.ModeUnavailable, detail);

        /// <summary>A refusal with no numeric comparison and the error code of
        /// your choice.</summary>
        /// <param name="errorCode">Which refusal this is.</param>
        /// <param name="detail">Why, as prose for a human. Null reads as empty.</param>
        /// <returns>A <see cref="GateOutcome.Fail"/> verdict with no <see cref="Breach"/>.</returns>
        public static GateVerdict Fail(RefusalCode errorCode, string detail) =>
            new GateVerdict { Outcome = GateOutcome.Fail, ErrorCode = errorCode, Detail = detail ?? "" };

        /// <summary>A refusal because this save has not unlocked something yet, naming what.</summary>
        /// <param name="detail">Why, as prose for a human.</param>
        /// <param name="missing">The unlocks the save is missing.</param>
        /// <returns>A <see cref="GateOutcome.Fail"/> verdict with the <see cref="CommandErrorCode.NotUnlocked"/> error code.</returns>
        public static GateVerdict NotUnlocked(string detail, params MissingUnlock[] missing) =>
            new GateVerdict
            {
                Outcome = GateOutcome.Fail,
                ErrorCode = CommandErrorCode.NotUnlocked,
                Detail = detail ?? "",
                Missing = new List<MissingUnlock>(missing),
            };

        /// <summary>A verdict that the live state needed to decide is
        /// missing.</summary>
        /// <param name="detail">What could not be read, as prose for a human.</param>
        /// <returns>A <see cref="GateOutcome.Unknown"/> verdict.</returns>
        public static GateVerdict Unknown(string detail) =>
            new GateVerdict { Outcome = GateOutcome.Unknown, Detail = detail };
    }

    /// <summary>
    /// The arguments a gate may read, as the decoded wire bag.
    /// </summary>
    ///
    /// <remarks>
    /// Never null: when a client asks whether a command can be sent at all,
    /// the evaluator is handed an empty set of arguments, not a null.
    /// </remarks>
    /// <category>Commands</category>
    public interface IGateArguments
    {
        /// <summary>
        /// The value at <paramref name="path"/>, if the call supplied one.
        /// </summary>
        /// <param name="path">An argument path, as named in <see cref="CommandRequirement.Needs"/>.</param>
        /// <param name="value">The decoded value when present.</param>
        /// <returns><c>true</c> when the call supplied a value at <paramref name="path"/>.</returns>
        bool TryGet(string path, out object value);
    }

    /// <summary>
    /// Resolves one <see cref="CommandRequirement.Kind"/> against live game
    /// state. Implemented by Gonogo for its built-in kinds, or by an Uplink for
    /// its own, and registered through <see cref="IUplinkHost.AddGateEvaluator"/>.
    /// </summary>
    ///
    /// <remarks>
    /// <para><b>Never return <see cref="GateOutcome.Abstain"/>.</b> Abstention
    /// is decided from <see cref="CommandRequirement.Needs"/> before an
    /// evaluator is called, so an evaluator is only ever asked about a
    /// requirement whose arguments are all present.</para>
    /// </remarks>
    /// <category>Commands</category>
    public interface ICommandGateEvaluator
    {
        /// <summary>The <see cref="CommandRequirement.Kind"/> this evaluator
        /// resolves.</summary>
        string Kind { get; }

        /// <summary> Decide whether <paramref name="requirement"/> is met,
        /// reading whatever it needs out of <paramref name="arguments"/>.
        ///
        /// <para>Called only for a requirement whose <see
        /// cref="CommandRequirement.Kind"/> equals this evaluator's <see
        /// cref="Kind"/>, and only once the host has established that the
        /// arguments it names are present, so there is no "cannot decide" case
        /// and <see cref="GateOutcome.Abstain"/> is never a legal return.
        /// Throwing refuses the command and is reported as a fault in the
        /// evaluator, not in the caller's request; return a refusing
        /// <see cref="GateVerdict"/> instead.</para>
        /// </summary>
        /// <param name="requirement">The requirement to decide.</param>
        /// <param name="arguments">The call's decoded arguments; empty when a client is asking whether the command can be sent at all.</param>
        /// <returns>A <see cref="GateOutcome.Pass"/>, <see cref="GateOutcome.Fail"/> or <see cref="GateOutcome.Unknown"/> verdict.</returns>
        GateVerdict Evaluate(CommandRequirement requirement, IGateArguments arguments);
    }

    /// <summary>
    /// An <see cref="ICommandGateEvaluator"/> whose answer depends on the
    /// command centre that sent the call, such as a launch that only a centre
    /// in the launch site's planetary system may send. Implemented beside
    /// <see cref="ICommandGateEvaluator"/> by an evaluator that serves a
    /// requirement with <see cref="CommandRequirement.NeedsVantage"/> set.
    /// </summary>
    ///
    /// <remarks>
    /// The host calls <see cref="Evaluate(CommandRequirement, IGateArguments, string)"/>
    /// for such a requirement, and the two-argument form never. It is
    /// separate from <see cref="ICommandGateEvaluator"/> so that an evaluator
    /// written before the sender mattered still compiles: neither target
    /// framework has default interface members.
    /// </remarks>
    /// <category>Commands</category>
    public interface IVantageGateEvaluator : ICommandGateEvaluator
    {
        /// <summary>Decide whether <paramref name="requirement"/> is met for a call sent from <paramref name="vantage"/>.
        ///
        /// <para>Called only once the host has established that every argument in <see cref="CommandRequirement.Needs"/> is present, and never with no vantage. <see cref="GateOutcome.Abstain"/> is never a legal return.</para>
        /// </summary>
        /// <param name="requirement">The requirement to decide.</param>
        /// <param name="arguments">The call's decoded arguments.</param>
        /// <param name="vantage">The sending command centre's id; empty when the save has no active command centre.</param>
        /// <returns>A <see cref="GateOutcome.Pass"/>, <see cref="GateOutcome.Fail"/> or <see cref="GateOutcome.Unknown"/> verdict.</returns>
        GateVerdict Evaluate(CommandRequirement requirement, IGateArguments arguments, string vantage);
    }

    /// <summary>
    /// The items an <see cref="ICommandGateEvaluator"/> can be asked about,
    /// for a requirement whose verdict depends on which one is chosen.
    /// Implemented beside <see cref="ICommandGateEvaluator"/> by an evaluator
    /// whose answer differs per item, such as a price that depends on which
    /// facility is upgraded.
    /// </summary>
    ///
    /// <remarks>
    /// <para>The gate report asks each item in turn, with the requirement's
    /// <see cref="CommandRequirement.Needs"/> paths set to the item's value, and
    /// publishes every verdict that is not a Pass on
    /// <see cref="CommandGate.Items"/>, so a control can show an item as
    /// refused before it is pressed, with the verdict sending it would
    /// return.</para>
    ///
    /// <para>A requirement with one need names its items by that argument's value.
    /// One with several (a part and an experiment) names each item by all of them,
    /// written with <see cref="GateItemKey"/>. Name the
    /// items a control could plausibly offer right now (the nodes still to be
    /// researched, not the whole tree): each is evaluated on the main thread at
    /// the gate sampling interval.</para>
    /// </remarks>
    /// <category>Commands</category>
    public interface ICommandGateItems
    {
        /// <summary>The values of <paramref name="requirement"/>'s one need worth a verdict right now.</summary>
        /// <param name="requirement">The requirement whose items are wanted.</param>
        /// <returns>The item values, exactly as a call would send them. Empty when none can be named.</returns>
        IEnumerable<string> Items(CommandRequirement requirement);
    }

    /// <summary>
    /// One piece of game state a per-item verdict depends on, named so the gate
    /// report can tell when to ask again.
    /// </summary>
    /// <category>Commands</category>
    public sealed class GateInput
    {
        /// <summary>Creates an input.</summary>
        /// <param name="name">What the input is, e.g. <c>funds</c>. Two evaluators that name the same input share one reading.</param>
        /// <param name="read">Reads the input now, on the Unity main thread. Two readings that are <see cref="object.Equals(object, object)"/> mean nothing the verdict depends on has changed.</param>
        public GateInput(string name, Func<object?> read)
        {
            Name = name ?? throw new ArgumentNullException(nameof(name));
            Read = read ?? throw new ArgumentNullException(nameof(read));
        }

        /// <summary>What this input is.</summary>
        public string Name { get; }

        /// <summary>Reads the input now.</summary>
        public Func<object?> Read { get; }
    }

    /// <summary>
    /// What an <see cref="ICommandGateItems"/> evaluator's verdicts depend on,
    /// declared so the gate report asks an item again only when one of these has
    /// changed, instead of sampling every item on a timer.
    /// </summary>
    ///
    /// <remarks>
    /// <para>The report reads every input once per frame while something is
    /// watching the gates, and re-asks every item of the evaluator in the same
    /// frame that any of its inputs differs from the last reading. An input
    /// left out is a verdict that goes stale until a declared one next moves, so
    /// list everything the evaluator and the checks behind it read, and a
    /// reading that changes with the passage of game time (a commitment that
    /// elapses) as a reading that changes when it flips.</para>
    ///
    /// <para>An evaluator that names items and declares no inputs is asked a
    /// window of its items on every sampling pass, round-robin, and its
    /// verdicts can be a full lap old.</para>
    /// </remarks>
    /// <category>Commands</category>
    public interface ICommandGateInputs
    {
        /// <summary>The inputs this evaluator's verdicts read. At least one.</summary>
        IReadOnlyList<GateInput> Inputs { get; }
    }

    /// <summary>
    /// Where an Uplink's client bundle lives, so the app learns it from the
    /// running mod rather than from a central index. Declared only by an Uplink
    /// with a client half.
    ///
    /// <para>The bundle's integrity hash is on
    /// <see cref="UplinkManifest.ExpectedClientHash"/>, not here.</para>
    /// </summary>
    /// <category>Uplink API</category>
    public sealed class UplinkClientSource
    {
        /// <summary>
        /// The released bundle's URL, which the app fetches the client half from.
        /// Required on a declared client source.
        /// </summary>
        public string Url { get; set; } = "";

        /// <summary> A dev-server URL or local build directory to load from
        /// while iterating, so a change needs no publish to <see cref="Url"/>.
        /// <c>null</c> for a released Uplink.
        /// </summary>
        public string? DevPath { get; set; }
    }

    /// <summary>
    /// One dynamic namespace an Uplink owns: the topic prefix, including its
    /// trailing dot (<c>kos.terminal.</c>), and the declaration every concrete
    /// <c>prefix + key</c> topic under it is cloned from. Listed in
    /// <see cref="UplinkManifest.Namespaces"/>.
    /// </summary>
    /// <category>Uplink API</category>
    public sealed class NamespaceDeclaration
    {
        /// <summary>The topic prefix, including its trailing dot.</summary>
        public string Prefix { get; set; } = "";

        /// <summary>The declaration each concrete topic under <see cref="Prefix"/> is cloned from; its <see cref="ChannelDeclaration.Topic"/> is ignored.</summary>
        public required ChannelDeclaration Template { get; set; }
    }

    /// <summary>
    /// What an <see cref="ISitrepUplink"/> declares: its id, its version, who
    /// wrote it, and every channel and command it owns.
    ///
    /// <para><see cref="Channels"/> and <see cref="Commands"/> are validated at
    /// startup: a channel published or a command handled with no matching
    /// declaration is refused.</para>
    /// </summary>
    /// <category>Uplink API</category>
    public sealed class UplinkManifest
    {
        /// <summary>The registry-unique id. Must equal the <see
        /// cref="SitrepUplinkAttribute.Id"/> on the class.</summary>
        public string Id { get; set; } = "";

        /// <summary>The Uplink's semver version, shared by its mod and client
        /// halves.</summary>
        public string Version { get; set; } = "";

        /// <summary>
        /// Whether this Uplink is compiled into the Gonogo mod itself, a core
        /// feature rather than an Uplink an operator installed. Emitted on
        /// <c>system.uplinks</c>, so the app lists only installed Uplinks on its
        /// Uplinks page and puts a core feature's settings on the Gonogo page.
        /// <c>false</c> unless declared.
        /// </summary>
        public bool Bundled { get; set; }

        /// <summary> The Uplink's human-facing name. With <see cref="Author"/>
        /// and <see cref="Repo"/> it is emitted on <c>system.uplinks</c>, so
        /// the consent dialog can say who wrote the bundle it is asking to run,
        /// and the operator is told which Uplink to update by it.
        ///
        /// <para>Required of every Uplink that is not <see cref="Bundled"/>: one
        /// built against a contract newer than 1.0's with no name is refused at
        /// load. <c>uplink-tools bake</c> writes it from <c>uplink.json</c>.</para>
        /// </summary>
        public string Name { get; set; } = "";
        /// <summary>Who wrote the Uplink, shown beside <see cref="Name"/>.
        /// Empty when not declared.</summary>
        public string Author { get; set; } = "";

        /// <summary>Where the Uplink's source lives, shown beside <see
        /// cref="Name"/>. Empty when not declared.</summary>
        public string Repo { get; set; } = "";
        /// <summary>
        /// The sha256 of the client bundle this DLL was released with, as
        /// <c>sha256-&lt;hex&gt;</c>, baked at release build. <c>null</c> for a
        /// mod-only Uplink or a development build. The app refuses to import a
        /// client whose bytes do not match it.
        /// </summary>
        public string? ExpectedClientHash { get; set; }
        /// <summary> Where this Uplink's client bundle lives. <c>null</c> for a
        /// mod-only Uplink with no client half. Emitted on
        /// <c>system.uplinks.clientSource</c>.
        /// </summary>
        public UplinkClientSource? ClientSource { get; set; }

        /// <summary>Every channel this Uplink publishes.</summary>
        public IReadOnlyList<ChannelDeclaration> Channels { get; set; } = Array.Empty<ChannelDeclaration>();

        /// <summary>Every command this Uplink handles.</summary>
        public IReadOnlyList<CommandDeclaration> Commands { get; set; } = Array.Empty<CommandDeclaration>();

        /// <summary>
        /// Every mode this Uplink declares: something the dashboard shows other
        /// than the live game, such as a predicted flight. A mode whose id another
        /// Uplink already declared refuses this Uplink.
        /// </summary>
        public IReadOnlyList<ModeDeclaration> Modes { get; set; } = Array.Empty<ModeDeclaration>();

        /// <summary>
        /// Every refusal refinement this Uplink's commands may return. Declare
        /// each as a public static <see cref="RefusalCode"/> field of one class,
        /// and set this to <see cref="ErrorCodeCatalog.Of"/> of that class.
        /// <internal>
        /// Read off the holder class so no code is listed twice.
        /// </internal>
        ///
        /// <para>Each id must begin with this Uplink's <see cref="Id"/>. The host
        /// drops the whole set when one does not, and a result naming a
        /// refinement missing from it is sent as that refinement's root. Emitted
        /// on <c>system.uplinks</c> with each code's sentence, so a client that
        /// never loaded this Uplink's bundle can still say it.</para>
        /// </summary>
        public IReadOnlyList<RefusalCode> ErrorCodes { get; set; } = Array.Empty<RefusalCode>();

        /// <summary>
        /// Every dynamic namespace the Uplink publishes under, each with the
        /// declaration its concrete topics are cloned from. The engine registers
        /// them before <see cref="ISitrepUplink.Register"/> runs, so how a topic
        /// under the prefix is delayed and routed is known without running the
        /// Uplink's game-bound code. Register still calls
        /// <see cref="IUplinkHost.RegisterDynamicNamespace"/> for the same prefix to
        /// obtain the publisher, passing the same template. Empty for an Uplink
        /// with no namespace.
        /// </summary>
        public IReadOnlyList<NamespaceDeclaration> Namespaces { get; set; } = Array.Empty<NamespaceDeclaration>();
    }

    /// <summary> Whether one registered Uplink is usable. An Uplink that throws
    /// during <see cref="ISitrepUplink.Register"/>, or reports itself
    /// unavailable through <see cref="IUplinkHost.SetAvailability"/>, is marked
    /// unavailable and every other Uplink is unaffected.
    /// </summary>
    /// <category>Uplink API</category>
    public readonly struct Availability
    {
        /// <summary>Whether the Uplink is usable.</summary>
        public bool IsAvailable { get; }

        /// <summary>Why it is not, in the operator's terms; null when
        /// available.</summary>
        public string? Reason { get; }

        private Availability(bool isAvailable, string? reason)
        {
            IsAvailable = isAvailable;
            Reason = reason;
        }

        /// <summary>The usable state.</summary>
        public static readonly Availability Available = new Availability(true, null);

        /// <summary>The unusable state, with its reason.</summary>
        /// <param name="reason">Why, in the operator's terms, e.g. the mod it integrates is not installed.</param>
        public static Availability Unavailable(string reason) => new Availability(false, reason);
    }

    /// <summary>
    /// Adds an Uplink's own data to the <see cref="KspSnapshot"/> each sample
    /// tick, for data that is not already on the snapshot. Registered via
    /// <see cref="IUplinkHost.AddSampler"/>.
    /// </summary>
    /// <category>Channels and emission</category>
    public interface ISnapshotSampler
    {
        /// <summary> Add this Uplink's data to <paramref name="snapshot"/>, in
        /// place, once per tick, before any channel source reads it.
        ///
        /// <para>Called on the main thread, so it may touch the game. It must
        /// not remove or overwrite a key another sampler put there: samplers
        /// run in an order nobody controls, so a sampler that takes something
        /// away produces a snapshot whose contents depend on registration
        /// order.</para>
        /// </summary>
        void Sample(KspSnapshot snapshot);
    }

    /// <summary>
    /// Publishes a channel's value when an event fires (kOS callbacks, KSP
    /// <c>GameEvents</c>), where a map passed to
    /// <see cref="IUplinkHost.AddChannelSource"/> is read every tick. Obtained from
    /// <see cref="IUplinkHost.Publisher"/> or
    /// <see cref="IDynamicChannelSource.Publisher"/>.
    /// </summary>
    /// <category>Channels and emission</category>
    public interface IChannelPublisher
    {
        /// <summary>
        /// Offer <paramref name="payload"/> as this topic's value at
        /// <paramref name="ut"/> (UT seconds).
        ///
        /// <para>Offer, not send: a value equal to the last one published puts
        /// nothing new on the wire. Call it from the main thread, or from the
        /// off-main-thread half of a sampled source
        /// (<see cref="IUplinkHost.AddSampledSource(Func{KspSnapshot?, object?}, Action{object?})"/>), which is where a value
        /// read on the main thread is published. A
        /// <c>null</c> payload is a legitimate value, meaning the source has
        /// nothing right now, and is not a way to withdraw an earlier
        /// one.</para>
        /// </summary>
        /// <param name="payload">The topic's new value, or <c>null</c> for nothing.</param>
        /// <param name="ut">The universal time the value was observed at, in seconds.</param>
        void Publish(object? payload, double ut);
    }

    /// <summary>
    /// Publishes a reading of a channel declared with
    /// <see cref="ChannelDeclaration.FollowsActiveCraft"/> for a craft other than
    /// the active one. Useful for keeping each craft's record current, so a switch
    /// to it shows its readings at once. The publisher a host returns for such a
    /// channel implements it when the host keeps a record per craft; an Uplink
    /// casts to it and skips the reading when the cast fails.
    /// </summary>
    /// <category>Channels and emission</category>
    public interface ICraftReadingPublisher
    {
        /// <summary>
        /// Offers <paramref name="payload"/> as craft <paramref name="vesselId"/>'s
        /// reading of this channel at <paramref name="ut"/> (UT seconds). It is kept
        /// with that craft and reaches each command centre after that craft's own
        /// signal delay, whether or not any screen reads the channel. Call it from
        /// the main thread or from the off-main-thread half of a sampled source,
        /// as <see cref="IChannelPublisher.Publish"/>.
        /// </summary>
        /// <param name="vesselId">The craft the reading describes, as the game's vessel id.</param>
        /// <param name="payload">The craft's reading, in the channel's own shape.</param>
        /// <param name="ut">The universal time the reading was taken at, in seconds.</param>
        void PublishFor(string vesselId, object? payload, double ut);
    }

    /// <summary>
    /// A registered dynamic namespace, returned by
    /// <see cref="IUplinkHost.RegisterDynamicNamespace"/>: publishes to topics
    /// computed at runtime under a declared prefix (<c>scansat.coverage.</c>
    /// plus <c>Kerbin.AltimetryLoRes</c> is
    /// <c>scansat.coverage.Kerbin.AltimetryLoRes</c>).
    ///
    /// <para>Each concrete topic behaves exactly as though it had been
    /// declared as an ordinary <see cref="ChannelDeclaration"/> cloned from the
    /// namespace's template, with its own change detection and keyframes,
    /// from the first time it is published or subscribed. A client subscribes
    /// to a concrete dynamic topic exactly as it would to a fixed one.</para>
    /// </summary>
    /// <category>Channels and emission</category>
    public interface IDynamicChannelSource
    {
        /// <summary>Publisher for one concrete topic, <c>prefix +
        /// subTopic</c>, under this dynamic namespace.</summary>
        /// <param name="subTopic">The part of the topic after the namespace's prefix.</param>
        /// <returns>The publisher for that topic.</returns>
        IChannelPublisher Publisher(string subTopic);

        /// <summary>
        /// Registers <paramref name="callback"/> to run every time a client
        /// subscribes to any concrete topic under this namespace's prefix,
        /// once per subscribing client, whether or not the topic already had
        /// subscribers. Use it to react to a specific viewer arriving, such as
        /// sending a fresh terminal viewer a full repaint, rather than polling
        /// a subscriber count.
        ///
        /// <para>Call only during the owning Uplink's
        /// <see cref="ISitrepUplink.Register"/>, as with
        /// <see cref="IUplinkHost.AddSampler"/> and
        /// <see cref="IUplinkHost.AddChannelSource"/>. The callback runs off the
        /// main thread and must not touch the game. An exception it throws is
        /// caught and logged, and that invocation does nothing.</para>
        /// <internal>
        /// Runs on the Courier thread, one call per ProcessSubscribe. It
        /// deliberately does not expose the engine's Courier-thread-only
        /// _subscriptions registry, which its caller must never read.
        /// </internal>
        /// </summary>
        /// <param name="callback">Called with the full concrete topic that was subscribed.</param>
        void OnSubscribed(Action<string> callback);
    }

    /// <summary>
    /// What Gonogo hands an <see cref="ISitrepUplink"/> during
    /// <see cref="ISitrepUplink.Register"/>. An Uplink registers its pieces
    /// here and never touches the transport, the signal delay or threading
    /// directly: Gonogo runs everything registered through this interface.
    /// </summary>
    /// <category>Host and Kernel</category>
    /// <categoryDescription>
    /// What Gonogo hands an Uplink's plugin at load: the host it registers its
    /// pieces with, the kernel and broker it resolves shared capabilities from,
    /// version ranges, and the capabilities (the active vessel, action groups, the
    /// craft catalogue, the home command) an Uplink depends on instead of reaching
    /// into the game for them.
    /// </categoryDescription>
    public interface IUplinkHost
    {
        /// <summary>
        /// The game's current universal time, in seconds.
        ///
        /// <para>Ask the host rather than the game directly: this is the same
        /// clock every sample and every command on this tick is stamped with,
        /// so a payload built from it agrees with the one beside it. It moves
        /// under warp, and it jumps backwards on a load.</para>
        /// </summary>
        double NowUt();

        /// <summary>
        /// Writes one line to the game's log (KSP.log) as "[Gonogo] tag:
        /// message", with the install and home folders taken out of it. Useful
        /// for reporting what an Uplink loaded, connected to or could not do in
        /// a form the operator can paste into a bug report. Used by an Uplink
        /// for its startup line and its faults.
        ///
        /// <para>Call it for events, not for every tick: a line per tick fills
        /// the log. Safe to call from any thread.</para>
        /// </summary>
        /// <param name="level">How serious the line is.</param>
        /// <param name="tag">A short name for the part of the Uplink writing the line, usually its id, for example <c>"kos"</c>.</param>
        /// <param name="message">The line, without the "[Gonogo]" prefix or the tag.</param>
        void Log(UplinkLogLevel level, string tag, string message);

        /// <summary>Contribute a sampler that adds to the snapshot every
        /// channel source reads each tick. See <see
        /// cref="ISnapshotSampler"/>.</summary>
        /// <param name="sampler">The sampler to run each tick.</param>
        void AddSampler(ISnapshotSampler sampler);

        /// <summary>
        /// Pull-style channel source: a mapper from the tick's snapshot to the
        /// topic's typed payload, for a topic the calling Uplink declared in its
        /// <see cref="UplinkManifest.Channels"/>. Gonogo runs it each tick and
        /// sends the result when it changes. The mapper runs off the main
        /// thread and must not touch the game; read everything from the
        /// snapshot.
        /// <internal>
        /// Same shape as SystemViewProvider.BuildSystemBodies; the result is
        /// recorded into the Courier.
        /// </internal>
        /// </summary>
        /// <param name="topic">The declared topic.</param>
        /// <param name="map">Snapshot to payload. A <c>null</c> result means no value; see <see cref="ChannelDeclaration.AbsenceIsData"/> and <see cref="ChannelDeclaration.NullIsUnreadable"/>.</param>
        void AddChannelSource(string topic, Func<KspSnapshot?, object?> map);

        /// <summary>Push-style channel source for a declared topic: see <see
        /// cref="IChannelPublisher"/>.</summary>
        /// <param name="topic">The declared topic.</param>
        /// <returns>The publisher for that topic.</returns>
        IChannelPublisher Publisher(string topic);

        /// <summary>
        /// A source in two halves, one that reads the game on the main thread and
        /// one that publishes off it: the way for an Uplink to read live KSP,
        /// Unity or another mod's APIs that are not already on the shared
        /// <see cref="KspSnapshot"/>. Unity APIs are main-thread only, and
        /// <see cref="AddChannelSource"/>'s mapper runs off the main thread, so a
        /// live read from there crashes or returns garbage.
        ///
        /// <para><paramref name="captureOnMainThread"/> runs on the Unity main
        /// thread, once per tick, as the <see cref="KspSnapshot"/> is built. It
        /// is handed that tick's snapshot (for <see cref="KspSnapshot.Ut"/> and
        /// any already-sampled data) and returns plain, self-contained data with
        /// no live KSP or Unity object references.</para>
        ///
        /// <para><paramref name="handleOffMainThread"/> then runs off the main
        /// thread with exactly that captured value, and does the rest: deciding
        /// what changed, building payloads, and publishing to channels obtained from
        /// <see cref="Publisher"/> or <see cref="RegisterDynamicNamespace"/>. It
        /// must not touch any KSP or Unity API; read everything game-facing in
        /// <paramref name="captureOnMainThread"/> and pass it forward as
        /// data.</para>
        ///
        /// <para>A capture or handle that throws disables its owning Uplink from
        /// the next tick onward; every other source, and the rest of this tick,
        /// continues.</para>
        /// <internal>
        /// The capture runs inside GonogoAddon.FixedUpdate in production (a test
        /// driver calls it on whatever thread invokes ChannelEngine.Tick); the
        /// handle runs on the Courier thread.
        /// </internal>
        /// </summary>
        /// <param name="captureOnMainThread">Reads the game on the main thread and returns plain data.</param>
        /// <param name="handleOffMainThread">Receives that data off the main thread and publishes.</param>
        void AddSampledSource(Func<KspSnapshot?, object?> captureOnMainThread, Action<object?> handleOffMainThread);

        /// <summary>
        /// Subscription-gated overload of <see cref="AddSampledSource(Func{KspSnapshot?, object?}, Action{object?})"/>,
        /// with the same capture and handle semantics, plus
        /// <paramref name="subscriptionTopicPrefixes"/>: the topic prefixes this
        /// source produces (e.g. <c>"scansat.coverage."</c>). Gonogo skips
        /// <paramref name="captureOnMainThread"/> entirely on any tick where no
        /// subscribed topic starts with any of them, so a source that does
        /// expensive main-thread work costs nothing while no client is looking.
        /// Pass the prefixes a <see cref="RegisterDynamicNamespace"/> namespace
        /// owns and the exact topics a <see cref="Publisher"/> targets (an exact
        /// topic is its own prefix). Passing no prefixes captures every tick.
        ///
        /// <para>Use this overload only for a capture whose whole effect is its
        /// return value. A late subscriber still gets the current value, because
        /// the capture runs again once a topic is subscribed and a new
        /// subscriber is sent a keyframe.</para>
        ///
        /// <para>A capture that also writes state something else reads must use
        /// the ungated overload. While nobody subscribes, the capture does not
        /// run at all, so every reader of that state sees whatever was last left
        /// there, with no exception or log line. If that reader provides an
        /// exclusive capability, stock is not used in its place either, so a
        /// client is told nothing, or told wrongly that there is nothing to
        /// tell. If the expensive part is building the payload rather than
        /// reading the game, check <see cref="IsAnyTopicSubscribed"/> before
        /// publishing instead.</para>
        /// </summary>
        /// <param name="captureOnMainThread">Reads the game on the main thread and returns plain data.</param>
        /// <param name="handleOffMainThread">Receives that data off the main thread and publishes.</param>
        /// <param name="subscriptionTopicPrefixes">The topic prefixes this source produces.</param>
        void AddSampledSource(Func<KspSnapshot?, object?> captureOnMainThread, Action<object?> handleOffMainThread, params string[] subscriptionTopicPrefixes);

        /// <summary>
        /// Has Gonogo sample the game, and evaluate <paramref name="topic"/>, at least
        /// <paramref name="samplesPerSecond"/> times per game second until the returned
        /// release is disposed. Useful for an Uplink that points something at a moving
        /// craft, such as a ground camera, and needs the craft's place fresher than the
        /// base rate gives while it does. Used by a camera Uplink while one of its
        /// cameras follows a craft.
        ///
        /// <para>The faster rate costs every Uplink's capture a run on each extra tick, so
        /// hold it only while it is needed and dispose the release the moment it is not.
        /// Holds on one Topic stack and the fastest stands. A Topic the operator has asked
        /// to see at a faster rate is not slowed by a hold. <paramref name="topic"/> must be
        /// a Topic the Uplink's manifest declares, and <paramref name="samplesPerSecond"/> a
        /// finite number above zero and at most 50, or this throws.</para>
        /// </summary>
        /// <param name="topic">A Topic this Uplink declares; it is evaluated at the held rate.</param>
        /// <param name="samplesPerSecond">The least rate, in samples per game second.</param>
        /// <returns>The release; disposing it twice is harmless.</returns>
        IDisposable HoldRate(string topic, double samplesPerSecond);

        /// <summary> Whether at least one subscribed topic starts with
        /// <paramref name="topicPrefix"/> (ordinal comparison), right now. The
        /// same check the gated <see cref="AddSampledSource(Func{KspSnapshot?,
        /// object?}, Action{object?}, string[])"/> overload applies, for an
        /// Uplink whose expensive work is driven by an external callback rather
        /// than Gonogo's tick, such as a Harmony postfix that fires on every
        /// kerboscript <c>PRINT</c>.
        ///
        /// <para>Safe to call from the main thread and from off-main-thread
        /// handlers.</para>
        ///
        /// <para>Use it only to skip work whose sole product is the gated
        /// topics. Skipping a publish is always safe, because a late subscriber
        /// is sent a keyframe. Skipping a reading that something else derives
        /// from is not: see the gated <see cref="AddSampledSource(Func{KspSnapshot?,
        /// object?}, Action{object?}, string[])"/> overload for what that looks
        /// like to a client, which is silence or a wrong value stated as fact, and
        /// nothing in a log.</para>
        /// </summary>
        /// <param name="topicPrefix">A topic prefix, or an exact topic.</param>
        /// <returns><c>true</c> when any subscribed topic starts with <paramref name="topicPrefix"/>.</returns>
        bool IsAnyTopicSubscribed(string topicPrefix);

        /// <summary>
        /// Asks the host to sample the game again at its next opportunity, outside its usual cadence, so the
        /// sampled sources are captured on the next frame and not at the next scheduled sample. Useful for an
        /// Uplink that has just changed something in the game that a window of its own reads, such as a part
        /// module it has switched on, and wants the operator to see the result without waiting for the next
        /// sample: while the game clock is stopped, as in the editors, a sample is a second apart. Used by the
        /// part window's second read of a window in flight.
        ///
        /// <para>Any number of calls before the next sample ask for one sample. Safe to call from the main
        /// thread and from off-main-thread handlers. A sample is refused while a scene is loading, and the
        /// request is kept until the host can take it.</para>
        /// </summary>
        void RequestSample();

        /// <summary> Declares a dynamic namespace: a <paramref name="prefix"/>
        /// the calling Uplink owns, plus a <paramref name="template"/> whose
        /// <see cref="ChannelDeclaration.Delivery"/>,
        /// <see cref="ChannelDeclaration.Emission"/> and
        /// <see cref="ChannelDeclaration.Delay"/> apply to every concrete
        /// <c>prefix + subTopic</c> the returned
        /// <see cref="IDynamicChannelSource"/> publishes. The template's
        /// <see cref="ChannelDeclaration.Topic"/> is ignored. Unlike a fixed
        /// channel, nothing under the prefix needs to be declared individually
        /// in <see cref="UplinkManifest.Channels"/>.
        /// </summary>
        /// <param name="prefix">The topic prefix, including its trailing dot, e.g. <c>scansat.coverage.</c>.</param>
        /// <param name="template">The declaration every concrete topic is cloned from.</param>
        /// <returns>The namespace's publisher factory.</returns>
        IDynamicChannelSource RegisterDynamicNamespace(string prefix, ChannelDeclaration template);

        /// <summary>
        /// Registers the handler for a command the calling Uplink declared in
        /// its <see cref="UplinkManifest.Commands"/>. Whether the command rides
        /// the signal delay is decided by its own
        /// <see cref="SitrepCommandAttribute.Delay"/>, not by this call.
        /// </summary>
        /// <typeparam name="TArgs">The command's argument type, decoded from the wire.</typeparam>
        /// <typeparam name="TResult">The handler's result type.</typeparam>
        /// <param name="command">The declared command id.</param>
        /// <param name="handler">Runs the command.</param>
        void AddCommandHandler<TArgs, TResult>(string command, Func<TArgs, TResult> handler);

        /// <summary>
        /// Register a handler that is told which command centre the command came
        /// from, as well as what it said.
        ///
        /// <para>Almost no command needs this: setting a throttle means the
        /// same thing wherever it was sent from. The ones that do are questions
        /// whose result differs per command centre because, under signal delay,
        /// each centre has been told different things: where a craft is going,
        /// what a plan would do. The game's own state is ahead of what every
        /// centre has been told, so it cannot answer them.</para>
        ///
        /// <para>The command centre is the sender's, resolved where the command
        /// entered rather than taken from its arguments, so a client cannot
        /// claim to be another centre.</para>
        /// </summary>
        /// <typeparam name="TArgs">The command's argument type, decoded from the wire.</typeparam>
        /// <typeparam name="TResult">The handler's result type.</typeparam>
        /// <param name="command">The declared command id.</param>
        /// <param name="handler">Runs the command, given its arguments and the sending command centre's id.</param>
        void AddVantageCommandHandler<TArgs, TResult>(
            string command, Func<TArgs, string, TResult> handler);

        /// <summary>
        /// Register a handler that is told which client session sent the
        /// command, as well as what it said.
        ///
        /// <para>For a command whose effect is meant for the screen that sent it
        /// alone, such as opening a window only that screen should see. The
        /// origin is resolved where the command entered, so a client cannot
        /// claim to be another session. A command that did not come from a
        /// client session gets an origin with empty ids.</para>
        /// </summary>
        /// <typeparam name="TArgs">The command's argument type, decoded from the wire.</typeparam>
        /// <typeparam name="TResult">The handler's result type.</typeparam>
        /// <param name="command">The declared command id.</param>
        /// <param name="handler">Runs the command, given its arguments and where it came from.</param>
        void AddSessionCommandHandler<TArgs, TResult>(
            string command, Func<TArgs, CommandOrigin, TResult> handler);

        /// <summary>
        /// Register an evaluator for one <see cref="CommandRequirement.Kind"/>.
        ///
        /// <para>Available to any Uplink, so an Uplink can gate its own
        /// commands on its own conditions rather than only on the kinds Gonogo
        /// ships.</para>
        ///
        /// <para>Registration order across Uplinks is not controllable, so a
        /// command may declare a requirement whose evaluator registers later, or
        /// never. The pairing is therefore validated once every Uplink has
        /// registered: a declared kind with no evaluator is a startup failure,
        /// because a gate nobody can evaluate would never take effect.</para>
        /// </summary>
        /// <param name="evaluator">The evaluator, registered under its <see cref="ICommandGateEvaluator.Kind"/>.</param>
        void AddGateEvaluator(ICommandGateEvaluator evaluator);

        /// <summary>
        /// Contribute one <see cref="CommandRequirement"/> to a command this
        /// Uplink does not own, so an installed mod can impose its own
        /// precondition on a command core declared.
        ///
        /// <para>The Uplink that declares a command knows what the game requires
        /// of it, but not what an installed mod requires. Stock launches any
        /// craft file, for example, while a realism career launches only a
        /// vehicle a launch complex has integrated and rolled out to a pad.</para>
        ///
        /// <para>Contributions add up: every requirement on a command has to
        /// hold, so each call appends one. Contribute only when your mod is
        /// installed; an Uplink whose mod is absent contributes nothing.</para>
        ///
        /// <para>Contributions are evaluated after the owning
        /// Uplink's own declared requirements, in the order they were
        /// contributed, and evaluation stops at the first verdict that is not a
        /// pass. The built-in launch requirements can be decided with no
        /// arguments and so can disable a control in advance; a contributed
        /// requirement that abstained ahead of them would hide every one of
        /// them.</para>
        ///
        /// <para>The requirement's kind still needs an evaluator (<see
        /// cref="AddGateEvaluator"/>), checked once every Uplink has
        /// registered. A contributed requirement nobody can evaluate is a
        /// startup failure for the same reason a declared one is.</para>
        ///
        /// <para>Contributing to a command that does not exist is an error at
        /// validation time rather than a silent no-op: a typo would otherwise
        /// read as a condition that is being enforced.</para>
        /// </summary>
        /// <param name="command">The id of a command another Uplink declares.</param>
        /// <param name="requirement">The precondition to add.</param>
        void AddCommandRequirement(string command, CommandRequirement requirement);

        /// <summary> Register the authoritative one-way signal delay (the
        /// value <c>comms.delay</c> publishes) that Gonogo uses to withhold
        /// <see cref="DelayRole.Delayed"/> channels. <paramref
        /// name="computeOnMainThread"/> runs on the Unity main thread every tick,
        /// whatever any client has subscribed, so it may read the live comms
        /// backend and the delay is enforced even while nobody watches
        /// <c>comms.delay</c>.
        ///
        /// <para>A <paramref name="computeOnMainThread"/> that throws disables
        /// its owning Uplink from the next tick onward. A <c>null</c> result, a
        /// <see cref="CommsDelaySource.None"/> source or a non-positive value
        /// leaves the last known delay in place, so nothing is delivered
        /// earlier than the known delay. With no source registered at all,
        /// every channel is delivered live.</para>
        /// <internal>
        /// A first-class seam because the bundled comms Uplink publishes
        /// comms.delay through a subscription-gated capture-on-main /
        /// handle-on-Courier sampled source, which the engine's per-tick delay
        /// refresh cannot read; without this the reveal gate never learned the
        /// delay and delivered Delayed channels live.
        /// </internal>
        /// </summary>
        /// <param name="computeOnMainThread">Returns this tick's delay to the active vessel, or <c>null</c> to keep the last one.</param>
        void SetSignalDelaySource(Func<KspSnapshot?, CommsDelay?> computeOnMainThread);

        /// <summary> Set the one-way routed signal delay for one vessel's
        /// telemetry: its <c>trackingStation.vessel.&lt;vesselId&gt;.*</c> topics, and any
        /// <see cref="ChannelDeclaration.PerVesselNode"/> namespace keyed by
        /// it, are delayed by this to any command centre with no more specific
        /// delay of its own to the vessel. Call it per vessel on
        /// each capture pass, from the off-main-thread handler of a
        /// <see cref="AddSampledSource(Func{KspSnapshot?, object?},
        /// Action{object?}, string[])"/> source. <see cref="SetSignalDelaySource"/>
        /// is the active vessel's delay; this is any vessel's.
        /// </summary>
        /// <param name="vesselId">The vessel's id (its GUID, as the topic carries it).</param>
        /// <param name="oneWaySeconds">One-way signal delay, in seconds.</param>
        void SetVesselDelay(string vesselId, double oneWaySeconds);

        /// <summary>
        /// Set the one-way signal delay between two command centres: the delay a
        /// command takes travelling from <paramref name="fromCentreId"/> to
        /// <paramref name="toCentreId"/>. The same as a centre's delay to a
        /// fleet craft, except that the destination is a centre, such as a
        /// currency spend sent to the home command. Populate it on each capture
        /// pass, one row per ordered pair of active centres that can reach each
        /// other.
        /// </summary>
        /// <param name="fromCentreId">The sending command centre's id.</param>
        /// <param name="toCentreId">The destination command centre's id.</param>
        /// <param name="oneWaySeconds">One-way signal delay, in seconds.</param>
        void SetCentreDelay(string fromCentreId, string toCentreId, double oneWaySeconds);

        /// <summary>
        /// Replace every command centre's delay home: how long a change to a fact
        /// held at the home command takes to reach each centre, the delay every
        /// <see cref="ChannelDeclaration.HeldAtHome"/> channel rides to it.
        ///
        /// <para>A row is the centre's path home, not a route to the one station
        /// the <see cref="IHomeCommandProvider"/> named. Every ground station reaches home
        /// over the ground network, so a ground centre's row is zero; a crewed
        /// vessel's row is its own control path to whichever station it
        /// reaches, which is the same number a currency award from that vessel
        /// waits before it is booked.</para>
        ///
        /// <para>Pass the whole set on each capture pass, empty included. A
        /// command centre left out has no path home: an active one with no route,
        /// or one that is no longer active. It hears nothing held at home, and
        /// never reads it at zero.</para>
        /// </summary>
        /// <param name="oneWaySecondsByCentre">One-way signal delay home, in seconds, by command centre id.</param>
        void SetHomeCommandDelays(IReadOnlyDictionary<string, double> oneWaySecondsByCentre);

        /// <summary> Replace every centre's delay to the active craft: the
        /// delay each ordinary channel (one with no per-vessel node and not
        /// held at home) rides to that centre, since those channels all
        /// describe whichever craft is active.
        ///
        /// <para>The map is the whole set, not an update. A centre left out
        /// uses the active craft's own signal delay home, and a centre that had a
        /// row on the previous call and has none now loses it.</para>
        /// <internal>
        /// Replacing rather than merging keeps a pilot who switches away from
        /// their own craft from reading the next one instantly on a held zero.
        /// </internal>
        ///
        /// <para>Populate it on each capture pass: zero for the crewed centre
        /// that is the active craft, and its route to the active craft for any
        /// other centre that has one.</para>
        /// </summary>
        /// <param name="oneWaySecondsByCentre">One-way signal delay to the active craft, in seconds, keyed by command centre id.</param>
        void SetActiveVesselDelays(IReadOnlyDictionary<string, double> oneWaySecondsByCentre);

        /// <summary>
        /// Set one vessel's connectivity: its <c>trackingStation.vessel.&lt;vesselId&gt;.*</c>
        /// topics stop updating while its own link is down, independently of
        /// the active vessel. Call it for every vessel on every tick from the
        /// off-main-thread handler of an ungated
        /// <see cref="AddSampledSource(Func{KspSnapshot?, object?}, Action{object?})"/>
        /// source, not one gated on a subscription: a first subscriber's
        /// catch-up shows the vessel as out of contact only if that was reported
        /// while nobody was watching.
        /// <see cref="SetConnectivitySource"/> covers the active vessel.
        /// </summary>
        /// <param name="vesselId">The vessel's id.</param>
        /// <param name="connected">Whether the vessel has a control link now.</param>
        void SetVesselConnectivity(string vesselId, bool connected);

        /// <summary>
        /// Register the authoritative connected or disconnected state of the
        /// active vessel's control link, which Gonogo uses to stop delivering
        /// <see cref="DelayRole.Delayed"/> channels during an outage.
        /// <paramref name="computeOnMainThread"/> runs on the Unity main thread
        /// every tick, whatever any client has subscribed, like
        /// <see cref="SetSignalDelaySource"/>, so it may read the live comms
        /// backend.
        ///
        /// <para>Separate from the delay because a down link and a connected
        /// zero-distance link both have a zero delay: only a real disconnected
        /// state stops delivery. While disconnected, nothing new is delivered on
        /// any <see cref="DelayRole.Delayed"/> channel, which holds its last
        /// value, while <see cref="DelayRole.TrueNow"/> channels
        /// (<c>comms.delay</c>, <c>comms.connectivity</c>, <c>time.*</c>,
        /// <c>trackingStation.bodies</c>) keep flowing, so the operator sees the outage
        /// live. On reconnect what was withheld is delivered. If the active
        /// vessel changes while the link is down, what was withheld is
        /// discarded and never delivered.</para>
        ///
        /// <para>A source that throws disables its owning Uplink and the link
        /// is treated as connected. A <c>null</c> result leaves the last known
        /// state in place. With no source registered, the link is always
        /// treated as connected.</para>
        /// </summary>
        /// <param name="computeOnMainThread">Returns whether the active vessel is connected now, or <c>null</c> to keep the last state.</param>
        void SetConnectivitySource(Func<KspSnapshot?, bool?> computeOnMainThread);

        /// <summary>
        /// Register the source of every break this tick in any watched
        /// subject's route home, such as a relay destroyed while signal was
        /// crossing it. Each break names its own subject, so a relay dying
        /// under a craft that is not on screen stops that craft's telemetry and
        /// no one else's. Runs on the Unity main thread every tick, like
        /// <see cref="SetSignalDelaySource"/> and
        /// <see cref="SetConnectivitySource"/>, and is handed the tick's UT, so
        /// it may read the comms backend's hop geometry and routing.
        ///
        /// <para>A break is about signal already in flight, which neither the
        /// delay nor connectivity describes: a relay dying mid-flight can leave
        /// the craft connected by another route while the samples crossing the
        /// dead one are lost. A break drops those samples.</para>
        ///
        /// <para>A break carries a position as well as an instant, because
        /// position decides whether a sample is lost: signal already past the
        /// break point is on the far leg and arrives normally.</para>
        ///
        /// <para>Nothing about a break reaches the wire; a client sees only the
        /// silence it produces.</para>
        ///
        /// <para>A source that throws disables its owning Uplink. A <c>null</c>
        /// or empty result means no break this tick. With no source registered,
        /// every recorded sample is delivered at its own signal delay whatever
        /// became of the route.</para>
        /// <internal>
        /// Sitrep.Host.Comms.PathBreakWatch is the shipped producer; its doc
        /// comment carries the reroute-versus-destruction discrimination and the
        /// warp domain the result is only valid inside.
        /// </internal>
        /// </summary>
        /// <param name="computeOnMainThread">Given the tick's snapshot and UT in seconds, returns the breaks this tick, or <c>null</c> for none.</param>
        void SetPathBreakSource(Func<KspSnapshot?, double, IReadOnlyList<PathBreak>?> computeOnMainThread);

        /// <summary>
        /// Scale every signal delay by <paramref name="factor"/> until the
        /// returned handle is disposed. <c>2</c> doubles each signal delay,
        /// <c>0.5</c> halves it, and <c>0</c> switches delay off entirely, so
        /// telemetry arrives live and commands land at once.
        ///
        /// <para>Every modifier in force multiplies: two Uplinks each holding
        /// <c>2</c> make every delay four times its signal delay, and any one
        /// holding <c>0</c> switches delay off whatever the others hold. The
        /// operator's own delay settings are applied the same way, so a
        /// modifier composes with them rather than overriding them.</para>
        ///
        /// <para>The factor reaches every place a delay is read at once: the
        /// release of delayed telemetry, <c>comms.delay</c>, each fleet craft's
        /// own signal delay, each command centre's, and when a change in the
        /// career is announced. Hold a modifier for as long as its condition
        /// lasts and dispose it when the condition ends; disposing twice is
        /// harmless.</para>
        ///
        /// <para>Nothing about a modifier reaches the wire. A client sees the
        /// delay it produces, and an Uplink that wants the operator to know why
        /// says so itself.</para>
        /// </summary>
        /// <param name="factor">The multiplier: zero or a positive, finite number.</param>
        /// <param name="reason">Why the delay is scaled, in a few words, for the mod's log.</param>
        /// <returns>The handle whose disposal withdraws the modifier.</returns>
        /// <exception cref="ArgumentOutOfRangeException"><paramref name="factor"/> is negative, NaN or infinite.</exception>
        /// <exception cref="ArgumentException"><paramref name="reason"/> is null or blank.</exception>
        IDisposable RegisterDelayModifier(double factor, string reason);

        /// <summary>The capability and provider registry, through which an
        /// Uplink provides a capability or resolves one another Uplink provides.
        /// See <see cref="Sitrep.Contract.Kernel"/>.</summary>
        Kernel Kernel { get; }

        /// <summary>
        /// Mark the Uplink that is registering now as available or unavailable
        /// (see <see cref="Availability"/>), so an Uplink whose mod is not
        /// installed says so and returns instead of throwing. The rest of
        /// Gonogo loads either way.
        ///
        /// <para>Registration time only: it applies to the Uplink whose
        /// <see cref="ISitrepUplink.Register"/> is on the stack, so a call from a
        /// callback, a command handler, or anywhere after
        /// <see cref="ISitrepUplink.Register"/> has returned writes nothing. That
        /// call is logged rather than dropped in silence, and the state it wanted
        /// to report belongs on <see cref="ISitrepUplink.Health"/>, which is
        /// polled for exactly this.</para>
        /// </summary>
        /// <param name="availability">The Uplink's availability.</param>
        void SetAvailability(Availability availability);

        /// <summary>
        /// Make <paramref name="topic"/>'s next sample an unconditional
        /// keyframe, the same as a first subscriber receives. Use it when the
        /// subject a channel describes changes identity mid-stream (the active
        /// vessel switches, say): the next sample must then be a full keyframe,
        /// not something a deadband or cadence rule can suppress or delay.
        ///
        /// <para>Call it only from within a registered
        /// <see cref="ISnapshotSampler.Sample"/> or a command handler, which run
        /// on Gonogo's sampling thread; calling it from other code races the
        /// channel's emission state.</para>
        /// <internal>
        /// Forces the next ChannelEmitter.Decide, the same mechanism as
        /// ChannelEmitter.NotifySubscribed on a 0-to-1 subscribe. The
        /// load-bearing caller is VesselEpochSampler. Samplers and command
        /// handlers both run on the Courier thread.
        /// </internal>
        /// </summary>
        /// <param name="topic">The topic whose next sample is forced.</param>
        void ForceKeyframe(string topic);

        /// <summary>
        /// Return exactly the given <paramref name="topics"/> to the state of a
        /// channel that has never emitted a real value, so a null is again
        /// withheld rather than sent as confirmed-empty (see
        /// <see cref="ChannelDeclaration.AbsenceIsData"/>). Call it alongside
        /// <see cref="ForceKeyframe"/>, not instead of it, when a channel's
        /// subject switches: a channel the new subject has never populated then
        /// reads as waiting for its first value, rather than inheriting the
        /// previous subject's state and announcing an absence the new subject
        /// never had.
        ///
        /// <para>Call it only from within a registered
        /// <see cref="ISnapshotSampler.Sample"/> or a command handler, the same
        /// rule as <see cref="ForceKeyframe"/>.</para>
        /// <internal>
        /// Clears ChannelEngine's _born guard without touching the emitter's
        /// force-keyframe state. VesselEpochSampler calls it for every topic it
        /// owns on a subject switch.
        /// </internal>
        /// </summary>
        /// <param name="topics">The topics to reset.</param>
        void ResetChannelBirth(IEnumerable<string> topics);
    }

    /// <summary>
    /// The interface every Uplink implements: the C# half of an Uplink, which
    /// declares its channels and commands and registers the pieces that serve
    /// them against an <see cref="IUplinkHost"/>. It never touches transport or
    /// threading itself.
    ///
    /// <para>Mark the class with <see cref="SitrepUplinkAttribute"/> so Gonogo
    /// finds it. <see cref="Manifest"/> is read first, then
    /// <see cref="Register"/> runs once, and <see cref="Health"/> is polled from
    /// then on. An exception from <see cref="Register"/> disables that Uplink
    /// alone.</para>
    ///
    /// <para><c>Sitrep.Contract</c> alone is enough to implement it: nothing in
    /// <see cref="Register"/>'s signature, directly or transitively, lives in
    /// another assembly.</para>
    /// </summary>
    /// <category>Uplink API</category>
    /// <categoryDescription>
    /// What an Uplink's plugin implements to join Gonogo: the Uplink and its
    /// manifest, its health and settings, and the provider and backend interfaces
    /// through which it supplies comms, science, crew, alarms, manoeuvre plans or
    /// ISRU to the rest of the mod.
    /// </categoryDescription>
    public interface ISitrepUplink
    {
        /// <summary>
        /// Everything this Uplink declares: its id, its channels, its commands.
        ///
        /// <para>Read before <see cref="Register"/> and constant for the
        /// Uplink's lifetime, so it must not depend on game state. A channel
        /// published or a command handled that it does not declare is refused
        /// at registration.</para>
        /// </summary>
        UplinkManifest Manifest { get; }

        /// <summary> Register this Uplink's channel sources, command handlers
        /// and providers. Called once, on the main thread, at load.
        ///
        /// <para>Throwing here, or calling <see
        /// cref="IUplinkHost.SetAvailability"/> with an unavailable status,
        /// disables this Uplink only; every other Uplink is unaffected.</para>
        /// </summary>
        /// <param name="host">What the Uplink registers against.</param>
        void Register(IUplinkHost host);

        /// <summary> Returns this Uplink's current health. Only the Uplink
        /// knows what ready means for it, such as a CPU on the vessel or a
        /// comms backend elected. An Uplink with nothing to report returns <see
        /// cref="UplinkHealth.Healthy"/>.
        ///
        /// <para>Polled on every sample, off the main thread, so it must be
        /// cheap, must not block, and must not touch the game. A throw is
        /// reported as <see cref="UplinkHealthState.Degraded"/> with the
        /// exception message as <see cref="UplinkHealth.Detail"/>, and does not
        /// disable the Uplink's channels or commands.</para>
        /// </summary>
        UplinkHealth Health();
    }

    /// <summary>
    /// Optional second interface for an Uplink that owns a capability. Every
    /// implementation's <see cref="DeclareCapabilities"/> runs before any
    /// Uplink's <see cref="ISitrepUplink.Register"/>, so a capability exists
    /// before another Uplink tries to provide for it.
    ///
    /// <para>Discovery fixes no order between Uplinks, and
    /// <see cref="Kernel.RegisterProvider"/> throws for a capability not yet
    /// registered, so a provider (a RealAntennas comms backend, say) could
    /// otherwise load before the capability it serves. So capability
    /// declarations go here, through
    /// <see cref="Kernel.RegisterCapability"/>, and providers still register in
    /// <see cref="ISitrepUplink.Register"/>. An Uplink that owns no capability
    /// does not implement this.</para>
    /// </summary>
    /// <category>Uplink API</category>
    public interface IUplinkCapabilityDeclarer
    {
        /// <summary>
        /// Register this Uplink's capability descriptors on
        /// <paramref name="kernel"/>. Runs once, on the main thread, before any
        /// <see cref="ISitrepUplink.Register"/>. Throwing here disables this Uplink
        /// only, and its <see cref="ISitrepUplink.Register"/> is then skipped.
        /// </summary>
        /// <param name="kernel">The capability and provider registry.</param>
        void DeclareCapabilities(Kernel kernel);
    }

    /// <summary>
    /// Optional second interface for an Uplink that remembers what it last
    /// published, so it can forget it when the timeline is reset.
    ///
    /// <para>The timeline is reset when the game loads another save or rewinds
    /// to an earlier time (a quickload). Every client is told to resynchronise,
    /// and each channel starts again as if nothing had been sent, so a value an
    /// Uplink withholds because it matches the one it published before the reset
    /// is never delivered again. An Uplink that keeps such a cache clears it in
    /// <see cref="OnTimelineReset"/> and publishes afresh.</para>
    ///
    /// <para>Used by an Uplink that publishes a body's map layers only when
    /// they change, so that a widget already open shows them after a load.</para>
    /// </summary>
    /// <category>Uplink API</category>
    public interface IUplinkTimelineListener
    {
        /// <summary>
        /// Called after the timeline was reset, on Gonogo's sampling thread, the
        /// same thread as <see cref="ISnapshotSampler.Sample"/>. A throw is
        /// reported and does not affect other Uplinks.
        /// </summary>
        /// <param name="saveChanged"><c>true</c> when the game loaded a different
        /// save, <c>false</c> when it rewound within the same one.</param>
        void OnTimelineReset(bool saveChanged);
    }

    /// <summary>
    /// Coarse self-reported health for one <see cref="ISitrepUplink"/>, as
    /// returned by <see cref="ISitrepUplink.Health"/>.
    /// </summary>
    /// <category>Uplink API</category>
    public enum UplinkHealthState
    {
        /// <summary>Working as it should.</summary>
        Healthy,

        /// <summary>Registered and working, but something it needs is missing
        /// or wrong.</summary>
        Degraded,

        /// <summary>Not usable at all: none of its channels will carry
        /// anything.</summary>
        Unavailable,

        /// <summary>Registered and waiting for the mod it integrates to finish
        /// loading. It becomes <see cref="Healthy"/> or <see cref="Unavailable"/>
        /// by itself, with nothing for the operator to do.</summary>
        Starting,
    }

    /// <summary> One labelled diagnostic on an <see cref="UplinkHealth"/>:
    /// which file, which build, which hash, whatever an operator would have to
    /// quote when reporting this Uplink's state to somebody else.
    ///
    /// <para>Both halves are display text; nothing parses them.</para>
    ///
    /// <para>Facts are for what would go in a bug report: a count or a version,
    /// not a sentence. A number that changes as the mission runs is telemetry and
    /// belongs on a channel, where it gets a unit, a delay role and a
    /// history.</para>
    /// </summary>
    /// <category>Uplink API</category>
    public readonly struct UplinkHealthFact
    {
        /// <summary>What the value is, in the operator's terms, e.g.
        /// "binary".</summary>
        public string Label { get; }

        /// <summary>The value as it should read on a screen. Null when the Uplink
        /// knows the fact applies but has not established it.</summary>
        public string? Value { get; }

        /// <summary>One labelled fact.</summary>
        /// <param name="label">What the value is, in the operator's terms.</param>
        /// <param name="value">The value as it should read, or null when not yet established.</param>
        public UplinkHealthFact(string label, string? value)
        {
            Label = label;
            Value = value;
        }
    }

    /// <summary>
    /// One <see cref="ISitrepUplink.Health"/> result: a coarse
    /// <see cref="State"/> plus an optional <see cref="Detail"/> sentence saying
    /// what "ready" means for this Uplink (e.g. "no active CPU selected").
    /// Gonogo never writes or parses <see cref="Detail"/>; it is display-only
    /// text the Uplink itself writes.
    ///
    /// <para><see cref="Facts"/> are labelled rows beneath it: what somebody
    /// diagnosing the state would need to quote, such as the version of the mod
    /// the Uplink depends on.</para>
    /// </summary>
    /// <category>Uplink API</category>
    public readonly struct UplinkHealth
    {
        /// <summary>The overall state.</summary>
        public UplinkHealthState State { get; }

        /// <summary>The sentence an operator reads under <see cref="State"/>,
        /// or null for nothing to add.</summary>
        public string? Detail { get; }

        /// <summary>
        /// Labelled diagnostics, in the order the author wants them read. Never
        /// null: an Uplink with nothing to add reports an empty list, so a client
        /// enumerates unconditionally.
        /// </summary>
        public IReadOnlyList<UplinkHealthFact> Facts { get; }

        /// <summary>
        /// Whether this Uplink says the problem it reports prevents Gonogo from
        /// starting. Set with <see cref="PreventingStart"/>; false for every other
        /// result. Gonogo's main screen does not open while an installed Uplink
        /// reports true, and shows <see cref="Detail"/> as the reason, so the
        /// Uplink's own words are what the operator reads. It is honoured whatever
        /// the <see cref="State"/>, and nothing sets it on an Uplink's behalf:
        /// an Uplink whose dependency is absent reports
        /// <see cref="UplinkHealthState.Unavailable"/> and starts normally unless
        /// its author also marks the result this way.
        /// </summary>
        public bool PreventsStart { get; }

        /// <summary>A result with no facts.</summary>
        /// <param name="state">The coarse state.</param>
        /// <param name="detail">The sentence under the state, or null.</param>
        public UplinkHealth(UplinkHealthState state, string? detail = null)
            : this(state, detail, null)
        {
        }

        /// <summary>A result with labelled facts.</summary>
        /// <param name="state">The coarse state.</param>
        /// <param name="detail">The sentence under the state, or null.</param>
        /// <param name="facts">The facts in reading order; null reads as none.</param>
        public UplinkHealth(
            UplinkHealthState state,
            string? detail,
            IReadOnlyList<UplinkHealthFact>? facts)
        {
            State = state;
            Detail = detail;
            Facts = facts ?? NoFacts;
            PreventsStart = false;
        }

        private UplinkHealth(
            UplinkHealthState state,
            string? detail,
            IReadOnlyList<UplinkHealthFact> facts,
            bool preventsStart)
        {
            State = state;
            Detail = detail;
            Facts = facts;
            PreventsStart = preventsStart;
        }

        /// <summary>
        /// This result, marked as preventing Gonogo from starting: the main screen
        /// stays closed, naming this Uplink and showing <see cref="Detail"/>, until
        /// the Uplink reports something else. Use it for a state the operator has
        /// to fix before any dashboard is worth showing, and give the result a
        /// detail that says what to do, since that sentence is the whole message.
        /// </summary>
        /// <returns>The same result with <see cref="PreventsStart"/> true.</returns>
        public UplinkHealth PreventingStart() =>
            new UplinkHealth(State, Detail, Facts ?? NoFacts, true);

        private static readonly UplinkHealthFact[] NoFacts = new UplinkHealthFact[0];

        /// <summary>
        /// Healthy, with nothing to add: what an Uplink with nothing to report
        /// returns from <see cref="ISitrepUplink.Health"/>.
        /// </summary>
        public static readonly UplinkHealth Healthy = new UplinkHealth(UplinkHealthState.Healthy);

        /// <summary>
        /// Working, but not as it should be: the Uplink is registered and its
        /// dependency is present, and something it needs is missing or wrong
        /// (no CPU selected, a capture that threw, a version it does not
        /// recognise). <paramref name="detail"/> is the sentence an operator
        /// reads under the state; without it they have nothing to act on.
        /// </summary>
        /// <param name="detail">Why, in the operator's terms. Required.</param>
        /// <param name="facts">Labelled facts, or null for none.</param>
        public static UplinkHealth Degraded(
            string detail,
            IReadOnlyList<UplinkHealthFact>? facts = null) =>
            new UplinkHealth(UplinkHealthState.Degraded, detail, facts);

        /// <summary>
        /// Not usable at all: the mod this Uplink integrates is absent, or a
        /// capability it depends on never resolved, so none of its channels
        /// will carry anything. <paramref name="detail"/> says which, in the
        /// operator's terms.
        /// </summary>
        /// <param name="detail">Which, in the operator's terms. Required.</param>
        /// <param name="facts">Labelled facts, or null for none.</param>
        public static UplinkHealth Unavailable(
            string detail,
            IReadOnlyList<UplinkHealthFact>? facts = null) =>
            new UplinkHealth(UplinkHealthState.Unavailable, detail, facts);

        /// <summary>
        /// Registered and waiting for the mod it integrates to finish loading, which
        /// it will do by itself: the Uplink becomes <see cref="UplinkHealthState.Healthy"/>
        /// or <see cref="UplinkHealthState.Unavailable"/> without the operator doing
        /// anything. Gonogo holds the Uplink's client back until then rather than
        /// refusing it. <paramref name="detail"/> says what it is waiting for, in the
        /// operator's terms.
        /// </summary>
        /// <param name="detail">What it is waiting for, in the operator's terms. Required.</param>
        /// <param name="facts">Labelled facts, or null for none.</param>
        public static UplinkHealth Starting(
            string detail,
            IReadOnlyList<UplinkHealthFact>? facts = null) =>
            new UplinkHealth(UplinkHealthState.Starting, detail, facts);
    }

}
