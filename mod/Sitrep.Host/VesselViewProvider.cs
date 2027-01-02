using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Propagation;

namespace Sitrep.Host
{
    /// <summary>
    /// KSP-free mapping logic for the four M1 "core" vessel channels,
    /// <c>vessel.identity</c>/<c>vessel.orbit</c>/<c>vessel.orbit.truth</c>/
    /// <c>vessel.flight</c>: the Task 1 foundation for the vessel telemetry
    /// uplink. Reads <see cref="KspSnapshot.Values"/>'s <c>"vessel"</c> groups (see
    /// <c>Gonogo.KSP.KspHost.BuildVesselEntry</c>'s doc comment for the raw
    /// shape) and produces the typed <c>Sitrep.Contract</c> POCOs. Every
    /// <c>Build*</c> method returns <c>null</c> (never a partially-populated
    /// record) when its required raw data is missing (R1: absence is typed,
    /// never a sentinel default).
    ///
    /// <para><b>Subject provenance</b> (the M1 "must-ship, unretrofittable"
    /// rule): every payload's <c>Meta.Source</c> is
    /// stamped <c>"vessel:&lt;guid&gt;"</c> from <c>vessel.identity.id</c>, so
    /// a sample is always attributable to the vessel it describes even across
    /// a vessel switch. Epoching that switch into a clean keyframe boundary is
    /// <see cref="VesselEpochSampler"/>'s job (a registered
    /// <see cref="ISnapshotSampler"/>): this class only produces payloads,
    /// never touches the emitter.</para>
    ///
    /// <para><b>Wire adapter (the <c>*Wire</c> methods):</b>
    /// <see cref="Sitrep.Contract.Serialization.JsonWriter.AppendValue"/> only
    /// knows how to serialize <c>null</c>/bool/numeric/string/
    /// <c>IDictionary&lt;string, object?&gt;</c>/<c>IEnumerable</c>: an
    /// arbitrary typed POCO (like <see cref="VesselIdentity"/>) falls through
    /// to its "unsupported CLR value type" throw, which
    /// <c>ChannelEngine</c>'s delivery-time guard would treat as a genuinely
    /// poisoned payload and fail-soft the whole uplink (see
    /// <c>Sitrep.Host.IntegrationTests.ChannelEngineTests.
    /// GenuinelyUnserializablePayloadFailsSoftTheOwningUplinkInsteadOfRecurringSilently</c>,
    /// which deliberately pins that behavior for a genuinely-unrecognized
    /// type). Rather than widen <c>JsonWriter</c> itself: a shared,
    /// widely-depended-on class where doing so would blur that intentional
    /// safety net: each payload type gets a small, explicit
    /// <c>ToWire</c> flattening into the same
    /// <c>Dictionary&lt;string, object?&gt;</c> tree shape
    /// <c>SystemViewProvider.BuildSystemBodies</c> already uses. The
    /// <c>Build*Wire</c> methods (typed mapper + flatten) are what
    /// <c>VesselUplink.Register</c> actually hands to
    /// <c>IUplinkHost.AddChannelSource</c>; the plain <c>Build*</c> methods
    /// are the typed logic itself, exercised directly by unit/replay
    /// tests.</para>
    /// </summary>
    public static class VesselViewProvider
    {
        public const string IdentityTopic = "vessel.identity";
        public const string OrbitTopic = "vessel.orbit";
        public const string OrbitTruthTopic = "vessel.orbit.truth";
        public const string FlightTopic = "vessel.flight";

        public const string AttitudeTopic = "vessel.attitude";
        public const string ResourcesTopic = "vessel.resources";
        public const string ThermalTopic = "vessel.thermal";
        public const string ControlTopic = "vessel.control";
        public const string PhysicsModeTopic = "vessel.physics.mode";
        public const string CommsTopic = "vessel.comms";
        public const string PropulsionTopic = "vessel.propulsion";
        public const string ManeuverTopic = "vessel.maneuver";
        public const string TargetTopic = "vessel.target";
        public const string CrewTopic = "vessel.crew";

        /// <summary>Stock cargo carried by the vessel's parts: the supply aboard, distinct from what each kerbal is holding on <see cref="CrewTopic"/>.</summary>
        public const string InventoryTopic = "vessel.inventory";
        public const string StructureTopic = "vessel.structure";
        public const string WarpTopic = "time.warp";
        public const string CalendarTopic = "time.calendar";

        public const string DockTopic = "vessel.dock";
        public const string SurfaceTopic = "vessel.surface";
        public const string LandingTopic = "vessel.landing";
        public const string LightTopic = "vessel.light";

        /// <summary>
        /// The active-vessel topics a craft can report whether or not it is the
        /// active one, each kept in every craft's lane (see
        /// <see cref="ICraftLaneHost"/>). Its target is the one saved with it,
        /// which the game puts back when it is flown again. The rest are of the
        /// flown craft alone: what its pilot sees around it.
        /// </summary>
        public static readonly IReadOnlyList<string> LaneTopics = new[]
        {
            IdentityTopic,
            OrbitTopic,
            FlightTopic,
            AttitudeTopic,
            ResourcesTopic,
            ThermalTopic,
            PhysicsModeTopic,
            PropulsionTopic,
            CrewTopic,
            CommsTopic,
            StructureTopic,
            SurfaceTopic,
            VesselPartsViewProvider.PartsTopic,
            ControlTopic,
            InventoryTopic,
            ManeuverTopic,
            TargetTopic,
            StageDeltaVViewProvider.StagesTopic,
            StageDeltaVViewProvider.SummaryTopic,
        };

        /* The rest read nothing for a craft on rails when the save was not read, which does not say their last reading stopped being true. */
        private static bool WithdrawnWhenNotRead(string topic) =>
            topic == StageDeltaVViewProvider.StagesTopic || topic == StageDeltaVViewProvider.SummaryTopic;

        /* A craft read with no target has none, where a craft whose target was not read says nothing of it. */
        private static Func<KspSnapshot, bool>? ReadFrom(string topic)
        {
            if (topic != TargetTopic)
            {
                return null;
            }
            return snapshot => GetVesselGroup(snapshot) is { } vessel && vessel.ContainsKey("target");
        }

        /// <summary>Keeps each of <see cref="LaneTopics"/> that <paramref name="wanted"/> accepts, or all of them with none given, in every craft's lane.</summary>
        public static void FollowInLanes(ICraftLaneHost lanes, Func<string, bool>? wanted = null)
        {
            foreach (var topic in LaneTopics)
            {
                if (wanted == null || wanted(topic))
                {
                    lanes.FollowActiveCraft(topic, WithdrawnWhenNotRead(topic), ReadFrom(topic));
                    if (topic == CommsTopic)
                    {
                        lanes.SayNothingWhile(topic, CommsUnread);
                    }
                }
            }
        }

        /// <summary>
        /// Set on a craft whose link the game has not worked out yet, as in the
        /// moment after it comes on screen. Without it the missing reading would
        /// read as a craft that has no radio.
        /// </summary>
        public const string CommsUnreadKey = "commsUnread";

        /// <summary>
        /// Set on the identity group of a craft the game calls flying while it is only
        /// between two small bounces on the ground (<see cref="GroundStanding"/>).
        /// </summary>
        public const string BouncingKey = "bouncing";

        private static bool CommsUnread(KspSnapshot snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            return vessel != null && GetBool(vessel, CommsUnreadKey) == true;
        }

        /// <summary>
        /// The <c>eva.crew</c> channel: which kerbals are currently outside a craft.
        /// Each command centre is sent the kerbals it has heard are outside, each from the
        /// craft they left and at that craft's delay (<see cref="Comms.CraftOutside"/>);
        /// each kerbal's suit state is on its own <see cref="EvaKerbalPrefix"/> Topic.
        ///
        /// <para>Read from the snapshot root rather than the vessel group, and
        /// that is the whole reason it is not part of <c>vessel.crew</c>: while
        /// a kerbal is on EVA the vessel group is still the craft they left
        /// (<c>Gonogo.KSP.ActiveVesselScope</c> reports the parent), so a kerbal
        /// outside appears in no vessel group at all. See
        /// <see cref="BuildEvaCrew"/>.</para>
        /// </summary>
        public const string EvaCrewTopic = "eva.crew";

        /// <summary>The namespace of each kerbal's own state Topic, <c>eva.kerbal.&lt;vessel id&gt;.state</c>.</summary>
        public const string EvaKerbalPrefix = "eva.kerbal.";

        /// <summary>
        /// The snapshot root key listing kerbals outside a craft that are not loaded: each one's
        /// id, name and parent, with no suit state.
        /// </summary>
        public const string EvaUnloadedKey = "evaCrewUnloaded";

        /// <summary>
        /// Whether a kerbal in either list is within physics range of the craft it left, which holds
        /// whichever craft the game has in focus. True for a kerbal whose craft is not known.
        /// </summary>
        public const string EvaNearParentKey = "nearParent";

        /// <summary>The segment after a kerbal's vessel id in its own Topic.</summary>
        public const string EvaKerbalField = "state";

        /// <summary>All M1 vessel(+time.warp, see <see cref="WarpState"/>'s doc comment for the scoping note) topics, shared by <see cref="Gonogo.KSP.VesselUplink"/>'s manifest (in Gonogo.KSP) and <see cref="VesselEpochSampler"/>'s force-keyframe fan-out.</summary>
        public static readonly IReadOnlyList<string> Topics = new[]
        {
            IdentityTopic, OrbitTopic, OrbitTruthTopic, FlightTopic,
            AttitudeTopic, ResourcesTopic, ThermalTopic, ControlTopic, PhysicsModeTopic, CommsTopic,
            PropulsionTopic, ManeuverTopic, TargetTopic, CrewTopic, StructureTopic, WarpTopic,
            CalendarTopic, DockTopic, SurfaceTopic, LandingTopic, LightTopic,
        };

        /// <summary>
        /// Payload fields a connection is sent only when they change, by Topic: large
        /// values the game retakes far less often than the Topic is sent, which repeat
        /// unchanged on every sample in between.
        /// </summary>
        public static readonly IReadOnlyDictionary<string, IReadOnlyList<string>> FieldsSentOnChange =
            new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal)
            {
                [LandingTopic] = new[] { "siteHeights", "viewHeights", "horizonAngles" },
            };


        public static VesselIdentity? BuildIdentity(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetGroup(vessel, "identity", out var identity))
            {
                return null;
            }

            var vesselId = GetString(identity, "id");
            if (string.IsNullOrEmpty(vesselId))
            {
                // No stable subject id -- can't attribute this sample to
                // anything (R1: an unattributable payload is worse than no
                // payload at all).
                return null;
            }

            int? parentBodyIndex = null;
            var parentBodyName = GetString(identity, "parentBody");
            if (parentBodyName != null)
            {
                parentBodyIndex = ResolveBodyIndex(snapshot!, parentBodyName);
            }

            var situation = ParseSituation(GetString(identity, "situation"));

            return new VesselIdentity
            {
                VesselId = vesselId!,
                Name = GetString(identity, "name") ?? "",
                VesselType = ParseVesselType(GetString(identity, "vesselType")),
                Situation = situation,
                OnGround = IsOnGround(situation, GetBool(identity, BouncingKey) == true),
                ParentBodyIndex = parentBodyIndex,
                LaunchUt = ResolveLaunchUt(snapshot!, vessel, identity, situation),
                Meta = BuildMeta(vesselId!),
            };
        }

        private static bool? IsOnGround(Situation situation, bool bouncing) =>
            situation == Situation.Unknown
                ? (bool?)null
                : bouncing || situation == Situation.Landed || situation == Situation.Splashed || situation == Situation.PreLaunch;

        /// <summary>
        /// The UT the vessel's mission clock started from, or null while it has not.
        ///
        /// <para>Null in PreLaunch, because KSP re-stamps <c>Vessel.launchTime</c> to the
        /// current UT on every update until the craft leaves the pad. A value there would
        /// move with the clock, and a consumer's <c>viewUt - launchUt</c> would read a
        /// positive mission time for a craft that has not launched.</para>
        ///
        /// <para>Otherwise KSP's own <c>launchTime</c>, which is fixed from liftoff.
        /// <c>Ut - missionTime</c> is only the fallback for a snapshot that predates the
        /// field: the two halves of it are read at different moments, so under warp it
        /// wanders by seconds between samples.</para>
        /// </summary>
        private static double? ResolveLaunchUt(
            KspSnapshot snapshot,
            IDictionary<string, object?> vessel,
            IDictionary<string, object?> identity,
            Situation situation)
        {
            if (situation == Situation.PreLaunch)
            {
                return null;
            }

            var launchTime = GetDouble(identity, "launchTime");
            if (launchTime.HasValue)
            {
                return launchTime.Value;
            }

            if (TryGetGroup(vessel, "flight", out var flight))
            {
                var missionTime = GetDouble(flight, "missionTime");
                if (missionTime.HasValue)
                {
                    return snapshot.Ut - missionTime.Value;
                }
            }

            return null;
        }

        public static VesselOrbit? BuildOrbit(KspSnapshot? snapshot) =>
            BuildOrbit(snapshot, countdownsOnRails: false);

        /// <summary>
        /// The orbit as the simulation reads it for a threshold alarm. KSP's apsis
        /// countdowns are live on rails as well as under physics, and a threshold on
        /// one has to see them whenever the game is warping: the wire withholds them
        /// there to keep its change gate quiet, which is a rule about what is
        /// published and not about what the simulation can read.
        /// </summary>
        private static VesselOrbit? BuildOrbit(KspSnapshot? snapshot, bool countdownsOnRails)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "orbit", out var orbit))
            {
                // Either the group build threw (omitted) or it returned an
                // explicit null (no orbit driver -- e.g. a just-spawned EVA
                // before it attaches) -- both mean "no orbit data this
                // tick," never a fabricated record.
                return null;
            }

            return MapOrbit(orbit, vesselId, snapshot!, QualityOf(vessel), countdownsOnRails);
        }

        /// <summary>
        /// The typed-mapping half of <see cref="BuildOrbit"/>, factored out
        /// so <see cref="BuildTarget"/> can reuse the exact same elements
        /// mapping for a target's orbit (<c>VesselTarget.Orbit</c> reuses
        /// <see cref="VesselOrbit"/> itself -- see that field's doc comment
        /// on why that reuse is load-bearing, not incidental). Returns
        /// <c>null</c> on any missing required field, same rules as
        /// <see cref="BuildOrbit"/>.
        /// </summary>
        private static VesselOrbit? MapOrbit(IDictionary<string, object?> orbit, string vesselId, KspSnapshot snapshot, Quality quality, bool countdownsOnRails = false)
        {
            var sma = GetDouble(orbit, "sma");
            var ecc = GetDouble(orbit, "ecc");
            var inc = GetDouble(orbit, "inc");
            // lan/argPe are outside the "all required" guard below: each is individually nullable, so an absent one nulls only itself.
            var lan = GetDouble(orbit, "lan");
            var argPe = GetDouble(orbit, "argPe");
            var maae = GetDouble(orbit, "meanAnomalyAtEpoch");
            var epoch = GetDouble(orbit, "epoch");
            var mu = GetDouble(orbit, "mu");
            var referenceBodyName = GetString(orbit, "referenceBody");

            if (!sma.HasValue || !ecc.HasValue || !inc.HasValue ||
                !maae.HasValue || !epoch.HasValue || !mu.HasValue ||
                referenceBodyName == null)
            {
                // A partial orbit record is worse than none -- every field
                // here (other than lan/argPe, see above) is required for
                // self-sufficient propagation.
                return null;
            }

            var referenceBodyIndex = ResolveBodyIndex(snapshot, referenceBodyName);
            if (referenceBodyIndex == null)
            {
                return null;
            }

            OrbitEncounter? encounter = null;
            if (TryGetGroup(orbit, "encounter", out var rawEncounter))
            {
                var transitionType = ParseTransitionType(GetString(rawEncounter, "transitionType"));
                var transitionUt = GetDouble(rawEncounter, "transitionUt");
                // Fix A (O-9 reproduced) defensive backstop: KspHost.BuildOrbit
                // now gates the RAW capture on nextPatch.activePatch +
                // transitionType in {ENCOUNTER,ESCAPE} (see its doc comment),
                // but this mapper applies the SAME transitionType restriction
                // again here so an ALREADY-RECORDED phantom payload (captured
                // before that fix existed - e.g. the 809/816 FINAL-transition
                // orbit samples in the M1 reference recording) still maps to
                // a null encounter on replay, not a fabricated one.
                if (transitionUt.HasValue &&
                    (transitionType == TransitionType.Encounter || transitionType == TransitionType.Escape))
                {
                    int? encounterBodyIndex = null;
                    var encounterBodyName = GetString(rawEncounter, "body");
                    if (encounterBodyName != null)
                    {
                        encounterBodyIndex = ResolveBodyIndex(snapshot, encounterBodyName);
                    }

                    encounter = new OrbitEncounter
                    {
                        TransitionType = transitionType,
                        TransitionUt = transitionUt.Value,
                        BodyIndex = encounterBodyIndex,
                    };
                }
            }

            var patches = MapOrbitPatches(orbit.TryGetValue("patches", out var rawPatches) ? rawPatches : null);
            // Through FromKspDegrees, never the plain constructor: inc/lan/argPe
            // are degrees on this record and radians in the elements, and passing
            // the degree values compiles, runs, and yields a rotated orbit.
            var target = PropagationTarget.Vessel(
                vesselId,
                referenceBodyIndex.Value,
                OrbitElements.FromKspDegrees(
                    sma.Value, ecc.Value, inc.Value, lan ?? 0.0, argPe ?? 0.0,
                    maae.Value, epoch.Value, mu.Value));
            // The target is built before the horizon rather than after, because the
            // horizon is asked ABOUT this craft: a provider that integrates bounds
            // each craft from its own force model, and cannot answer for one it has
            // not been shown.
            var horizon = ElementHorizon(target, snapshot.Ut);
            var (timeToAp, timeToPe) = quality == Quality.Loaded || countdownsOnRails
                ? ApsisCountdowns(orbit, ecc.Value)
                : (null, null);

            return new VesselOrbit
            {
                ReferenceBodyIndex = referenceBodyIndex.Value,
                Sma = sma.Value,
                Ecc = ecc.Value,
                Inc = inc.Value,
                Lan = lan,
                ArgPe = argPe,
                MeanAnomalyAtEpoch = maae.Value,
                Epoch = epoch.Value,
                Mu = mu.Value,
                TimeToAp = timeToAp,
                TimeToPe = timeToPe,
                Encounter = encounter,
                Patches = patches,
                Horizon = horizon,
                Meta = new OrbitPayloadMeta { Source = "vessel:" + vesselId, Quality = quality },
            };
        }

        /// <summary>
        /// KSP's own apsis countdowns off the raw orbit, each null where KSP has no
        /// next apsis to count to: no apoapsis on a hyperbolic orbit (KSP says
        /// +Infinity), and no periapsis once a hyperbolic one has passed (KSP says
        /// a negative number). A missing or non-finite raw value is null too.
        /// </summary>
        internal static (double? TimeToAp, double? TimeToPe) ApsisCountdowns(
            IDictionary<string, object?> orbit, double ecc)
        {
            var hyperbolic = ecc >= 1.0;
            var timeToAp = hyperbolic ? null : GetDouble(orbit, "timeToAp");
            var timeToPe = GetDouble(orbit, "timeToPe");
            return (
                timeToAp is >= 0 ? timeToAp : null,
                timeToPe is >= 0 ? timeToPe : null);
        }

        /// <summary>
        /// The horizon and shape a craft's elements carry, late-bound because the
        /// capability kernel is not resolved when this static class is first touched,
        /// the same reason the actuator's own resolvers are.
        ///
        /// <para>A delegate over a plain contract type rather than the provider
        /// itself, so this class never links the propagation assembly and nothing
        /// here can branch on which provider won. The composition that produces it,
        /// the type check for the shape and the provider's own answer for the reach,
        /// lives at the election site, which is the only place entitled to recognise
        /// its own registrations.</para>
        ///
        /// <para>It takes the target and not just a period, because the reach is a
        /// local property of the craft: the same save at the same instant has
        /// horizons differing by orders of magnitude between craft, so anything
        /// answering from the cycle alone is answering a question it cannot see.</para>
        /// </summary>
        private static Func<PropagationTarget, double, PropagationHorizon>? _horizonSource;

        /// <summary>Installs the horizon resolver, or clears it with null; see <see cref="_horizonSource"/>.</summary>
        public static void SetHorizonSource(
            Func<PropagationTarget, double, PropagationHorizon>? resolver)
        {
            _horizonSource = resolver;
        }

        /// <summary>
        /// The horizon and shape these elements carry, asked of whoever propagates
        /// them.
        ///
        /// <para>With no resolver installed: <c>Analytic</c> and <c>Unbounded</c>,
        /// which is what an install with no n-body backend has anyway. Both stated
        /// rather than defaulted, because <c>Unspecified</c> is what a producer that
        /// forgot would send and that has to stay distinguishable.</para>
        ///
        /// <para><b>A resolver that faults or answers null is a different install and
        /// gets a different answer</b>, and the two used to share the arm above. The
        /// no-resolver case can fairly claim stock physics because nothing was there
        /// to say otherwise. This case has a backend, installed unconditionally at
        /// Register, and it broke: answering <c>Analytic</c> there is a positive claim
        /// that the save runs two-body physics, made on the strength of an exception,
        /// and every consumer deciding whether a conic is the right renderer would
        /// believe it. <c>Unspecified</c> on both halves is the honest answer, because
        /// a fault tells us neither the reach nor the shape, and both enums number it
        /// zero so that the answer nobody stated withholds rather than permits.</para>
        /// </summary>
        private static PropagationHorizon ElementHorizon(PropagationTarget target, double sampleUt)
        {
            var source = _horizonSource;
            if (source == null)
            {
                return AnalyticHorizon();
            }

            try
            {
                return source(target, sampleUt) ?? UnknownHorizon();
            }
            catch (Exception)
            {
                // A resolver fault must not cost the whole orbit payload, and must
                // not be paid for with a claim about the physics either.
                return UnknownHorizon();
            }
        }

        /// <summary>Neither half known: what a faulted or silent resolver leaves us with.</summary>
        private static PropagationHorizon UnknownHorizon() =>
            new PropagationHorizon
            {
                Kind = PropagationHorizonKind.Unspecified,
                TrajectoryKind = TrajectoryKind.Unspecified,
            };

        private static PropagationHorizon AnalyticHorizon() =>
            new PropagationHorizon
            {
                Kind = PropagationHorizonKind.Unbounded,
                // The stock solver is analytic by construction, so a conic
                // renderer is exactly right for what it produces. Stated rather
                // than defaulted: `Unspecified` is what a producer that forgot
                // would send, and that must stay distinguishable.
                TrajectoryKind = TrajectoryKind.Analytic,
            };

        /// <summary>
        /// Maps a raw patch-chain list (<c>Gonogo.KSP.KspHost.
        /// BuildOrbitPatchChain</c>'s doc comment has the raw per-entry
        /// shape) into typed <see cref="OrbitPatch"/> records. A malformed
        /// entry (missing a required field) is skipped rather than aborting
        /// the whole chain -- a later patch's soundness doesn't depend on an
        /// earlier one's, and dropping one bad tail entry beats losing the
        /// whole trajectory preview.
        /// </summary>
        private static List<OrbitPatch> MapOrbitPatches(object? raw)
        {
            var result = new List<OrbitPatch>();
            if (raw is not IEnumerable<object?> list)
            {
                return result;
            }

            foreach (var rawPatch in list)
            {
                if (rawPatch is IDictionary<string, object?> patch && MapOrbitPatch(patch) is { } mapped)
                {
                    result.Add(mapped);
                }
            }

            return result;
        }

        /// <summary>
        /// One raw patch to its contract form, or null when it is missing a
        /// field the shape cannot do without.
        ///
        /// <para>Public because a maneuver-plan provider capturing in
        /// <c>Gonogo.KSP</c> answers in contract types and needs the same
        /// mapping, and a second implementation of it there would be free to
        /// disagree with this one.</para>
        /// </summary>
        public static OrbitPatch? MapOrbitPatch(IDictionary<string, object?> patch)
        {
            var sma = GetDouble(patch, "sma");
            var ecc = GetDouble(patch, "ecc");
            var inc = GetDouble(patch, "inc");
            var lan = GetDouble(patch, "lan");
            var argPe = GetDouble(patch, "argPe");
            var maae = GetDouble(patch, "meanAnomalyAtEpoch");
            var epoch = GetDouble(patch, "epoch");
            var period = GetDouble(patch, "period");
            var startUt = GetDouble(patch, "startUt");
            var endUt = GetDouble(patch, "endUt");
            var peA = GetDouble(patch, "peA");
            var apA = GetDouble(patch, "apA");
            var semiLatusRectum = GetDouble(patch, "semiLatusRectum");
            var semiMinorAxis = GetDouble(patch, "semiMinorAxis");
            var referenceBody = GetString(patch, "referenceBody");

            if (!sma.HasValue || !ecc.HasValue || !inc.HasValue || !epoch.HasValue ||
                !startUt.HasValue || !endUt.HasValue ||
                !peA.HasValue || !semiLatusRectum.HasValue ||
                !semiMinorAxis.HasValue || referenceBody == null)
            {
                return null;
            }

            // An open patch has neither a period nor an apoapsis, and KSP's
            // figures for them there (an infinite period, a negative apoapsis
            // altitude) are not values. A closed patch always has both.
            var open = ecc.Value >= 1.0;
            if (!open && (!period.HasValue || !apA.HasValue))
            {
                return null;
            }

            return new OrbitPatch
            {
                Sma = sma.Value,
                Ecc = ecc.Value,
                Inc = inc.Value,
                Lan = lan,
                ArgPe = argPe,
                MeanAnomalyAtEpoch = maae,
                Epoch = epoch.Value,
                Period = open ? null : period,
                StartUt = startUt.Value,
                EndUt = endUt.Value,
                PatchStartTransition = ParseTransitionType(GetString(patch, "patchStartTransition")),
                PatchEndTransition = ParseTransitionType(GetString(patch, "patchEndTransition")),
                PeA = peA.Value,
                ApA = open ? null : apA,
                SemiLatusRectum = semiLatusRectum.Value,
                SemiMinorAxis = semiMinorAxis.Value,
                ReferenceBody = referenceBody,
                ClosestEncounterBody = GetString(patch, "closestEncounterBody"),
                // Not in the required-field gate above: absent on a
                // recording captured before these existed, and the patch is
                // still fully usable by every consumer that predates them.
                Mu = GetDouble(patch, "mu"),
                ReferenceBodyIndex = GetInt(patch, "referenceBodyIndex"),
                ClosestEncounterBodyIndex = GetInt(patch, "closestEncounterBodyIndex"),
            };
        }

        public static VesselOrbitTruth? BuildOrbitTruth(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "orbit", out var orbit))
            {
                return null;
            }

            var position = GetVec3(orbit, "truthPosition");
            var velocity = GetVec3(orbit, "truthVelocity");
            var frameRotating = GetBool(orbit, "truthFrameRotating");

            if (position == null || velocity == null || !frameRotating.HasValue)
            {
                return null;
            }

            return new VesselOrbitTruth
            {
                Position = position,
                Velocity = velocity,
                FrameRotating = frameRotating.Value,
                Meta = BuildMeta(vesselId),
            };
        }

        public static VesselFlight? BuildFlight(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "flight", out var flight))
            {
                return null;
            }

            var latitude = GetDouble(flight, "latitude");
            var longitude = GetDouble(flight, "longitude");
            var altitudeAsl = GetDouble(flight, "altitudeAsl");
            var altitudeTerrain = GetDouble(flight, "altitudeTerrain");
            var verticalSpeed = GetDouble(flight, "verticalSpeed");
            var surfaceSpeed = GetDouble(flight, "surfaceSpeed");
            var orbitalSpeed = GetDouble(flight, "orbitalSpeed");
            var gForce = GetDouble(flight, "gForce");
            // Raw KspHost key is "dynamicPressure" (already kPa,
            // vessel.dynamicPressurekPa) -- renamed to the explicit,
            // unit-suffixed VesselFlight.DynamicPressureKPa per R4.
            var dynamicPressure = GetDouble(flight, "dynamicPressure");
            var mach = GetDouble(flight, "mach");
            var atmDensity = GetDouble(flight, "atmDensity");
            var externalTemperature = GetDouble(flight, "externalTemperature");
            var atmosphericTemperature = GetDouble(flight, "atmosphericTemperature");

            if (!latitude.HasValue || !longitude.HasValue || !altitudeAsl.HasValue ||
                !altitudeTerrain.HasValue || !verticalSpeed.HasValue || !surfaceSpeed.HasValue ||
                !orbitalSpeed.HasValue || !gForce.HasValue || !dynamicPressure.HasValue ||
                !mach.HasValue || !atmDensity.HasValue || !externalTemperature.HasValue ||
                !atmosphericTemperature.HasValue)
            {
                return null;
            }

            return new VesselFlight
            {
                Latitude = latitude.Value,
                Longitude = longitude.Value,
                AltitudeAsl = altitudeAsl.Value,
                AltitudeAslCentreOfMass = GetDouble(flight, "altitudeAslCentreOfMass"),
                AltitudeTerrain = altitudeTerrain.Value,
                VerticalSpeed = verticalSpeed.Value,
                SurfaceSpeed = surfaceSpeed.Value,
                OrbitalSpeed = orbitalSpeed.Value,
                GForce = gForce.Value,
                DynamicPressureKPa = dynamicPressure.Value,
                Mach = mach.Value,
                AtmDensity = atmDensity.Value,
                ExternalTemperature = externalTemperature.Value,
                AtmosphericTemperature = atmosphericTemperature.Value,
                Meta = BuildMeta(vesselId),
            };
        }

        public static VesselAttitude? BuildAttitude(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "attitude", out var attitude))
            {
                // KspHost.BuildAttitude returns null when there's no
                // reference body / no reference transform yet (e.g. a
                // just-spawned EVA) -- two named frames or nothing, never a
                // partial/undefined-frame record (kills V-9).
                return null;
            }

            var pitch = GetDouble(attitude, "pitch");
            var heading = GetDouble(attitude, "heading");
            var roll = GetDouble(attitude, "roll");
            var pitchRootFrame = GetDouble(attitude, "pitchRootFrame");
            var headingRootFrame = GetDouble(attitude, "headingRootFrame");
            var rollRootFrame = GetDouble(attitude, "rollRootFrame");
            if (!pitch.HasValue || !heading.HasValue || !roll.HasValue
                || !pitchRootFrame.HasValue || !headingRootFrame.HasValue || !rollRootFrame.HasValue)
            {
                return null;
            }

            return new VesselAttitude
            {
                Pitch = pitch.Value,
                Heading = heading.Value,
                Roll = roll.Value,
                PitchRootFrame = pitchRootFrame.Value,
                HeadingRootFrame = headingRootFrame.Value,
                RollRootFrame = rollRootFrame.Value,
                PitchRate = GetDouble(attitude, "pitchRate"),
                YawRate = GetDouble(attitude, "yawRate"),
                RollRate = GetDouble(attitude, "rollRate"),
                SceneTurnsBelow = GetDouble(attitude, "sceneTurnsBelow"),
                AngleOfAttack = GetDouble(attitude, "angleOfAttack"),
                Meta = BuildMeta(vesselId),
            };
        }

        public static VesselResources? BuildResources(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "resources", out var resources))
            {
                // No vessel data at all this tick -- distinct from the
                // (much more common) "vessel present, carries zero tracked
                // resources" case, which is an EMPTY map below, not a null
                // channel (R1/R-1/R-3/R-4 -- see VesselResources' class doc
                // comment for the full three-way absence rule).
                return null;
            }

            var map = new Dictionary<string, ResourceAmount>();
            foreach (var kvp in resources)
            {
                if (kvp.Value is not IDictionary<string, object?> raw)
                {
                    continue;
                }

                var current = GetDouble(raw, "current");
                var max = GetDouble(raw, "max");
                if (!current.HasValue || !max.HasValue)
                {
                    // A malformed per-resource entry is skipped, not
                    // fabricated with a sentinel -- this key is simply
                    // absent from the map this tick (R1(c)).
                    continue;
                }

                // R7 Fix 2: Active = true -- every resource this producer emits
                // is one it actually reported this tick (a present-but-zero
                // resource is a real reading, not an absence).
                map[kvp.Key] = new ResourceAmount
                {
                    Current = current.Value,
                    Max = max.Value,
                    Active = true,
                    DisplayName = raw.TryGetValue("displayName", out var shown) ? shown as string : null,
                };
            }

            return new VesselResources
            {
                Resources = map,
                Meta = BuildMeta(vesselId),
            };
        }

        public static VesselThermal? BuildThermal(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "thermal", out var thermal))
            {
                // KspHost.BuildThermal returns null when the vessel
                // currently has no parts at all -- a coarser absence than
                // an individual null ratio (see VesselThermal's class doc
                // comment for the two-tier distinction).
                return null;
            }

            ThermalHottestPart? hottestPart = null;
            var hottestInternal = GetDouble(thermal, "hottestPartInternalTemp");
            var hottestMax = GetDouble(thermal, "hottestPartMaxTemp");
            var hottestSkin = GetDouble(thermal, "hottestPartSkinTemp");
            var hottestSkinMax = GetDouble(thermal, "hottestPartSkinMaxTemp");
            if (hottestInternal.HasValue && hottestMax.HasValue && hottestSkin.HasValue)
            {
                hottestPart = new ThermalHottestPart
                {
                    InternalTemp = hottestInternal.Value,
                    MaxTemp = hottestMax.Value,
                    SkinTemp = hottestSkin.Value,
                    SkinMaxTemp = hottestSkinMax > 0 ? hottestSkinMax : null,
                    Name = GetString(thermal, "hottestPartName") ?? "",
                    Id = GetString(thermal, "hottestPartId"),
                };
            }

            return new VesselThermal
            {
                // Individually null (never 0.0) whenever no part this tick
                // had a valid maxTemp/skinMaxTemp to ratio against -- kills
                // P-5's int-where-object-expected sentinel and the implied
                // divide-by-zero risk.
                MaxSkinTempRatio = GetDouble(thermal, "maxSkinTempRatio"),
                MaxInternalTempRatio = GetDouble(thermal, "maxInternalTempRatio"),
                HottestPart = hottestPart,
                HeatShieldTemp = GetDouble(thermal, "heatShieldTemp"),
                HeatShieldFlux = GetDouble(thermal, "heatShieldFlux"),
                HottestEngineTemp = GetDouble(thermal, "hottestEngineTemp"),
                HottestEngineMaxTemp = GetDouble(thermal, "hottestEngineMaxTemp"),
                HottestEngineTempRatio = GetDouble(thermal, "hottestEngineTempRatio"),
                AnyEnginesOverheating = GetBool(thermal, "anyEnginesOverheating"),
                Meta = BuildMeta(vesselId),
            };
        }

        public static VesselControl? BuildControl(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "control", out var control))
            {
                return null;
            }

            // The NAMED action-group list, as captured by whichever backend the
            // "actionGroups" capability elected (KspHost.BuildControl resolves
            // it on the main thread -- see IActionGroupsBackend's threading
            // note). This provider stays backend-agnostic: it maps whatever
            // entries arrived, however many, whatever they're called. That is
            // what lets an AGX backend (up to 250 player-named groups) ride
            // this same path with no change here.
            //
            // Absent key => null (the contract's "no action-group data this
            // tick"), never an empty list -- an empty list would wrongly assert
            // "this vessel has zero groups" and blank the client. A recording
            // predating the named list simply has no "actionGroups" key and so
            // reads null, which is the honest answer for it.
            ActionGroupState[]? actionGroups = null;
            if (control.TryGetValue("actionGroups", out var rawGroups) && rawGroups is IEnumerable<object?> groupList)
            {
                var groups = new List<ActionGroupState>();
                foreach (var rawGroup in groupList)
                {
                    if (rawGroup is not IDictionary<string, object?> group)
                    {
                        continue;
                    }

                    var index = GetInt(group, "index");
                    var state = GetBool(group, "state");
                    if (!index.HasValue)
                    {
                        // Index is the identity (it's what a setActionGroup
                        // command names), so an entry without one is not a
                        // group. Skip it rather than inventing a default, same
                        // discipline as BuildManeuver's missing-Ut rule.
                        //
                        // A missing STATE is not the same case and is no longer
                        // skipped: State is nullable precisely so a backend that
                        // enumerated a group but could not read it can say so,
                        // and dropping the entry here would swallow that back
                        // into the whole-tick null the client cannot tell from
                        // "this vessel has no such group".
                        continue;
                    }

                    groups.Add(new ActionGroupState
                    {
                        Index = index.Value,
                        // Fall back to the stock-style label rather than "" so a
                        // backend that reported an index but no name still
                        // renders as something a human can read.
                        Name = GetString(group, "name") ?? ("AG" + index.Value),
                        State = state,
                    });
                }
                actionGroups = groups.ToArray();
            }

            return new VesselControl
            {
                // Every field here is individually nullable (R1(a)) -- the
                // record itself is present whenever a vessel is, per
                // VesselControl's class doc comment.
                Sas = GetBool(control, "sas"),
                SasAvailable = GetBool(control, "sasAvailable"),
                SasUnavailableReason = GetString(control, "sasUnavailableReason"),
                SasMode = ParseSasMode(GetString(control, "sasMode")),
                SasModesAvailable = ParseSasModes(control, "sasModesAvailable"),
                SpeedMode = ParseSpeedMode(GetString(control, "speedMode")),
                Rcs = GetBool(control, "rcs"),
                Gear = GetBool(control, "gear"),
                Brakes = GetBool(control, "brakes"),
                Lights = GetBool(control, "lights"),
                Abort = GetBool(control, "abort"),
                PrecisionControl = GetBool(control, "precisionControl"),
                FlyByWire = GetBool(control, "flyByWire"),
                // V-3: deliberately NOT clamped to [0,1] -- see VesselControl.Throttle's doc comment.
                Throttle = GetDouble(control, "throttle"),
                // Commanded fly-by-wire axis echoes (the read-anchors for the
                // vessel.control.{pitch,yaw,roll,translationX/Y/Z} setAxes stream
                // channels): KspHost.BuildControl reads FlightCtrlState. -1..1,
                // null when no ctrlState.
                Pitch = GetDouble(control, "pitch"),
                Yaw = GetDouble(control, "yaw"),
                Roll = GetDouble(control, "roll"),
                TranslationX = GetDouble(control, "translationX"),
                TranslationY = GetDouble(control, "translationY"),
                TranslationZ = GetDouble(control, "translationZ"),
                ActionGroups = actionGroups,
                Meta = BuildMeta(vesselId),
            };
        }

        /// <summary>
        /// The <c>vessel.physics.mode</c> channel: the active vessel's
        /// physics-simulation regime (<see cref="PhysicsMode"/>), mapped from
        /// the raw <c>vessel.physics.mode</c> string
        /// <c>Gonogo.KSP.KspHost.BuildPhysics</c> derives from
        /// <c>Vessel.loaded</c>/<c>Vessel.packed</c>. Null only when there's no
        /// vessel to attribute the sample to (or the raw group is absent);
        /// otherwise a present-but-unrecognized string maps to
        /// <see cref="PhysicsMode.Unknown"/> (same convention as
        /// <see cref="ParseSasMode"/>), never a dropped record.
        /// </summary>
        public static VesselPhysicsMode? BuildPhysicsMode(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "physics", out var physics))
            {
                return null;
            }

            return new VesselPhysicsMode
            {
                Mode = ParsePhysicsMode(GetString(physics, "mode")),
                Meta = BuildMeta(vesselId),
            };
        }

        public static VesselComms? BuildComms(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "comms", out var comms))
            {
                // KspHost.BuildComms returns null when vessel.connection is
                // null -- the whole channel is absent (M-4: never a fake
                // 0/0d/disconnected-looking reading).
                return null;
            }

            var connected = GetBool(comms, "connected");
            var signalStrength = GetDouble(comms, "signalStrength");
            if (!connected.HasValue || !signalStrength.HasValue)
            {
                return null;
            }

            return new VesselComms
            {
                Connected = connected.Value,
                SignalStrength = signalStrength.Value,
                SignalQuantity = ParseSignalQuantity(GetString(comms, "signalQuantity")),
                ControlState = ParseControlState(GetString(comms, "controlState")),
                Meta = BuildMeta(vesselId),
            };
        }

        public static VesselPropulsion? BuildPropulsion(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "propulsion", out var propulsion))
            {
                return null;
            }

            var totalMass = GetDouble(propulsion, "totalMass");
            var dryMass = GetDouble(propulsion, "dryMass");
            var currentThrust = GetDouble(propulsion, "currentThrust");
            var availableThrust = GetDouble(propulsion, "availableThrust");
            if (!totalMass.HasValue || !dryMass.HasValue || !currentThrust.HasValue || !availableThrust.HasValue)
            {
                return null;
            }

            // The two thrust latches and the mass flow are individually nullable
            // and legitimately absent (a craft that has never lit an engine has no
            // latches, an unloaded one has no readable mass flow), so unlike the
            // four figures above they never gate the record.

            return new VesselPropulsion
            {
                TotalMass = totalMass.Value,
                DryMass = dryMass.Value,
                CurrentThrust = currentThrust.Value,
                AvailableThrust = availableThrust.Value,
                AvailableThrustKnown = GetBool(propulsion, "availableThrustKnown") ?? true,
                ThrustStartedUt = GetDouble(propulsion, "thrustStartedUt"),
                LastThrustEndUt = GetDouble(propulsion, "lastThrustEndUt"),
                MassFlow = GetDouble(propulsion, "massFlow"),
                ThrustBuildUp = EngineThrustBuildUpWire.Read(propulsion),
                Meta = BuildMeta(vesselId),
            };
        }

        /// <summary>
        /// Set on a craft whose plan could not be read because the elected planner
        /// answers for the flown craft alone. Without it the missing plan would read
        /// as a craft that has no planner.
        /// </summary>
        public const string ManeuverPlanUnreadKey = "maneuverPlanUnread";

        public static VesselManeuver? BuildManeuver(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (GetBool(vessel, ManeuverPlanUnreadKey) == true)
            {
                return null;
            }

            var nodes = new List<ManeuverNode>();
            if (vessel.TryGetValue("maneuverNodes", out var rawNodes) && rawNodes is IEnumerable<object?> list)
            {
                foreach (var rawNode in list)
                {
                    if (rawNode is not IDictionary<string, object?> node)
                    {
                        continue;
                    }

                    var ut = GetDouble(node, "ut");
                    if (!ut.HasValue)
                    {
                        // Ut is the one field a node can't do without -- it's
                        // the whole reason the node exists (when to burn).
                        // Fix F: every dv component below is now individually
                        // optional (a non-finite one maps to null via
                        // GetDouble's R1/F-1 rule) -- ONLY a missing/non-finite
                        // Ut is still fatal to the whole node, never a dv
                        // component alone (a non-finite dv used to silently
                        // drop the entire node, understating how many burns
                        // were actually queued).
                        continue;
                    }

                    nodes.Add(new ManeuverNode
                    {
                        // Empty string only for a pre-M3-R3 recording that
                        // never captured an id -- see ManeuverNode.Id's doc
                        // comment. A live capture always has one (KspHost
                        // assigns it via the shared ReferenceIdRegistry
                        // before this raw dict is ever built).
                        Id = GetString(node, "id") ?? "",
                        Ut = ut.Value,
                        DvRadial = GetDouble(node, "dvRadial"),
                        DvNormal = GetDouble(node, "dvNormal"),
                        DvPrograde = GetDouble(node, "dvPrograde"),
                        DvTotal = GetDouble(node, "dvTotal"),
                        DvRemaining = GetDouble(node, "dvRemaining"),
                        // Absent whenever nothing supplies a burn-duration
                        // model, which is the common case and an honest one:
                        // never substituted from Ut. See IgnitionUt's doc.
                        IgnitionUt = GetDouble(node, "ignitionUt"),
                        CutoffUt = GetDouble(node, "cutoffUt"),
                        Frame = ParseManeuverFrame(GetString(node, "frame")),
                        Patches = MapOrbitPatches(node.TryGetValue("patches", out var rawNodePatches) ? rawNodePatches : null),
                    });
                }
            }

            // ALWAYS an array (R2) -- absent/null "maneuverNodes" (the
            // common no-nodes-queued case) normalizes to [], never a null
            // collection. The record itself only goes null when there's no
            // vessel to attribute it to.
            return new VesselManeuver
            {
                Nodes = nodes,
                // Absent means no planner exists for this craft, which the
                // empty Nodes list above cannot say on its own.
                Planner = GetString(vessel, "maneuverPlanner"),
                Meta = BuildMeta(vesselId),
            };
        }

        public static VesselTarget? BuildTarget(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "target", out var target))
            {
                // The common case -- nothing targeted. Never a sentinel
                // zero-distance/zero-vector record (V-8/O-9).
                return null;
            }

            // R7 Fix 3: relativeVelocity is now Vec3? (matching relativePosition)
            // -- a missing value is carried as null rather than collapsing the
            // whole record or fabricating a sentinel (0,0,0). The channel is
            // still absent entirely when there is no target at all (above).
            var relativeVelocity = GetVec3(target, "relativeVelocity");

            VesselOrbit? orbit = null;
            if (TryGetGroup(target, "orbit", out var rawOrbit))
            {
                orbit = MapOrbit(rawOrbit, vesselId, snapshot!, Quality.OnRails);
            }

            // Mod-side closest approach (the elected IPropagationProvider's
            // result, stamped by KspHost.BuildTarget). Absent group -> null,
            // never a sentinel zero record.
            ClosestApproach? closestApproach = null;
            if (TryGetGroup(target, "closestApproach", out var rawCa))
            {
                closestApproach = new ClosestApproach
                {
                    Time = GetDouble(rawCa, "time") ?? 0.0,
                    Distance = GetDouble(rawCa, "distance") ?? 0.0,
                    TrajectoryKind = (TrajectoryKind)(GetInt(rawCa, "trajectoryKind") ?? 0),
                };
            }

            var kind = ClassifyTargetKind(GetString(target, "type"));

            // M3 R3: the target's OWN stable id, closing the §6.4 round-trip
            // gap -- see VesselTarget.VesselId/BodyIndex's doc comments.
            // Only ever one of the two is populated, mirroring SetTargetArgs'
            // own Kind-discriminated shape.
            string? targetVesselId = null;
            int? targetBodyIndex = null;
            uint? targetPartId = null;
            switch (kind)
            {
                case TargetKind.Vessel:
                    targetVesselId = GetString(target, "targetVesselId");
                    break;
                case TargetKind.Part:
                    // A docking port: the OWNING vessel's guid plus the port's own
                    // Part.flightID (a part id is unique only within its vessel).
                    targetVesselId = GetString(target, "targetVesselId");
                    targetPartId = (uint?)GetDouble(target, "partId");
                    break;
                case TargetKind.Body:
                    var bodyName = GetString(target, "name");
                    if (bodyName != null)
                    {
                        targetBodyIndex = ResolveBodyIndex(snapshot!, bodyName);
                    }
                    break;
            }

            return new VesselTarget
            {
                Name = GetString(target, "name") ?? "",
                Kind = kind,
                VesselId = targetVesselId,
                BodyIndex = targetBodyIndex,
                PartId = targetPartId,
                // Null only when the transform data needed to compute it
                // wasn't available this tick -- see Vec3 in the class doc
                // comment (one canonical shape everywhere -- kills V-8).
                RelativePosition = GetVec3(target, "relativePosition"),
                RelativeVelocity = relativeVelocity,
                OrbitRelativePosition = GetVec3(target, "orbitRelativePosition"),
                OrbitRelativeVelocity = GetVec3(target, "orbitRelativeVelocity"),
                SceneTurn = GetDouble(target, "sceneTurn"),
                SceneTurnsBelow = GetDouble(target, "sceneTurnsBelow"),
                Orbit = orbit,
                ClosestApproach = closestApproach,
                Meta = BuildMeta(vesselId),
            };
        }

        /// <summary>The <c>vessel.dock</c> channel: see <see cref="DockAlignment"/>'s class doc comment. Null whenever <c>Gonogo.KSP.KspHost.BuildDock</c> omitted the raw group (no target, target isn't a docking port, or the active vessel has no free port).</summary>
        public static DockAlignment? BuildDock(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "dock", out var dock))
            {
                return null;
            }

            var relativePosition = GetVec3(dock, "relativePosition");
            var relativeVelocity = GetVec3(dock, "relativeVelocity");
            var distance = GetDouble(dock, "distance");
            if (relativePosition == null || relativeVelocity == null || !distance.HasValue)
            {
                // A partial dock record is worse than none -- same "all
                // required fields or the whole record is absent" rule as
                // vessel.orbit/flight.
                return null;
            }

            return new DockAlignment
            {
                RelativePosition = relativePosition,
                RelativeVelocity = relativeVelocity,
                Distance = distance.Value,
                ForwardDot = GetDouble(dock, "forwardDot"),
                OwnPortState = DockingModel.ParsePortState(GetString(dock, "ownPortState")),
                TargetPortState = DockingModel.ParsePortState(GetString(dock, "targetPortState")),
                TargetVesselPersistentId = (uint?)GetDouble(dock, "targetVesselPersistentId"),
                TargetPortPersistentId = (uint?)GetDouble(dock, "targetPortPersistentId"),
                OwnPortRight = GetVec3(dock, "ownPortRight"),
                OwnPortUp = GetVec3(dock, "ownPortUp"),
                OwnPortForward = GetVec3(dock, "ownPortForward"),
                TargetLoaded = GetBool(dock, "targetLoaded"),
                TargetSasOn = GetBool(dock, "targetSasOn"),
                TargetSasMode = ParseSasMode(GetString(dock, "targetSasMode")),
                TargetTranslating = GetBool(dock, "targetTranslating"),
                TargetPortForward = GetVec3(dock, "targetPortForward"),
                OwnAngularVelocity = GetVec3(dock, "ownAngularVelocity"),
                TargetAngularVelocity = GetVec3(dock, "targetAngularVelocity"),
                Meta = BuildMeta(vesselId),
            };
        }

        /// <summary>The <c>vessel.light</c> channel: see <see cref="VesselLight"/>'s class doc comment. Null whenever <c>Gonogo.KSP.KspHost.SolveLight</c> omitted the raw group (no provider, no orbit, or a craft orbiting the star).</summary>
        public static VesselLight? BuildLight(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null)
            {
                return null;
            }

            if (!TryGetGroup(vessel, "light", out var light))
            {
                return null;
            }

            var horizon = GetDouble(light, "sweptToUt");
            if (!horizon.HasValue)
            {
                return null;
            }

            return new VesselLight
            {
                Sunlit = GetBool(light, "sunlit"),
                NextSunriseUt = GetDouble(light, "nextSunriseUt"),
                NextSunsetUt = GetDouble(light, "nextSunsetUt"),
                SweptToUt = horizon.Value,
                Basis = GetString(light, "basis") ?? "withheld",
            };
        }

        /// <summary>The <c>vessel.surface</c> channel: see <see cref="VesselSurface"/>'s class doc comment. Null whenever <c>Gonogo.KSP.KspHost.BuildSurface</c> omitted the raw group (no reference body yet).</summary>
        public static VesselSurface? BuildSurface(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "surface", out var surface))
            {
                return null;
            }

            return new VesselSurface
            {
                Biome = GetString(surface, "biome"),
                LandedAt = GetString(surface, "landedAt"),
                HeightFromTerrain = GetDouble(surface, "heightFromTerrain"),
                Meta = BuildMeta(vesselId),
            };
        }

        /// <summary>The <c>vessel.landing</c> channel: see <see cref="VesselLanding"/>'s class doc comment. Null whenever <c>Gonogo.KSP.KspHost.BuildLanding</c> omitted the raw group (the relevance gate is closed: not descending toward a solid, PQS-backed surface). A trivial copy: the atmosphere maths already ran source-side (<see cref="LandingModel"/>) and its scalar results and the sampled terrain are on the raw group.</summary>
        public static VesselLanding? BuildLanding(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "landing", out var landing))
            {
                return null;
            }

            return new VesselLanding
            {
                Outcome = GetString(landing, "outcome"),
                SampleSource = GetString(landing, "sampleSource"),
                PredictedLatitude = GetDouble(landing, "predictedLatitude"),
                PredictedLongitude = GetDouble(landing, "predictedLongitude"),
                PredictedTerrainElevation = GetDouble(landing, "predictedTerrainElevation"),
                PredictedSlopeAngle = GetDouble(landing, "predictedSlopeAngle"),
                PredictedSlopeHeading = GetDouble(landing, "predictedSlopeHeading"),
                PredictedRoughness = GetDouble(landing, "predictedRoughness"),
                RoughnessFootprintMeters = GetDouble(landing, "roughnessFootprintMeters"),
                SlopeSampleRadiusMeters = GetDouble(landing, "slopeSampleRadiusMeters"),
                PredictedBiome = GetString(landing, "predictedBiome"),
                GroundTrackDistances = GetDoubleArray(landing, "groundTrackDistances"),
                GroundTrackElevations = GetDoubleArray(landing, "groundTrackElevations"),
                SiteHeights = GetDoubleArray(landing, "siteHeights"),
                SiteHeightsSize = GetInt(landing, "siteHeightsSize"),
                SiteHeightsExtentMeters = GetDouble(landing, "siteHeightsExtentMeters"),
                SiteHeightsLatitude = GetDouble(landing, "siteHeightsLatitude"),
                SiteHeightsLongitude = GetDouble(landing, "siteHeightsLongitude"),
                ViewHeights = GetDoubleArray(landing, "viewHeights"),
                ViewHeightsSize = GetInt(landing, "viewHeightsSize"),
                ViewHeightsExtentMeters = GetDouble(landing, "viewHeightsExtentMeters"),
                ViewHeightsLatitude = GetDouble(landing, "viewHeightsLatitude"),
                ViewHeightsLongitude = GetDouble(landing, "viewHeightsLongitude"),
                HorizonAngles = GetDoubleArray(landing, "horizonAngles"),
                TerminalVelocity = GetDouble(landing, "terminalVelocity"),
                ProjectedTouchdownSpeed = GetDouble(landing, "projectedTouchdownSpeed"),
                AtmosphericTimeToImpact = GetDouble(landing, "atmosphericTimeToImpact"),
                DescentRegime = GetString(landing, "descentRegime"),
                DragToWeightRatio = GetDouble(landing, "dragToWeightRatio"),
                ParachuteState = GetString(landing, "parachuteState"),
                ParachuteDeployment = GetString(landing, "parachuteDeployment"),
                ParachuteDeploySafety = GetString(landing, "parachuteDeploySafety"),
                ParachuteFullDeployAltitude = GetDouble(landing, "parachuteFullDeployAltitude"),
                FullDeployTouchdownSpeed = GetDouble(landing, "fullDeployTouchdownSpeed"),
                FullDeployTimeToImpact = GetDouble(landing, "fullDeployTimeToImpact"),
                TouchdownLimit = GetDouble(landing, "touchdownLimit"),
                TouchdownLimitUnderParachutes = GetDouble(landing, "touchdownLimitUnderParachutes"),
                TouchdownSinkSpeed = GetDouble(landing, "touchdownSinkSpeed"),
                TouchdownSinkLimit = GetDouble(landing, "touchdownSinkLimit"),
                UpwardThrustToWeight = GetDouble(landing, "upwardThrustToWeight"),
                PoweredTouchdownSpeed = GetDouble(landing, "poweredTouchdownSpeed"),
                PoweredTimeToImpact = GetDouble(landing, "poweredTimeToImpact"),
                Meta = BuildMeta(vesselId),
            };
        }

        public static VesselCrew? BuildCrew(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "misc", out var misc))
            {
                return null;
            }

            var count = GetInt(misc, "crewCount");
            if (!count.HasValue)
            {
                return null;
            }

            var result = new VesselCrew
            {
                Count = count.Value,
                Meta = BuildMeta(vesselId),
            };

            // Roster + capacity (G-13 additive growth). Optional group: absent
            // on older recorded sessions, so read defensively and leave the
            // count-only shape intact when it isn't present.
            if (TryGetGroup(vessel, "crew", out var crew))
            {
                result.Capacity = GetInt(crew, "capacity");
                if (crew.TryGetValue("members", out var rawMembers)
                    && rawMembers is IEnumerable<object?> members)
                {
                    foreach (var rawMember in members)
                    {
                        if (rawMember is IDictionary<string, object?> member)
                        {
                            result.Crew.Add(BuildCrewMember(member));
                        }
                    }
                }
            }

            return result;
        }

        /// <summary>
        /// Every kerbal currently outside a craft as the game has it now, from the
        /// snapshot's root <c>evaCrew</c> list, which no command centre is sent as it is.
        ///
        /// <para>An empty list is a real answer and is published as one: nobody
        /// is outside. Null is returned only when the capture produced no list
        /// at all, which is a recording made before this channel existed rather
        /// than a crew that went missing.</para>
        /// </summary>
        public static EvaCrew? BuildEvaCrew(KspSnapshot? snapshot)
        {
            var kerbals = BuildEvaKerbals(snapshot);
            if (kerbals == null)
            {
                return null;
            }

            var result = new EvaCrew();
            foreach (var kerbal in kerbals)
            {
                result.Kerbals.Add(new EvaCrewMember
                {
                    KerbalVesselId = kerbal.KerbalVesselId,
                    ParentVesselId = kerbal.ParentVesselId,
                    Name = kerbal.Name,
                    Loaded = true,
                });
            }

            foreach (var member in BuildEvaUnloaded(snapshot))
            {
                if (!result.Kerbals.Exists(k => k.KerbalVesselId == member.KerbalVesselId))
                {
                    result.Kerbals.Add(member);
                }
            }

            result.Count = result.Kerbals.Count;
            return result;
        }

        /// <summary>
        /// The kerbals outside a craft that are not loaded, from the snapshot's
        /// <see cref="EvaUnloadedKey"/> list. Empty when the capture carries none.
        /// </summary>
        public static List<EvaCrewMember> BuildEvaUnloaded(KspSnapshot? snapshot)
        {
            var result = new List<EvaCrewMember>();
            if (snapshot?.Values == null
                || !snapshot.Values.TryGetValue(EvaUnloadedKey, out var rawList)
                || rawList is not IEnumerable<object?> entries)
            {
                return result;
            }

            foreach (var rawEntry in entries)
            {
                if (rawEntry is not IDictionary<string, object?> raw)
                {
                    continue;
                }
                var id = GetString(raw, "kerbalVesselId");
                if (string.IsNullOrEmpty(id))
                {
                    continue;
                }
                result.Add(new EvaCrewMember
                {
                    KerbalVesselId = id,
                    ParentVesselId = GetString(raw, "parentVesselId"),
                    Name = GetString(raw, "name"),
                    Loaded = false,
                });
            }

            return result;
        }

        /// <summary>
        /// What the capture says of whether each kerbal outside is within physics range of the
        /// craft it left, by the kerbal's vessel id: see <see cref="EvaNearParentKey"/>. A kerbal
        /// the capture does not say it of has no entry.
        /// </summary>
        public static Dictionary<string, bool> EvaNearParent(KspSnapshot? snapshot)
        {
            var near = new Dictionary<string, bool>(StringComparer.Ordinal);
            foreach (var key in new[] { "evaCrew", EvaUnloadedKey })
            {
                if (snapshot?.Values == null
                    || !snapshot.Values.TryGetValue(key, out var rawList)
                    || rawList is not IEnumerable<object?> entries)
                {
                    continue;
                }
                foreach (var rawEntry in entries)
                {
                    if (rawEntry is IDictionary<string, object?> raw
                        && GetString(raw, "kerbalVesselId") is { Length: > 0 } id
                        && GetBool(raw, EvaNearParentKey) is { } said)
                    {
                        near[id] = said;
                    }
                }
            }
            return near;
        }

        /// <summary>
        /// Each kerbal currently outside a craft with their suit state, from the
        /// snapshot's root <c>evaCrew</c> list: what each kerbal's own
        /// <see cref="EvaKerbalPrefix"/> Topic carries. Empty when nobody is outside,
        /// and null only when the capture produced no list at all.
        /// </summary>
        public static List<EvaKerbal>? BuildEvaKerbals(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null
                || !snapshot.Values.TryGetValue("evaCrew", out var rawList)
                || rawList is not IEnumerable<object?> entries)
            {
                return null;
            }

            var result = new List<EvaKerbal>();
            foreach (var rawEntry in entries)
            {
                if (rawEntry is not IDictionary<string, object?> raw)
                {
                    continue;
                }
                var id = GetString(raw, "kerbalVesselId");
                if (string.IsNullOrEmpty(id))
                {
                    // No stable subject id, so nothing could attribute this
                    // entry to a kerbal: the same rule BuildTrackingStationCatalog
                    // applies to a roster entry.
                    continue;
                }
                result.Add(BuildEvaKerbal(raw, id));
            }

            return result;
        }

        /// <summary>One kerbal's suit state as the wire carries it on its own Topic.</summary>
        public static Dictionary<string, object?> BuildEvaKerbalWire(EvaKerbal kerbal) => ToWire(kerbal);

        private static EvaKerbal BuildEvaKerbal(
            IDictionary<string, object?> raw,
            string kerbalVesselId
        ) => new EvaKerbal
        {
            KerbalVesselId = kerbalVesselId,
            ParentVesselId = GetString(raw, "parentVesselId"),
            Name = GetString(raw, "name"),
            Situation = GetString(raw, "situation"),
            PropellantAmount = GetDouble(raw, "propellantAmount"),
            PropellantCapacity = GetDouble(raw, "propellantCapacity"),
            HasJetpack = GetBool(raw, "hasJetpack"),
            JetpackDeployed = GetBool(raw, "jetpackDeployed"),
            JetpackIsThrusting = GetBool(raw, "jetpackIsThrusting"),
            OnALadder = GetBool(raw, "onALadder"),
            LampOn = GetBool(raw, "lampOn"),
            VisorState = GetString(raw, "visorState"),
            WillDieWithoutHelmet = GetBool(raw, "willDieWithoutHelmet"),
            CanSafelyRemoveHelmet = GetBool(raw, "canSafelyRemoveHelmet"),
            HelmetUnsafeReason = GetString(raw, "helmetUnsafeReason"),
            HeldData = BuildHeldData(raw),
            HelmetOn = GetBool(raw, "helmetOn"),
            Carrying = BuildInventoryItems(raw),
            Slots = GetInt(raw, "slots"),
            SlotsUsed = GetInt(raw, "slotsUsed"),
            Focused = GetBool(raw, "focused"),
        };

        /// <summary>The results a kerbal holds, or null when the capture did not read them, which is not the same as holding none.</summary>
        private static List<EvaHeldData>? BuildHeldData(IDictionary<string, object?> raw)
        {
            if (!raw.TryGetValue("heldData", out var rawItems) || rawItems is not IEnumerable<object?> entries)
            {
                return null;
            }

            var items = new List<EvaHeldData>();
            foreach (var entry in entries)
            {
                if (entry is IDictionary<string, object?> item)
                {
                    items.Add(new EvaHeldData
                    {
                        SubjectId = GetString(item, "subjectId"),
                        Title = GetString(item, "title"),
                        DataAmount = GetDouble(item, "dataAmount"),
                    });
                }
            }

            return items;
        }

        private static CrewMember BuildCrewMember(IDictionary<string, object?> raw) => new CrewMember
        {
            Name = GetString(raw, "name"),
            Trait = GetString(raw, "trait"),
            ExperienceLevel = GetInt(raw, "experienceLevel"),
            Type = GetString(raw, "type"),
            RosterStatus = GetString(raw, "rosterStatus"),
            PartId = GetString(raw, "partId"),
            PartTitle = GetString(raw, "partTitle"),
            MovesLeavingNoControl = raw.TryGetValue("movesLeavingNoControl", out var moves) && moves is IEnumerable<string> ids ? ids.ToList() : null,
            Carrying = BuildInventoryItems(raw),
            Slots = GetInt(raw, "slots"),
            PackedVolumeLimit = GetDouble(raw, "packedVolumeLimit"),
            PackedVolumeUsed = GetDouble(raw, "packedVolumeUsed"),
        };

        /// <summary>
        /// What a kerbal is carrying, or null when the capture reported no
        /// inventory module at all.
        ///
        /// <para>Null and empty stay distinct all the way to the wire: an
        /// operator choosing who performs a job needs "holding none" to read
        /// differently from "could not tell", and collapsing them would make
        /// the reassuring one the default.</para>
        /// </summary>
        private static List<InventoryItem>? BuildInventoryItems(IDictionary<string, object?> raw)
        {
            if (!raw.TryGetValue("carrying", out var rawItems)
                || rawItems is not IEnumerable<object?> entries)
            {
                return null;
            }

            var items = new List<InventoryItem>();
            foreach (var entry in entries)
            {
                if (entry is not IDictionary<string, object?> item)
                {
                    continue;
                }

                items.Add(new InventoryItem
                {
                    Name = GetString(item, "name") ?? "",
                    Title = GetString(item, "title"),
                    Quantity = GetInt(item, "quantity") ?? 0,
                    PackedVolume = GetDouble(item, "packedVolume"),
                });
            }

            return items;
        }

        public static VesselStructure? BuildStructure(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "misc", out var misc))
            {
                return null;
            }

            var currentStage = GetInt(misc, "currentStage");
            if (!currentStage.HasValue)
            {
                return null;
            }

            return new VesselStructure
            {
                CurrentStage = currentStage.Value,
                // Null when the vessel has no parts this tick (R1(a)) --
                // never -1 or 0 masquerading as a real part count.
                PartCount = GetInt(misc, "partCount"),
                Meta = BuildMeta(vesselId),
            };
        }

        /// <summary>
        /// The <c>time.warp</c> channel -- global game state, decoupled from
        /// active-vessel presence (fold-in fix, M1 Task 3 review): the only
        /// gate is whether <c>snapshot.Values["time"]</c> itself is present,
        /// so this emits at the Space Center / tracking station / any scene
        /// with no active vessel, not just in flight. See
        /// <see cref="WarpState"/>'s class doc comment for why its
        /// <see cref="Meta"/> is stamped with the non-vessel <c>"game"</c>
        /// source rather than <c>"vessel:&lt;guid&gt;"</c>.
        /// </summary>
        public static WarpState? BuildWarp(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null || !TryGetGroup(snapshot.Values, "time", out var time))
            {
                return null;
            }

            var warpRate = GetDouble(time, "warpRate");
            var warpRateIndex = GetInt(time, "warpRateIndex");
            var paused = GetBool(time, "paused");
            if (!warpRate.HasValue || !warpRateIndex.HasValue || !paused.HasValue)
            {
                return null;
            }

            return new WarpState
            {
                WarpRate = warpRate.Value,
                WarpRateIndex = warpRateIndex.Value,
                WarpRates = GetDoubleArray(time, "warpRates"),
                MaxWarpRateIndex = GetInt(time, "maxWarpRateIndex"),
                KeyframeFloorSec = Sitrep.Core.ChannelEmitter.KeyframeFloorRealSec,
                SampleIntervalUt = SampleCadence.IntervalUt,
                ObservationQuantumUt = GetDouble(time, "tickUt") is { } tickUt
                    ? SampleCadence.ObservationQuantumUt(SampleCadence.IntervalUtAt(warpRate.Value), tickUt)
                    : null,
                WarpMode = ParseWarpMode(GetString(time, "warpMode")),
                Paused = paused.Value,
                Meta = BuildGameMeta(),
            };
        }

        /// <summary>
        /// The <c>time.calendar</c> channel: how long a day and a year are in
        /// the running game.
        ///
        /// <para>Global game state, same as <see cref="BuildWarp"/> and for
        /// the same reason: it has no vessel, and a consumer needs it in every
        /// scene. It reads from the same <c>time</c> group, so it is present
        /// exactly when warp is.</para>
        ///
        /// <para>A missing or non-positive day or year is treated as no
        /// payload rather than published: a consumer dividing by a zero
        /// day-length would render every duration as infinity, which is worse
        /// than falling back to the stock calendar it already assumes. See
        /// <see cref="TimeCalendar"/> for why the channel exists at
        /// all.</para>
        ///
        /// <para>The epoch is the opposite case: absent is the normal answer,
        /// it never withholds the payload, and an empty string is folded to
        /// null so "the formatter has no epoch" reaches a consumer as one
        /// value rather than two.</para>
        /// </summary>
        public static TimeCalendar? BuildCalendar(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null || !TryGetGroup(snapshot.Values, "time", out var time))
            {
                return null;
            }

            var minute = GetDouble(time, "minuteSeconds");
            var hour = GetDouble(time, "hourSeconds");
            var day = GetDouble(time, "daySeconds");
            var year = GetDouble(time, "yearSeconds");
            var kerbinTime = GetBool(time, "kerbinTime");
            var epoch = GetString(time, "epoch");

            if (!minute.HasValue || !hour.HasValue || !day.HasValue || !year.HasValue)
            {
                return null;
            }

            if (minute.Value <= 0 || hour.Value <= 0 || day.Value <= 0 || year.Value <= 0)
            {
                return null;
            }

            return new TimeCalendar
            {
                MinuteSeconds = minute.Value,
                HourSeconds = hour.Value,
                DaySeconds = day.Value,
                YearSeconds = year.Value,
                Epoch = string.IsNullOrEmpty(epoch) ? null : epoch,
                KerbinTime = kerbinTime ?? true,
                Meta = BuildGameMeta(),
            };
        }

        public static object? BuildCalendarWire(KspSnapshot? snapshot) =>
            BuildCalendar(snapshot) is { } calendar ? ToWire(calendar) : null;

        /// <summary>
        /// The active vessel's subject id (KSP's <c>Vessel.id</c> GUID, as a
        /// string) if a vessel + its identity group are both present this
        /// tick -- shared by every <c>Build*</c> guard above and
        /// <see cref="VesselEpochSampler"/> (so "what counts as the current
        /// subject" lives in exactly one place).
        /// </summary>
        public static string? TryGetActiveVesselId(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            return vessel != null && TryGetSubjectId(vessel, out var vesselId) ? vesselId : null;
        }

        /// <summary>The snapshot key naming the active craft the game has destroyed, which is not read as a vessel.</summary>
        public const string DestroyedActiveVesselKey = "destroyedActiveVessel";

        /// <summary>
        /// The active craft's id for what the command centre knows of its link:
        /// the live active vessel, or the craft the game has just destroyed.
        /// Whether a destroyed craft is gone is news that travels at the speed
        /// of light, so a comms reader keeps the craft it was reporting rather
        /// than reading the destruction as there being no craft.
        /// </summary>
        public static string? TryGetLinkedVesselId(KspSnapshot? snapshot) =>
            TryGetActiveVesselId(snapshot)
                ?? TryGetDestroyedActiveVesselId(snapshot);

        /// <summary>The id of the active craft the game has just destroyed, or null when the snapshot names none.</summary>
        public static string? TryGetDestroyedActiveVesselId(KspSnapshot? snapshot) =>
            snapshot?.Values != null
                && snapshot.Values.TryGetValue(DestroyedActiveVesselKey, out var raw)
                && raw is string destroyed
                && destroyed.Length > 0
                ? destroyed
                : null;

        /// <summary>
        /// True when the snapshot carries the vessel's readings but not its identity,
        /// so a craft is present and which one is not known. Distinct from a snapshot
        /// with no vessel at all, which says there is none.
        /// </summary>
        public static bool IsVesselPresentButUnidentified(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            return vessel != null && !TryGetSubjectId(vessel, out _);
        }

        // Wire adapters -- see the class doc comment for why these exist.

        public static object? BuildIdentityWire(KspSnapshot? snapshot) =>
            BuildIdentity(snapshot) is { } identity ? ToWire(identity) : null;

        public static object? BuildOrbitWire(KspSnapshot? snapshot) =>
            BuildOrbit(snapshot) is { } orbit ? ToWire(orbit) : null;

        /// <summary>
        /// <see cref="BuildOrbitWire"/> with the apsis countdowns carried on rails
        /// too, for the simulation's own threshold reads only: see
        /// <see cref="BuildOrbit(KspSnapshot?, bool)"/>.
        /// </summary>
        /// <summary>
        /// The orbit as the craft's own alarms read it: the published payload
        /// with its countdowns on rails too, and the apsides the craft can work
        /// out from its own state, which no client reads off the wire. The
        /// apoapsis and periapsis are heights above the body's datum in metres,
        /// the apoapsis null on an open orbit; their instants are universal
        /// times, each null where the game has no next apsis. None is ever a
        /// sentinel.
        /// </summary>
        public static object? BuildOrbitReadingWire(KspSnapshot? snapshot)
        {
            if (snapshot == null
                || BuildOrbit(snapshot, countdownsOnRails: true) is not { } orbit
                || GetVesselGroup(snapshot) is not { } vessel
                || !TryGetGroup(vessel, "orbit", out var raw))
            {
                return null;
            }
            var wire = ToWire(orbit);
            var (toAp, toPe) = ApsisCountdowns(raw, orbit.Ecc);
            wire["apoapsis"] = orbit.Ecc >= 1.0 ? null : GetDouble(raw, "apoapsisAlt");
            wire["periapsis"] = GetDouble(raw, "periapsisAlt");
            wire["apoapsisUt"] = toAp.HasValue ? snapshot.Ut + toAp.Value : (double?)null;
            wire["periapsisUt"] = toPe.HasValue ? snapshot.Ut + toPe.Value : (double?)null;
            return wire;
        }

        public static object? BuildOrbitTruthWire(KspSnapshot? snapshot) =>
            BuildOrbitTruth(snapshot) is { } truth ? ToWire(truth) : null;

        public static object? BuildFlightWire(KspSnapshot? snapshot) =>
            BuildFlight(snapshot) is { } flight ? ToWire(flight) : null;

        public static object? BuildAttitudeWire(KspSnapshot? snapshot) =>
            BuildAttitude(snapshot) is { } attitude ? ToWire(attitude) : null;

        public static object? BuildResourcesWire(KspSnapshot? snapshot) =>
            BuildResources(snapshot) is { } resources ? ToWire(resources) : null;

        public static object? BuildThermalWire(KspSnapshot? snapshot) =>
            BuildThermal(snapshot) is { } thermal ? ToWire(thermal) : null;

        public static object? BuildControlWire(KspSnapshot? snapshot) =>
            BuildControl(snapshot) is { } control ? ToWire(control) : null;

        public static object? BuildPhysicsModeWire(KspSnapshot? snapshot) =>
            BuildPhysicsMode(snapshot) is { } physics ? ToWire(physics) : null;

        public static object? BuildCommsWire(KspSnapshot? snapshot) =>
            BuildComms(snapshot) is { } comms ? ToWire(comms) : null;

        public static object? BuildPropulsionWire(KspSnapshot? snapshot) =>
            BuildPropulsion(snapshot) is { } propulsion ? ToWire(propulsion) : null;

        public static object? BuildManeuverWire(KspSnapshot? snapshot) =>
            BuildManeuver(snapshot) is { } maneuver ? ToWire(maneuver) : null;

        public static object? BuildTargetWire(KspSnapshot? snapshot) =>
            BuildTarget(snapshot) is { } target ? ToWire(target) : null;

        /// <summary>
        /// Part-hosted cargo holds. Null when there is no vessel or its holds
        /// could not be read; an empty list is a real answer meaning "nothing
        /// carries cargo here".
        /// </summary>
        public static VesselInventory? BuildInventory(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out _))
            {
                return null;
            }

            if (!TryGetGroup(vessel, "inventories", out var group)
                || !group.TryGetValue("stores", out var rawStores)
                || rawStores is not IEnumerable<object?> stores)
            {
                return null;
            }

            var result = new VesselInventory();
            foreach (var rawStore in stores)
            {
                if (rawStore is not IDictionary<string, object?> store)
                {
                    continue;
                }

                result.Stores.Add(new InventoryStore
                {
                    PartId = GetString(store, "partId") ?? "",
                    PartName = GetString(store, "partName") ?? "",
                    Items = BuildInventoryItems(store) ?? new List<InventoryItem>(),
                    Slots = GetInt(store, "slots"),
                    SlotsUsed = GetInt(store, "slotsUsed"),
                    PackedVolumeLimit = GetDouble(store, "packedVolumeLimit"),
                    PackedVolumeUsed = GetDouble(store, "packedVolumeUsed"),
                    MassLimit = GetDouble(store, "massLimit"),
                });
            }

            return result;
        }

        public static object? BuildInventoryWire(KspSnapshot? snapshot) =>
            BuildInventory(snapshot);

        public static object? BuildCrewWire(KspSnapshot? snapshot) =>
            BuildCrew(snapshot) is { } crew ? ToWire(crew) : null;

        public static object? BuildStructureWire(KspSnapshot? snapshot) =>
            BuildStructure(snapshot) is { } structure ? ToWire(structure) : null;

        public static object? BuildWarpWire(KspSnapshot? snapshot) =>
            BuildWarp(snapshot) is { } warp ? ToWire(warp) : null;

        public static object? BuildDockWire(KspSnapshot? snapshot) =>
            BuildDock(snapshot) is { } dock ? ToWire(dock) : null;

        public static object? BuildLightWire(KspSnapshot? snapshot) =>
            BuildLight(snapshot) is { } light ? ToWire(light) : null;

        /// <summary>
        /// The light payload as a threshold reads it: the wire payload stamped
        /// with the craft it is about, which the published payload does not carry.
        /// </summary>
        public static object? BuildLightReadingWire(KspSnapshot? snapshot)
        {
            if (BuildLight(snapshot) is not { } light || BuildIdentity(snapshot) is not { } identity)
            {
                return null;
            }
            var wire = ToWire(light);
            wire["meta"] = new Dictionary<string, object?> { ["source"] = "vessel:" + identity.VesselId };
            return wire;
        }

        public static object? BuildSurfaceWire(KspSnapshot? snapshot) =>
            BuildSurface(snapshot) is { } surface ? ToWire(surface) : null;

        public static object? BuildLandingWire(KspSnapshot? snapshot) =>
            BuildLanding(snapshot) is { } landing ? ToWire(landing) : null;

        private static Dictionary<string, object?> ToWire(VesselIdentity id) => new Dictionary<string, object?>
        {
            ["vesselId"] = id.VesselId,
            ["name"] = id.Name,
            ["vesselType"] = (int)id.VesselType,
            ["situation"] = (int)id.Situation,
            ["onGround"] = id.OnGround,
            ["parentBodyIndex"] = id.ParentBodyIndex,
            ["launchUt"] = id.LaunchUt,
            ["meta"] = ToWire(id.Meta),
        };

        private static Dictionary<string, object?> ToWire(VesselOrbit orbit) => new Dictionary<string, object?>
        {
            ["referenceBodyIndex"] = orbit.ReferenceBodyIndex,
            ["sma"] = orbit.Sma,
            ["ecc"] = orbit.Ecc,
            ["inc"] = orbit.Inc,
            ["lan"] = orbit.Lan,
            ["argPe"] = orbit.ArgPe,
            ["meanAnomalyAtEpoch"] = orbit.MeanAnomalyAtEpoch,
            ["epoch"] = orbit.Epoch,
            ["mu"] = orbit.Mu,
            ["timeToAp"] = orbit.TimeToAp,
            ["timeToPe"] = orbit.TimeToPe,
            ["encounter"] = orbit.Encounter != null ? ToWire(orbit.Encounter) : null,
            ["patches"] = orbit.Patches.Select(p => (object?)ToWire(p)).ToList(),
            // Never conditional, unlike `encounter`: the horizon is not nullable
            // and an omitted one would decode as "nobody said", which the client
            // gate treats as unpropagatable. Correct as a fail-safe, wrong as a
            // routine state.
            ["horizon"] = ToWire(orbit.Horizon),
            ["meta"] = ToWire(orbit.Meta),
        };

        private static Dictionary<string, object?> ToWire(OrbitEncounter encounter) => new Dictionary<string, object?>
        {
            ["transitionType"] = (int)encounter.TransitionType,
            ["transitionUt"] = encounter.TransitionUt,
            ["bodyIndex"] = encounter.BodyIndex,
        };

        internal static Dictionary<string, object?> ToWire(PropagationHorizon horizon) => new Dictionary<string, object?>
        {
            ["kind"] = (int)horizon.Kind,
            ["trajectoryKind"] = (int)horizon.TrajectoryKind,
            ["untilUt"] = horizon.UntilUt,
            ["departure"] = horizon.Departure?.Select(k => ToWire(k)).ToList(),
        };

        private static Dictionary<string, object?> ToWire(PropagationDepartureKnot knot) => new Dictionary<string, object?>
        {
            ["untilUt"] = knot.UntilUt,
            ["metres"] = knot.Metres,
            ["metresPerSecond"] = knot.MetresPerSecond,
        };

        private static Dictionary<string, object?> ToWire(OrbitPatch patch) => new Dictionary<string, object?>
        {
            ["sma"] = patch.Sma,
            ["ecc"] = patch.Ecc,
            ["inc"] = patch.Inc,
            ["lan"] = patch.Lan,
            ["argPe"] = patch.ArgPe,
            ["meanAnomalyAtEpoch"] = patch.MeanAnomalyAtEpoch,
            ["epoch"] = patch.Epoch,
            ["period"] = patch.Period,
            ["startUt"] = patch.StartUt,
            ["endUt"] = patch.EndUt,
            ["patchStartTransition"] = (int)patch.PatchStartTransition,
            ["patchEndTransition"] = (int)patch.PatchEndTransition,
            ["peA"] = patch.PeA,
            ["apA"] = patch.ApA,
            ["semiLatusRectum"] = patch.SemiLatusRectum,
            ["semiMinorAxis"] = patch.SemiMinorAxis,
            ["referenceBody"] = patch.ReferenceBody,
            ["closestEncounterBody"] = patch.ClosestEncounterBody,
            ["mu"] = patch.Mu,
            ["referenceBodyIndex"] = patch.ReferenceBodyIndex,
            ["closestEncounterBodyIndex"] = patch.ClosestEncounterBodyIndex,
        };

        private static Dictionary<string, object?> ToWire(VesselOrbitTruth truth) => new Dictionary<string, object?>
        {
            ["position"] = ToWire(truth.Position),
            ["velocity"] = ToWire(truth.Velocity),
            ["frameRotating"] = truth.FrameRotating,
            ["meta"] = ToWire(truth.Meta),
        };

        private static Dictionary<string, object?> ToWire(Vec3 v) => new Dictionary<string, object?>
        {
            ["x"] = v.X,
            ["y"] = v.Y,
            ["z"] = v.Z,
        };

        private static Dictionary<string, object?> ToWire(VesselFlight flight) => new Dictionary<string, object?>
        {
            ["latitude"] = flight.Latitude,
            ["longitude"] = flight.Longitude,
            ["altitudeAsl"] = flight.AltitudeAsl,
            ["altitudeAslCentreOfMass"] = flight.AltitudeAslCentreOfMass,
            ["altitudeTerrain"] = flight.AltitudeTerrain,
            ["verticalSpeed"] = flight.VerticalSpeed,
            ["surfaceSpeed"] = flight.SurfaceSpeed,
            ["orbitalSpeed"] = flight.OrbitalSpeed,
            ["gForce"] = flight.GForce,
            ["dynamicPressureKPa"] = flight.DynamicPressureKPa,
            ["mach"] = flight.Mach,
            ["atmDensity"] = flight.AtmDensity,
            ["externalTemperature"] = flight.ExternalTemperature,
            ["atmosphericTemperature"] = flight.AtmosphericTemperature,
            ["meta"] = ToWire(flight.Meta),
        };

        private static Dictionary<string, object?> ToWire(VesselAttitude attitude) => new Dictionary<string, object?>
        {
            ["pitch"] = attitude.Pitch,
            ["heading"] = attitude.Heading,
            ["roll"] = attitude.Roll,
            ["pitchRootFrame"] = attitude.PitchRootFrame,
            ["headingRootFrame"] = attitude.HeadingRootFrame,
            ["rollRootFrame"] = attitude.RollRootFrame,
            ["pitchRate"] = attitude.PitchRate,
            ["yawRate"] = attitude.YawRate,
            ["rollRate"] = attitude.RollRate,
            ["sceneTurnsBelow"] = attitude.SceneTurnsBelow,
            ["angleOfAttack"] = attitude.AngleOfAttack,
            ["meta"] = ToWire(attitude.Meta),
        };

        private static Dictionary<string, object?> ToWire(VesselResources resources) => new Dictionary<string, object?>
        {
            ["resources"] = resources.Resources.ToDictionary(kvp => kvp.Key, kvp => (object?)ToWire(kvp.Value)),
            ["meta"] = ToWire(resources.Meta),
        };

        private static Dictionary<string, object?> ToWire(ResourceAmount amount) => new Dictionary<string, object?>
        {
            ["current"] = amount.Current,
            ["max"] = amount.Max,
            ["active"] = amount.Active,
            ["displayName"] = amount.DisplayName,
        };

        private static Dictionary<string, object?> ToWire(VesselThermal thermal) => new Dictionary<string, object?>
        {
            ["maxSkinTempRatio"] = thermal.MaxSkinTempRatio,
            ["maxInternalTempRatio"] = thermal.MaxInternalTempRatio,
            ["hottestPart"] = thermal.HottestPart != null ? ToWire(thermal.HottestPart) : null,
            ["heatShieldTemp"] = thermal.HeatShieldTemp,
            ["heatShieldFlux"] = thermal.HeatShieldFlux,
            ["hottestEngineTemp"] = thermal.HottestEngineTemp,
            ["hottestEngineMaxTemp"] = thermal.HottestEngineMaxTemp,
            ["hottestEngineTempRatio"] = thermal.HottestEngineTempRatio,
            ["anyEnginesOverheating"] = thermal.AnyEnginesOverheating,
            ["meta"] = ToWire(thermal.Meta),
        };

        private static Dictionary<string, object?> ToWire(ThermalHottestPart part) => new Dictionary<string, object?>
        {
            ["internalTemp"] = part.InternalTemp,
            ["maxTemp"] = part.MaxTemp,
            ["skinTemp"] = part.SkinTemp,
            ["skinMaxTemp"] = part.SkinMaxTemp,
            ["name"] = part.Name,
            ["id"] = part.Id,
        };

        private static Dictionary<string, object?> ToWire(VesselControl control) => new Dictionary<string, object?>
        {
            ["sas"] = control.Sas,
            ["sasAvailable"] = control.SasAvailable,
            ["sasUnavailableReason"] = control.SasUnavailableReason,
            ["sasMode"] = control.SasMode.HasValue ? (int)control.SasMode.Value : null,
            ["sasModesAvailable"] = control.SasModesAvailable?.Select(m => (object?)(int)m).ToList(),
            ["speedMode"] = control.SpeedMode.HasValue ? (int)control.SpeedMode.Value : null,
            ["rcs"] = control.Rcs,
            ["gear"] = control.Gear,
            ["brakes"] = control.Brakes,
            ["lights"] = control.Lights,
            ["abort"] = control.Abort,
            ["precisionControl"] = control.PrecisionControl,
            ["flyByWire"] = control.FlyByWire,
            ["throttle"] = control.Throttle,
            // The fly-by-wire axis ECHOES. They exist so the operator watches a
            // delayed axis command ARRIVE, exactly as the throttle channel does,
            // which cannot happen while they are read off the vessel and then
            // dropped on the way to the wire.
            ["pitch"] = control.Pitch,
            ["yaw"] = control.Yaw,
            ["roll"] = control.Roll,
            ["translationX"] = control.TranslationX,
            ["translationY"] = control.TranslationY,
            ["translationZ"] = control.TranslationZ,
            ["actionGroups"] = control.ActionGroups?.Select(g => (object?)ToWire(g)).ToList(),
            ["meta"] = ToWire(control.Meta),
        };

        private static Dictionary<string, object?> ToWire(ActionGroupState group) => new Dictionary<string, object?>
        {
            ["index"] = group.Index,
            ["name"] = group.Name,
            ["state"] = group.State,
        };

        private static Dictionary<string, object?> ToWire(VesselPhysicsMode physics) => new Dictionary<string, object?>
        {
            ["mode"] = (int)physics.Mode,
            ["meta"] = ToWire(physics.Meta),
        };

        private static Dictionary<string, object?> ToWire(VesselComms comms) => new Dictionary<string, object?>
        {
            ["connected"] = comms.Connected,
            ["signalStrength"] = comms.SignalStrength,
            ["signalQuantity"] = (int)comms.SignalQuantity,
            ["controlState"] = (int)comms.ControlState,
            ["meta"] = ToWire(comms.Meta),
        };

        private static Dictionary<string, object?> ToWire(VesselPropulsion propulsion) => new Dictionary<string, object?>
        {
            ["totalMass"] = propulsion.TotalMass,
            ["dryMass"] = propulsion.DryMass,
            ["currentThrust"] = propulsion.CurrentThrust,
            ["availableThrust"] = propulsion.AvailableThrust,
            ["availableThrustKnown"] = propulsion.AvailableThrustKnown,
            // Both latches. BuildPropulsion set them and this dropped them, so
            // they were mapped, serialised away, and read as undefined forever
            // on the client. Caught by the every-property-reaches-the-wire
            // ratchet, which is exactly the defect it exists for.
            ["thrustStartedUt"] = propulsion.ThrustStartedUt,
            ["lastThrustEndUt"] = propulsion.LastThrustEndUt,
            ["massFlow"] = propulsion.MassFlow,
            ["thrustBuildUp"] = EngineThrustBuildUpWire.ToWire(propulsion.ThrustBuildUp),
            ["meta"] = ToWire(propulsion.Meta),
        };

        private static Dictionary<string, object?> ToWire(VesselManeuver maneuver) => new Dictionary<string, object?>
        {
            ["nodes"] = maneuver.Nodes.Select(n => (object?)ToWire(n)).ToList(),
            ["planner"] = maneuver.Planner,
            ["meta"] = ToWire(maneuver.Meta),
        };

        private static Dictionary<string, object?> ToWire(ManeuverNode node) => new Dictionary<string, object?>
        {
            ["id"] = node.Id,
            ["ut"] = node.Ut,
            ["dvRadial"] = node.DvRadial,
            ["dvNormal"] = node.DvNormal,
            ["dvPrograde"] = node.DvPrograde,
            ["dvTotal"] = node.DvTotal,
            ["dvRemaining"] = node.DvRemaining,
            ["ignitionUt"] = node.IgnitionUt,
            ["cutoffUt"] = node.CutoffUt,
            ["frame"] = node.Frame == null ? null : (object)(int)node.Frame.Value,
            ["patches"] = node.Patches.Select(p => (object?)ToWire(p)).ToList(),
        };

        private static Dictionary<string, object?> ToWire(VesselTarget target) => new Dictionary<string, object?>
        {
            ["name"] = target.Name,
            ["kind"] = (int)target.Kind,
            ["vesselId"] = target.VesselId,
            ["bodyIndex"] = target.BodyIndex,
            ["partId"] = target.PartId,
            ["relativePosition"] = target.RelativePosition != null ? ToWire(target.RelativePosition) : null,
            ["relativeVelocity"] = target.RelativeVelocity != null ? ToWire(target.RelativeVelocity) : null,
            ["orbitRelativePosition"] = target.OrbitRelativePosition != null ? ToWire(target.OrbitRelativePosition) : null,
            ["orbitRelativeVelocity"] = target.OrbitRelativeVelocity != null ? ToWire(target.OrbitRelativeVelocity) : null,
            ["sceneTurn"] = target.SceneTurn,
            ["sceneTurnsBelow"] = target.SceneTurnsBelow,
            ["orbit"] = target.Orbit != null ? ToWire(target.Orbit) : null,
            ["closestApproach"] = target.ClosestApproach != null ? ToWire(target.ClosestApproach) : null,
            ["meta"] = ToWire(target.Meta),
        };

        private static Dictionary<string, object?> ToWire(ClosestApproach ca) => new Dictionary<string, object?>
        {
            ["time"] = ca.Time,
            ["distance"] = ca.Distance,
            ["trajectoryKind"] = (int)ca.TrajectoryKind,
        };

        private static Dictionary<string, object?> ToWire(VesselLight light) => new Dictionary<string, object?>
        {
            ["sunlit"] = light.Sunlit,
            ["nextSunriseUt"] = light.NextSunriseUt,
            ["nextSunsetUt"] = light.NextSunsetUt,
            ["sweptToUt"] = light.SweptToUt,
            ["basis"] = light.Basis,
        };

        private static Dictionary<string, object?> ToWire(DockAlignment dock) => new Dictionary<string, object?>
        {
            ["relativePosition"] = ToWire(dock.RelativePosition),
            ["relativeVelocity"] = ToWire(dock.RelativeVelocity),
            ["distance"] = dock.Distance,
            ["forwardDot"] = dock.ForwardDot,
            ["ownPortState"] = dock.OwnPortState is { } ownState ? (int)ownState : (int?)null,
            ["targetPortState"] = dock.TargetPortState is { } targetState ? (int)targetState : (int?)null,
            ["targetVesselPersistentId"] = dock.TargetVesselPersistentId,
            ["targetPortPersistentId"] = dock.TargetPortPersistentId,
            ["ownPortRight"] = dock.OwnPortRight != null ? ToWire(dock.OwnPortRight) : null,
            ["ownPortUp"] = dock.OwnPortUp != null ? ToWire(dock.OwnPortUp) : null,
            ["ownPortForward"] = dock.OwnPortForward != null ? ToWire(dock.OwnPortForward) : null,
            ["targetLoaded"] = dock.TargetLoaded,
            ["targetSasOn"] = dock.TargetSasOn,
            ["targetSasMode"] = dock.TargetSasMode.HasValue ? (int)dock.TargetSasMode.Value : (int?)null,
            ["targetTranslating"] = dock.TargetTranslating,
            ["targetPortForward"] = dock.TargetPortForward != null ? ToWire(dock.TargetPortForward) : null,
            ["ownAngularVelocity"] = dock.OwnAngularVelocity != null ? ToWire(dock.OwnAngularVelocity) : null,
            ["targetAngularVelocity"] = dock.TargetAngularVelocity != null ? ToWire(dock.TargetAngularVelocity) : null,
            ["meta"] = ToWire(dock.Meta),
        };

        private static Dictionary<string, object?> ToWire(VesselSurface surface) => new Dictionary<string, object?>
        {
            ["biome"] = surface.Biome,
            ["landedAt"] = surface.LandedAt,
            ["heightFromTerrain"] = surface.HeightFromTerrain,
            ["meta"] = ToWire(surface.Meta),
        };

        private static Dictionary<string, object?> ToWire(VesselLanding landing) => new Dictionary<string, object?>
        {
            ["outcome"] = landing.Outcome,
            ["sampleSource"] = landing.SampleSource,
            ["predictedLatitude"] = landing.PredictedLatitude,
            ["predictedLongitude"] = landing.PredictedLongitude,
            ["predictedTerrainElevation"] = landing.PredictedTerrainElevation,
            ["predictedSlopeAngle"] = landing.PredictedSlopeAngle,
            ["predictedSlopeHeading"] = landing.PredictedSlopeHeading,
            ["predictedRoughness"] = landing.PredictedRoughness,
            ["roughnessFootprintMeters"] = landing.RoughnessFootprintMeters,
            ["slopeSampleRadiusMeters"] = landing.SlopeSampleRadiusMeters,
            ["predictedBiome"] = landing.PredictedBiome,
            ["groundTrackDistances"] = landing.GroundTrackDistances,
            ["groundTrackElevations"] = landing.GroundTrackElevations,
            ["siteHeights"] = landing.SiteHeights,
            ["siteHeightsSize"] = landing.SiteHeightsSize,
            ["siteHeightsExtentMeters"] = landing.SiteHeightsExtentMeters,
            ["siteHeightsLatitude"] = landing.SiteHeightsLatitude,
            ["siteHeightsLongitude"] = landing.SiteHeightsLongitude,
            ["viewHeights"] = landing.ViewHeights,
            ["viewHeightsSize"] = landing.ViewHeightsSize,
            ["viewHeightsExtentMeters"] = landing.ViewHeightsExtentMeters,
            ["viewHeightsLatitude"] = landing.ViewHeightsLatitude,
            ["viewHeightsLongitude"] = landing.ViewHeightsLongitude,
            ["horizonAngles"] = landing.HorizonAngles,
            ["terminalVelocity"] = landing.TerminalVelocity,
            ["projectedTouchdownSpeed"] = landing.ProjectedTouchdownSpeed,
            ["atmosphericTimeToImpact"] = landing.AtmosphericTimeToImpact,
            ["descentRegime"] = landing.DescentRegime,
            ["dragToWeightRatio"] = landing.DragToWeightRatio,
            ["parachuteState"] = landing.ParachuteState,
            ["parachuteDeployment"] = landing.ParachuteDeployment,
            ["parachuteDeploySafety"] = landing.ParachuteDeploySafety,
            ["parachuteFullDeployAltitude"] = landing.ParachuteFullDeployAltitude,
            ["fullDeployTouchdownSpeed"] = landing.FullDeployTouchdownSpeed,
            ["fullDeployTimeToImpact"] = landing.FullDeployTimeToImpact,
            ["touchdownLimit"] = landing.TouchdownLimit,
            ["touchdownLimitUnderParachutes"] = landing.TouchdownLimitUnderParachutes,
            ["touchdownSinkSpeed"] = landing.TouchdownSinkSpeed,
            ["touchdownSinkLimit"] = landing.TouchdownSinkLimit,
            ["upwardThrustToWeight"] = landing.UpwardThrustToWeight,
            ["poweredTouchdownSpeed"] = landing.PoweredTouchdownSpeed,
            ["poweredTimeToImpact"] = landing.PoweredTimeToImpact,
            ["meta"] = ToWire(landing.Meta),
        };

        private static Dictionary<string, object?> ToWire(VesselCrew crew) => new Dictionary<string, object?>
        {
            ["count"] = crew.Count,
            ["capacity"] = crew.Capacity,
            ["crew"] = crew.Crew.Select(ToWire).ToList<object?>(),
            ["meta"] = ToWire(crew.Meta),
        };

        /// <summary>The <c>eva.crew</c> payload of a list of kerbals outside.</summary>
        public static Dictionary<string, object?> ToWire(EvaCrew eva) => new Dictionary<string, object?>
        {
            ["count"] = eva.Count,
            ["kerbals"] = eva.Kerbals.Select(ToWire).ToList<object?>(),
        };

        private static Dictionary<string, object?> ToWire(EvaCrewMember member) => new Dictionary<string, object?>
        {
            ["kerbalVesselId"] = member.KerbalVesselId,
            ["parentVesselId"] = member.ParentVesselId,
            ["name"] = member.Name,
            ["loaded"] = member.Loaded,
        };

        private static Dictionary<string, object?> ToWire(EvaKerbal kerbal) => new Dictionary<string, object?>
        {
            ["kerbalVesselId"] = kerbal.KerbalVesselId,
            ["parentVesselId"] = kerbal.ParentVesselId,
            ["name"] = kerbal.Name,
            ["situation"] = kerbal.Situation,
            ["propellantAmount"] = kerbal.PropellantAmount,
            ["propellantCapacity"] = kerbal.PropellantCapacity,
            ["hasJetpack"] = kerbal.HasJetpack,
            ["jetpackDeployed"] = kerbal.JetpackDeployed,
            ["jetpackIsThrusting"] = kerbal.JetpackIsThrusting,
            ["onALadder"] = kerbal.OnALadder,
            ["lampOn"] = kerbal.LampOn,
            ["visorState"] = kerbal.VisorState,
            ["willDieWithoutHelmet"] = kerbal.WillDieWithoutHelmet,
            ["canSafelyRemoveHelmet"] = kerbal.CanSafelyRemoveHelmet,
            ["helmetUnsafeReason"] = kerbal.HelmetUnsafeReason,
            ["heldData"] = kerbal.HeldData?.Select(ToWire).ToList<object?>(),
            ["helmetOn"] = kerbal.HelmetOn,
            ["carrying"] = kerbal.Carrying?.Select(ToWire).ToList<object?>(),
            ["slots"] = kerbal.Slots,
            ["slotsUsed"] = kerbal.SlotsUsed,
            ["focused"] = kerbal.Focused,
        };

        private static Dictionary<string, object?> ToWire(EvaHeldData held) => new Dictionary<string, object?>
        {
            ["subjectId"] = held.SubjectId,
            ["title"] = held.Title,
            ["dataAmount"] = held.DataAmount,
        };

        private static Dictionary<string, object?> ToWire(CrewMember member) => new Dictionary<string, object?>
        {
            ["name"] = member.Name,
            ["trait"] = member.Trait,
            ["experienceLevel"] = member.ExperienceLevel,
            ["type"] = member.Type,
            ["rosterStatus"] = member.RosterStatus,
            ["partId"] = member.PartId,
            ["partTitle"] = member.PartTitle,
            ["movesLeavingNoControl"] = member.MovesLeavingNoControl?.ToList<object?>(),
            ["carrying"] = member.Carrying?.Select(ToWire).ToList(),
            ["slots"] = member.Slots,
            ["packedVolumeLimit"] = member.PackedVolumeLimit,
            ["packedVolumeUsed"] = member.PackedVolumeUsed,
        };

        private static Dictionary<string, object?> ToWire(InventoryItem item) => new Dictionary<string, object?>
        {
            ["name"] = item.Name,
            ["title"] = item.Title,
            ["quantity"] = item.Quantity,
            ["packedVolume"] = item.PackedVolume,
        };

        private static Dictionary<string, object?> ToWire(VesselStructure structure) => new Dictionary<string, object?>
        {
            ["currentStage"] = structure.CurrentStage,
            ["partCount"] = structure.PartCount,
            ["meta"] = ToWire(structure.Meta),
        };

        private static Dictionary<string, object?> ToWire(WarpState warp) => new Dictionary<string, object?>
        {
            ["warpRate"] = warp.WarpRate,
            ["warpRateIndex"] = warp.WarpRateIndex,
            ["warpRates"] = warp.WarpRates,
            ["maxWarpRateIndex"] = warp.MaxWarpRateIndex,
            ["keyframeFloorSec"] = warp.KeyframeFloorSec,
            ["observationQuantumUt"] = warp.ObservationQuantumUt,
            ["sampleIntervalUt"] = warp.SampleIntervalUt,
            ["warpMode"] = (int)warp.WarpMode,
            ["paused"] = warp.Paused,
            ["meta"] = ToWire(warp.Meta),
        };

        private static Dictionary<string, object?> ToWire(TimeCalendar calendar) => new Dictionary<string, object?>
        {
            ["minuteSeconds"] = calendar.MinuteSeconds,
            ["hourSeconds"] = calendar.HourSeconds,
            ["daySeconds"] = calendar.DaySeconds,
            ["yearSeconds"] = calendar.YearSeconds,
            ["epoch"] = calendar.Epoch,
            ["kerbinTime"] = calendar.KerbinTime,
            ["meta"] = ToWire(calendar.Meta),
        };

        /// <summary>
        /// Fix C: the payload's own nested "meta" key carries only what a
        /// payload mapper actually produces -- <c>source</c>/<c>quality</c>
        /// -- never a fabricated duplicate of the envelope's real
        /// <c>seq</c>/<c>deliveredAt</c>/<c>vantage</c>/<c>validAt</c> (those
        /// are stamped once, for real, by <c>Sitrep.Core.Courier.MakeMeta</c>
        /// onto <c>StreamData&lt;T&gt;.Meta</c> at delivery time). See
        /// <see cref="PayloadMeta"/>'s class doc comment for the full
        /// rationale.
        /// </summary>
        private static Dictionary<string, object?> ToWire(PayloadMeta meta) => new Dictionary<string, object?>
        {
            ["source"] = meta.Source,
        };

        private static Dictionary<string, object?> ToWire(OrbitPayloadMeta meta) => new Dictionary<string, object?>
        {
            ["source"] = meta.Source,
            ["quality"] = (int)meta.Quality,
        };


        private static PayloadMeta BuildMeta(string vesselId)
        {
            return new PayloadMeta
            {
                Source = "vessel:" + vesselId,
            };
        }

        /// <summary>
        /// <see cref="Quality.Loaded"/> exactly when KSP is simulating the craft: loaded
        /// and unpacked, which is when its orbit driver tracks the rigidbody and the
        /// elements are osculating rather than a coast. Everything else is
        /// <see cref="Quality.OnRails"/>.
        ///
        /// <para>That includes a craft that is loaded but packed and landed, whose orbit
        /// driver is idle: its elements are not a coast either, but the enum has two
        /// members and a third state gets a deliberate new member or none, not a
        /// stretched meaning of one of these.</para>
        /// </summary>
        internal static Quality QualityOf(IDictionary<string, object?> vessel)
        {
            return TryGetGroup(vessel, "physics", out var physics)
                && ParsePhysicsMode(GetString(physics, "mode")) == PhysicsMode.Unpacked
                    ? Quality.Loaded
                    : Quality.OnRails;
        }

        /// <summary>
        /// <see cref="PayloadMeta"/> for the genuinely-global <c>time.warp</c>
        /// channel (fold-in fix, M1 Task 3 review) -- <c>Source = "game"</c>,
        /// never <c>"vessel:&lt;guid&gt;"</c>, since warp/pause isn't
        /// attributable to any vessel (it emits with no active vessel at
        /// all -- see <see cref="BuildWarp"/>).
        /// </summary>
        private static PayloadMeta BuildGameMeta()
        {
            return new PayloadMeta
            {
                Source = "game",
            };
        }

        private static bool TryGetSubjectId(IDictionary<string, object?> vessel, out string vesselId)
        {
            if (TryGetGroup(vessel, "identity", out var identity))
            {
                var id = GetString(identity, "id");
                if (!string.IsNullOrEmpty(id))
                {
                    vesselId = id!;
                    return true;
                }
            }
            vesselId = "";
            return false;
        }

        private static IDictionary<string, object?>? GetVesselGroup(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }
            return snapshot.Values.TryGetValue("vessel", out var raw) && raw is IDictionary<string, object?> vessel
                ? vessel
                : null;
        }

        private static bool TryGetGroup(IDictionary<string, object?> parent, string key, out IDictionary<string, object?> group)
        {
            if (parent.TryGetValue(key, out var raw) && raw is IDictionary<string, object?> dict)
            {
                group = dict;
                return true;
            }
            group = null!;
            return false;
        }

        /// <summary>
        /// Resolves a body name (KspHost's raw vessel.orbit.referenceBody /
        /// identity.parentBody / encounter.body all carry names, not indices)
        /// to its stable <c>trackingStation.bodies</c> index, by scanning
        /// <c>snapshot.Values["bodies"]</c> -- the same raw list
        /// <see cref="SystemViewProvider"/> reads. Returns null if the bodies
        /// list is absent or the name doesn't match any entry (never a
        /// sentinel index like -1).
        /// </summary>
        private static int? ResolveBodyIndex(KspSnapshot snapshot, string bodyName) =>
            SharedMappers.ResolveBodyIndex(snapshot, bodyName);

        private static Situation ParseSituation(string? raw) => SharedMappers.ParseSituation(raw);

        private static VesselType ParseVesselType(string? raw) => SharedMappers.ParseVesselType(raw);

        /* Hand-rolled switches: case-insensitive as the originals were, Unknown
           fallback. Reflective parsing (Enum.TryParse/Parse) used to be
           impossible here, because the Contract enums carried Reinforced.Typings
           attributes whose assembly is never deployed, and the reflective path
           materialises every custom-attribute type on the enum, so it threw
           FileNotFoundException. The attributes now live only in
           Sitrep.Contract.Codegen and reflective parsing works again (proved by
           Sitrep.Core.Tests.ContractEnumRenderingTests). These stay as switches
           on their own merit: explicit, allocation-light, and reflection-free on
           KSP's Mono. */

        private static TransitionType ParseTransitionType(string? raw)
        {
            return raw?.ToLowerInvariant() switch
            {
                "initial" => TransitionType.Initial,
                "final" => TransitionType.Final,
                "encounter" => TransitionType.Encounter,
                "escape" => TransitionType.Escape,
                "maneuver" => TransitionType.Maneuver,
                "collision" => TransitionType.Collision,
                _ => TransitionType.Unknown,
            };
        }

        /// <summary>
        /// Null for an absent frame, which is a node off a recording captured
        /// before the field existed, and <see cref="ManeuverFrame.Unknown"/>
        /// for a present but unrecognised one. Those are different facts:
        /// absent means nobody said, unknown means somebody said something we
        /// do not model, and only the second is a reason to distrust the
        /// components.
        /// </summary>
        private static ManeuverFrame? ParseManeuverFrame(string? raw)
        {
            if (raw == null)
            {
                return null;
            }
            return raw.ToLowerInvariant() switch
            {
                "radialnormalprograde" => ManeuverFrame.RadialNormalPrograde,
                _ => ManeuverFrame.Unknown,
            };
        }

        private static SasMode[]? ParseSasModes(IDictionary<string, object?> raw, string key)
        {
            if (!raw.TryGetValue(key, out var v) || v is not IEnumerable<object?> list)
            {
                return null;
            }
            return list
                .Select(item => ParseSasMode(item as string))
                .Where(m => m.HasValue && m.Value != SasMode.Unknown)
                .Select(m => m!.Value)
                .ToArray();
        }

        private static SasMode? ParseSasMode(string? raw)
        {
            if (raw == null)
            {
                return null;
            }
            return raw.ToLowerInvariant() switch
            {
                "stabilityassist" => SasMode.StabilityAssist,
                "prograde" => SasMode.Prograde,
                "retrograde" => SasMode.Retrograde,
                "normal" => SasMode.Normal,
                "antinormal" => SasMode.Antinormal,
                "radialin" => SasMode.RadialIn,
                "radialout" => SasMode.RadialOut,
                "target" => SasMode.Target,
                "antitarget" => SasMode.AntiTarget,
                "maneuver" => SasMode.Maneuver,
                _ => SasMode.Unknown,
            };
        }

        private static SpeedDisplayMode? ParseSpeedMode(string? raw)
        {
            if (raw == null)
            {
                return null;
            }
            return raw.ToLowerInvariant() switch
            {
                "orbit" => SpeedDisplayMode.Orbit,
                "surface" => SpeedDisplayMode.Surface,
                "target" => SpeedDisplayMode.Target,
                _ => (SpeedDisplayMode?)null,
            };
        }

        private static PhysicsMode ParsePhysicsMode(string? raw)
        {
            return raw?.ToLowerInvariant() switch
            {
                "onrails" => PhysicsMode.OnRails,
                "packed" => PhysicsMode.Packed,
                "unpacked" => PhysicsMode.Unpacked,
                _ => PhysicsMode.Unknown,
            };
        }

        private static SignalQuantity ParseSignalQuantity(string? raw)
        {
            return raw switch
            {
                nameof(SignalQuantity.RangeFraction) => SignalQuantity.RangeFraction,
                nameof(SignalQuantity.DataRateHeadroom) => SignalQuantity.DataRateHeadroom,
                nameof(SignalQuantity.NoModel) => SignalQuantity.NoModel,
                _ => SignalQuantity.Unknown,
            };
        }

        private static ControlState ParseControlState(string? raw)
        {
            return raw?.ToLowerInvariant() switch
            {
                "none" => ControlState.None,
                "probe" => ControlState.Probe,
                "kerbal" => ControlState.Kerbal,
                "partial" => ControlState.Partial,
                "full" => ControlState.Full,
                "probenone" => ControlState.ProbeNone,
                "probepartial" => ControlState.ProbePartial,
                "probefull" => ControlState.ProbeFull,
                "kerbalnone" => ControlState.KerbalNone,
                "kerbalpartial" => ControlState.KerbalPartial,
                "kerbalfull" => ControlState.KerbalFull,
                _ => ControlState.Unknown,
            };
        }

        private static WarpMode ParseWarpMode(string? raw)
        {
            return raw?.ToLowerInvariant() switch
            {
                "high" => WarpMode.High,
                "low" => WarpMode.Low,
                _ => WarpMode.Unknown,
            };
        }

        /// <summary>
        /// See <see cref="TargetKind"/>'s doc comment: <c>type</c> is a
        /// <see cref="VesselType"/>-shaped string when the target is a
        /// vessel, the literal <c>"CelestialBody"</c> for a body target, or
        /// an arbitrary CLR type name for anything else (docking port,
        /// waypoint, ...) -- collapsed to the three cases a consumer needs.
        /// </summary>
        private static TargetKind ClassifyTargetKind(string? raw)
        {
            if (raw == "CelestialBody")
            {
                return TargetKind.Body;
            }
            if (raw == "Part")
            {
                // A part target -- in practice a docking port. The producer
                // (KspHost.BuildTarget) emits the literal "Part" for any
                // ITargetable PartModule so it is not mistaken for a vessel
                // (GetVessel() returns the OWNING vessel, whose vesselType
                // would otherwise classify the port as a Vessel).
                return TargetKind.Part;
            }
            if (SharedMappers.IsKnownVesselType(raw))
            {
                return TargetKind.Vessel;
            }
            return TargetKind.Other;
        }

        // Scalar readers (GetString/GetBool/GetInt/GetDouble/GetVec3) live in
        // the shared SnapshotDict -- see that class's doc comment for the
        // R1/F-1 non-finite-is-absent rule GetDouble/GetVec3 both apply.
        private static string? GetString(IDictionary<string, object?> raw, string key) => SnapshotDict.GetString(raw, key);
        private static bool? GetBool(IDictionary<string, object?> raw, string key) => SnapshotDict.GetBool(raw, key);
        private static int? GetInt(IDictionary<string, object?> raw, string key) => SnapshotDict.GetInt(raw, key);
        private static double? GetDouble(IDictionary<string, object?> raw, string key) => SnapshotDict.GetDouble(raw, key);
        private static Vec3? GetVec3(IDictionary<string, object?> raw, string key) => SnapshotDict.GetVec3(raw, key);
        private static double[]? GetDoubleArray(IDictionary<string, object?> raw, string key) => SnapshotDict.GetDoubleArray(raw, key);
    }
}
