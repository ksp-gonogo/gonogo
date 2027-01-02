using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using CommNet;
using Contracts;
using Expansions;
using Expansions.Serenity;
using Expansions.Serenity.DeployedScience.Runtime;
using Experience.Effects;
using DeployedScienceRegistry = Expansions.Serenity.DeployedScience.Runtime.DeployedScience;
using Gonogo.KSP.Career;
using Gonogo.KSP.Gates;
using KSP.UI.Screens;
using ModuleWheels;
using Sitrep.Host;
using Sitrep.Host.Comms;
using Sitrep.Host.Maneuver;
using Sitrep.Host.Propulsion;
using Sitrep.Propagation;
using Sitrep.Propagation.Visibility;
using Strategies;
using UnityEngine;
using Sitrep.Contract;
using ContractVector = Sitrep.Contract.Vector3d;

namespace Gonogo.KSP
{
    /// <summary>
    /// The only class in the mod that touches KSP/Unity APIs directly on the
    /// read side (see <see cref="IKspHost"/>'s doc comment for the boundary
    /// this enforces). Every public member either returns a primitive/POCO or
    /// fires <see cref="Lifecycle"/> with one: no <c>CelestialBody</c>/
    /// <c>Vessel</c>/<c>Orbit</c> reference ever escapes through this type.
    /// M1 Task 3 added <see cref="KspVesselActuator"/> as this class's
    /// actuation counterpart (write side, wired to <c>IVesselActuator</c>),
    /// see its own doc comment; the two are deliberately separate by
    /// direction of data flow rather than one class doing both.
    ///
    /// KSP calls happen only here, from <see cref="KspVesselActuator"/>, and
    /// from <see cref="GonogoAddon"/>'s <c>FixedUpdate</c>/GameEvents
    /// callbacks (all main-thread, except <see cref="KspVesselActuator"/>:
    /// see its own doc comment for the known Courier-thread marshaling gap)
    /// - the courier/transport/recorder machinery downstream of
    /// <see cref="Sample"/> never touches a KSP type.
    ///
    /// <para><b>KSP-API surprises found via decompile (see the M5b Task 4b
    /// report for detail):</b></para>
    /// <list type="bullet">
    /// <item><description><c>CelestialBody.referenceBody</c> returns the body
    /// itself (not <c>null</c>) when it has no <c>orbitDriver</c> - i.e. for
    /// the sun. <c>orbit</c> is genuinely <c>null</c> in that case though.
    /// So "is this the root star" is detected via
    /// <c>ReferenceEquals(refBody, body)</c>, not a null check.</description></item>
    /// <item><description><c>FlightGlobals.fetch</c> can itself be
    /// <c>null</c> (it's a lazy <c>FindObjectOfType</c> singleton) before any
    /// scene has spawned it, e.g. very early at the main menu -
    /// <c>FlightGlobals.Bodies</c> would NRE on that <c>fetch.bodies</c>
    /// dereference. Guarded below, through <see cref="SystemCapture"/>,
    /// before ever touching <c>FlightGlobals.Bodies</c>.</description></item>
    /// </list>
    /// </summary>
    public sealed class KspHost : IKspHost
    {
        public event Action<KspLifecycleEvent> Lifecycle = delegate { };

        // Shared with KspVesselActuator (see GonogoAddon.Awake, which
        // constructs ONE instance and hands it to both) -- see
        // ReferenceIdRegistry's own doc comment for why sharing this single
        // instance is what makes a maneuver node's read-side id usable in a
        // vessel.maneuver.update/.remove command, not just a cosmetic
        // read-only label.
        private readonly ReferenceIdRegistry<ManeuverNode> _maneuverNodeIdRegistry;

        /// <summary>
        /// Carries the thrust latches (<c>vessel.propulsion.thrustStartedUt</c>
        /// / <c>.lastThrustEndUt</c>) across captures, which is the only reason
        /// it is a field: a per-capture reading cannot say when thrust began,
        /// and a per-capture reading of zero cannot tell a craft that never lit
        /// from one that has just shut down. See
        /// <see cref="ThrustObserver"/> for why the fact is latched rather than
        /// emitted as an edge.
        ///
        /// <para>Fed once per capture, so its instants resolve to the sample
        /// interval, <c>SampleCadence.IntervalUtAt</c>. A burn shorter than that may
        /// never be observed under thrust at all, in which case both latches
        /// simply stay where they were: the failure mode is a refusal to say
        /// anything, never a wrong instant. Reading engine thrust every physics
        /// tick instead would mean walking the part tree at physics rate for a
        /// resolution no orbital burn needs.</para>
        /// </summary>
        private readonly ThrustObserver _thrustObserver = new ThrustObserver();

        /* The flown craft's wait starts again each time another is taken up; a craft read for its lane keeps its own. */
        private readonly ConnectivitySettle _flownCommsSettle = new ConnectivitySettle();
        internal static readonly ConnectivitySettles LaneCommsSettles = new ConnectivitySettles();

        /// <summary>
        /// Resolves the elected <see cref="IManeuverPlanSource"/> (stock's
        /// patched-conic solver, or a provider elected over it) at capture
        /// time, on the main thread. Same late-bound install shape and same
        /// reason as <see cref="_actionGroupsBackend"/>: the engine, and so the
        /// Kernel, does not exist when this host is constructed.
        /// </summary>
        private Func<IManeuverPlanSource?>? _maneuverPlanSource;

        /// <summary>Installs the resolver described on <see cref="_maneuverPlanSource"/>.</summary>
        public void SetManeuverPlanSource(Func<IManeuverPlanSource?> resolver)
        {
            _maneuverPlanSource = resolver;
        }

        /// <summary>
        /// Resolves the elected <see cref="IActionGroupsBackend"/> (stock, or
        /// AGX once that phase lands) fresh on every sample. LATE-BOUND on
        /// purpose: <see cref="GonogoAddon"/> constructs this host before the
        /// ChannelEngine exists, and the capability Kernel isn't resolved until
        /// every uplink has registered its providers, so the resolver is a
        /// closure the addon installs after <c>ResolveCapabilities()</c>, not a
        /// constructor argument. Invoked per-sample rather than cached so a
        /// re-resolution is picked up without restarting the host.
        ///
        /// <para>Null before the addon wires it (and in a bare-host unit test),
        /// which degrades to "no action-group data this tick", the same
        /// null the contract already documents. Action groups are not
        /// SpineCritical; the rest of vessel.control is still good telemetry
        /// without them.</para>
        /// </summary>
        private Func<IActionGroupsBackend?>? _actionGroupsBackend;

        /// <summary>
        /// Installs the elected-backend resolver. Called by
        /// <see cref="GonogoAddon"/> once the capability Kernel has resolved,
        /// see <see cref="_actionGroupsBackend"/> for why this can't be a
        /// constructor argument.
        /// </summary>
        public void SetActionGroupsBackendSource(Func<IActionGroupsBackend?> resolver)
        {
            _actionGroupsBackend = resolver;
        }

        private Func<IEnumerable<object?>?>? _launchHandlers;

        /// <summary>
        /// Installs the resolver for the launch handlers, read on the main
        /// thread at each capture of the saved craft list so a handler's own
        /// launch price replaces the craft file's cost.
        /// </summary>
        public void SetLaunchHandlersSource(Func<IEnumerable<object?>?> resolver)
        {
            _launchHandlers = resolver;
        }

        private Func<IEnumerable<object?>?>? _launchSiteVehicles;

        /// <summary>
        /// Installs the resolver for the launch-site vehicle providers, read on
        /// the main thread at each capture of the launch sites.
        /// </summary>
        public void SetLaunchSiteVehiclesSource(Func<IEnumerable<object?>?> resolver)
        {
            _launchSiteVehicles = resolver;
        }

        private Func<IEnumerable<object?>?>? _launchSiteLimits;

        /// <summary>
        /// Installs the resolver for the launch-site limit providers, read on
        /// the main thread at each capture of the launch sites.
        /// </summary>
        public void SetLaunchSiteLimitsSource(Func<IEnumerable<object?>?> resolver)
        {
            _launchSiteLimits = resolver;
        }

        /// <summary>
        /// Whether any client is subscribed to the saved-craft list. While none
        /// is, the craft folders are not walked, and an unset resolver reads as
        /// wanted. Installed late for the same reason as
        /// <see cref="_actionGroupsBackend"/>: the engine that answers it is
        /// built after this host.
        /// </summary>
        private Func<bool>? _savedShipsWanted;

        public void SetSavedShipsDemandSource(Func<bool> wanted)
        {
            _savedShipsWanted = wanted;
        }

        /// <summary>
        /// The elected <see cref="ICrewStandingBackend"/> resolver: what this
        /// install makes of a kerbal whose roster status alone is not the answer.
        /// Same late-bound install shape and the same reason as
        /// <see cref="_actionGroupsBackend"/>, and read on the same main-thread
        /// sample, because a mod backend's crew bookkeeping lives in live game
        /// state.
        ///
        /// <para>Null before the addon wires it, and in a bare-host unit test,
        /// which degrades to the stock mapping the view provider falls back to,
        /// so a stock install is unaffected either way.</para>
        /// </summary>
        private Func<ICrewStandingBackend?>? _crewStandingBackend;

        /// <summary>Installs the elected crew-standing resolver; see <see cref="_crewStandingBackend"/>.</summary>
        public void SetCrewStandingBackendSource(Func<ICrewStandingBackend?> resolver)
        {
            _crewStandingBackend = resolver;
        }

        /// <summary>
        /// The elected <see cref="IPropagationProvider"/> resolver. Same
        /// late-bound install shape as <see cref="_actionGroupsBackend"/>: read on
        /// the main-thread sample to stamp <c>vessel.target</c>'s
        /// <c>closestApproach</c>.
        ///
        /// <para>The approach comes from the propagation provider rather than a
        /// solver of its own because an encounter is a consequence of a
        /// trajectory. Two elections could put an integrated trajectory and a
        /// two-body encounter on the wire for the same vessel at the same instant,
        /// and nothing on the wire would say which was which.</para>
        /// </summary>
        private Func<IPropagationProvider?>? _propagation;

        /// <summary>
        /// Installs the elected propagation-provider resolver. Called by
        /// <see cref="GonogoAddon"/> once the capability Kernel has resolved,
        /// see <see cref="_propagation"/> / <see cref="_actionGroupsBackend"/>
        /// for why this can't be a constructor argument.
        /// </summary>
        public void SetPropagationSource(Func<IPropagationProvider?> resolver)
        {
            _propagation = resolver;
        }

        /// <summary>
        /// The elected aerodynamics model where it can measure a craft's drag and lift, for
        /// <c>vessel.landing</c>. Null until installed, and whenever the elected
        /// model has no measurement of its own.
        /// </summary>
        private Func<IMeasuredAirForces?>? _airForces;

        /// <summary>
        /// Installs the resolver of <see cref="_airForces"/>. Called by
        /// <see cref="GonogoAddon"/> once the capability Kernel has resolved.
        /// </summary>
        public void SetAirForcesSource(Func<IMeasuredAirForces?> resolver)
        {
            _airForces = resolver;
        }

        /// <summary>
        /// Resolves the elected <see cref="ICommsBackend"/>'s signal quantity: which
        /// quantity <c>vessel.connection.SignalStrength</c> is under the comms model
        /// this install elected. Same late-bound install shape as
        /// <see cref="_actionGroupsBackend"/>; null before the addon wires it, which
        /// leaves the quantity unstated rather than guessed.
        /// </summary>
        private Func<SignalQuantity?>? _signalQuantity;

        /// <summary>Installs the resolver described on <see cref="_signalQuantity"/>.</summary>
        public void SetSignalQuantitySource(Func<SignalQuantity?> resolver)
        {
            _signalQuantity = resolver;
        }

        public KspHost(ReferenceIdRegistry<ManeuverNode> maneuverNodeIdRegistry)
        {
            _maneuverNodeIdRegistry = maneuverNodeIdRegistry;
            GameEvents.onGameSceneLoadRequested.Add(OnGameSceneLoadRequested);
            GameEvents.onFlightReady.Add(OnFlightReady);
            GameEvents.onVesselChange.Add(OnVesselChange);
            GameEvents.onVesselsUndocking.Add(OnCameApart);
            GameEvents.onPartDeCoupleNewVesselComplete.Add(OnCameApart);
            GameEvents.onGameStateLoad.Add(OnGameStateLoad);
            GameEvents.OnTechnologyResearched.Add(OnPartAvailabilityChanged);
            GameEvents.OnPartPurchased.Add(OnPartAvailabilityChanged);
            HookCareerEvents(add: true);

            // The active-vessel seam's own hooks. Subscribed here rather than from a
            // scene-scoped ScenarioModule because an EVA egress can land while a
            // scene module is being torn down, and this host's lifetime is the
            // process (GonogoAddon is DontDestroyOnLoad).
            ActiveVesselScope.Hook();
        }

        /// <summary>Unsubscribes from every <see cref="GameEvents"/> hook. Call from <see cref="GonogoAddon"/>'s teardown - GameEvents are static/global, so a leaked subscription would outlive this instance.</summary>
        public void Unhook()
        {
            GameEvents.onGameSceneLoadRequested.Remove(OnGameSceneLoadRequested);
            GameEvents.onFlightReady.Remove(OnFlightReady);
            GameEvents.onVesselChange.Remove(OnVesselChange);
            GameEvents.onVesselsUndocking.Remove(OnCameApart);
            GameEvents.onPartDeCoupleNewVesselComplete.Remove(OnCameApart);
            GameEvents.onGameStateLoad.Remove(OnGameStateLoad);
            GameEvents.OnTechnologyResearched.Remove(OnPartAvailabilityChanged);
            GameEvents.OnPartPurchased.Remove(OnPartAvailabilityChanged);
            HookCareerEvents(add: false);
            ActiveVesselScope.Unhook();
        }

        /*
         * The career group is kept between samples while none of these has fired, so
         * a contract, a balance, a strategy, a tech node or a building that moves is
         * read again on the next sample, and anything that moves without one of them
         * is read within ReusedGroup.MaxAgeSeconds.
         */
        private static int _careerEpoch;
        private static readonly ReusedGroup<Dictionary<string, object?>> CareerKept = new ReusedGroup<Dictionary<string, object?>>();

        private static void CareerMoved() => System.Threading.Interlocked.Increment(ref _careerEpoch);

        private void OnCareerFunds(double value, TransactionReasons reason) => CareerMoved();
        private void OnCareerFloat(float value, TransactionReasons reason) => CareerMoved();
        private void OnCareerContract(Contract contract) => CareerMoved();
        private void OnCareerParameter(Contract contract, ContractParameter parameter) => CareerMoved();
        private void OnCareerVoid() => CareerMoved();
        private void OnCareerFacility(Upgradeables.UpgradeableFacility facility, int level)
        {
            CareerMoved();
            KspVesselActuator.EnsurePatchedConicsSolver();
        }
        private void OnCareerScene(GameScenes scene) => CareerMoved();

        private void HookCareerEvents(bool add)
        {
            void On<T>(EventData<T> evt, EventData<T>.OnEvent handler)
            {
                if (add) evt.Add(handler); else evt.Remove(handler);
            }
            void On2<T, U>(EventData<T, U> evt, EventData<T, U>.OnEvent handler)
            {
                if (add) evt.Add(handler); else evt.Remove(handler);
            }
            void OnVoid(EventVoid evt, EventVoid.OnEvent handler)
            {
                if (add) evt.Add(handler); else evt.Remove(handler);
            }

            On2(GameEvents.OnFundsChanged, OnCareerFunds);
            On2(GameEvents.OnReputationChanged, OnCareerFloat);
            On2(GameEvents.OnScienceChanged, OnCareerFloat);
            On(GameEvents.Contract.onAccepted, OnCareerContract);
            On(GameEvents.Contract.onDeclined, OnCareerContract);
            On(GameEvents.Contract.onCompleted, OnCareerContract);
            On(GameEvents.Contract.onFailed, OnCareerContract);
            On(GameEvents.Contract.onCancelled, OnCareerContract);
            On(GameEvents.Contract.onOffered, OnCareerContract);
            On(GameEvents.Contract.onFinished, OnCareerContract);
            On2(GameEvents.Contract.onParameterChange, OnCareerParameter);
            OnVoid(GameEvents.Contract.onContractsLoaded, OnCareerVoid);
            OnVoid(GameEvents.Contract.onContractsListChanged, OnCareerVoid);
            On2(GameEvents.OnKSCFacilityUpgraded, OnCareerFacility);
            OnVoid(GameEvents.onGUIAdministrationFacilitySpawn, OnCareerVoid);
            OnVoid(GameEvents.onGUIAdministrationFacilityDespawn, OnCareerVoid);
            On(GameEvents.onGameSceneLoadRequested, OnCareerScene);
        }

        /// <summary>
        /// Current UT, or a throw when there is none to read.
        ///
        /// <see cref="Planetarium.GetUniversalTime"/> already falls back to
        /// <c>HighLogic.CurrentGame.UniversalTime</c> when
        /// <c>Planetarium.fetch</c> is null (decompiled and confirmed), and
        /// that fallback path itself touches <c>HighLogic.CurrentGame</c>,
        /// which is null before any save is loaded. There is no UT in that
        /// state, and the refusal propagates rather than being turned into
        /// one: 0 is a real instant, and
        /// <c>ChannelEngine.ProcessTick</c> reads a tick below the clock as a
        /// backward jump and resets the whole timeline for it.
        ///
        /// Every caller is already guarded and skips the work it was about to
        /// do: the addon's FixedUpdate drops the sample, <see cref="Sample"/>
        /// is only reached through it, and <c>Emit</c> drops the lifecycle
        /// event. <c>Recorder</c>'s constructor is the one caller that cannot
        /// refuse, and it says so at its own call site.
        /// </summary>
        public double NowUt() => Planetarium.GetUniversalTime();

        /// <summary>
        /// Main-thread: whether this sample builds a skippable group (see
        /// <see cref="SnapshotGroups"/>), asked of the engine; every group when unset.
        /// </summary>
        public static Func<string, bool>? GroupGate { get; set; }

        /// <summary>Main-thread: whether this sample builds every group afresh (see <c>ChannelEngine.IsFullSample</c>); always when unset, so nothing is kept.</summary>
        public static Func<bool>? FullSampleGate { get; set; }

        /// <summary>Main-thread: tells the engine a group was handed on from an earlier sample (see <c>ChannelEngine.NoteGroupReused</c>).</summary>
        public static Action<string>? GroupReused { get; set; }

        private static bool Samples(string group) => GroupGate?.Invoke(group) ?? true;

        /// <summary>
        /// Primitives-only snapshot of every celestial body FlightGlobals
        /// currently knows about. Returns an empty snapshot (no "bodies" key)
        /// when nothing is loaded yet (main menu) rather than throwing -
        /// see the class doc comment for the <c>FlightGlobals.fetch</c> guard.
        /// </summary>
        public KspSnapshot Sample()
        {
            SolarFlow.Close();
            var ut = NowUt();
            var values = new Dictionary<string, object?>();

            try
            {
                var globals = FlightGlobals.fetch != null;
                var scene = HighLogic.LoadedScene;
                var inAGame = HighLogic.CurrentGame != null
                    && (scene == GameScenes.FLIGHT || scene == GameScenes.SPACECENTER || scene == GameScenes.TRACKSTATION || scene == GameScenes.EDITOR);
                // The bodies are there in every scene of a loaded game, the roster wherever the vessel list stands, and the active vessel in flight alone.
                var readsTheSystem = globals && inAGame && VesselListWatch.Shared.Stands(
                    scene.ToString(),
                    HighLogic.LoadedSceneIsFlight,
                    FlightGlobals.ready,
                    FlightGlobals.Vessels != null ? FlightGlobals.Vessels.Count : 0,
                    HighLogic.CurrentGame?.flightState?.protoVessels?.Count,
                    VesselListWatch.RealNow());
                /* The bodies are loaded with the game and no scene empties them, so they do not wait for the vessel list to stand, which in an editor can be for as long as it is open. */
                if (SystemCapture.ReadsTheBodies(globals, inAGame))
                {
                    var bodies = FlightGlobals.Bodies;
                    if (bodies != null && bodies.Count > 0)
                    {
                        var list = new List<object?>(bodies.Count);
                        foreach (var body in bodies)
                        {
                            if (body == null)
                            {
                                continue;
                            }
                            using (SampleTiming.Part("bodies"))
                            {
                                list.Add(BuildBodyEntry(body));
                            }
                        }
                        values["bodies"] = list;
                        values["solarLuminosity"] = PhysicsGlobals.SolarLuminosity;
                        values["spaceTemperature"] = PhysicsGlobals.SpaceTemperature;
                    }
                }

                if (readsTheSystem)
                {
                    // Only the active vessel - stations/replay consume a
                    // single "the ship we're flying" snapshot, not a fleet
                    // roster. Omitted entirely (no "vessel" key at all) at
                    // the main menu / between-flights rather than a null
                    // sentinel, matching the "bodies" convention above.
                    var activeVessel = SystemCapture.ReadsTheActiveVessel(globals, FlightGlobals.ready) ? ActiveVesselScope.Current : null;
                    if (activeVessel == null
                        && SystemCapture.ReadsTheActiveVessel(globals, FlightGlobals.ready)
                        && ActiveVesselScope.DestroyedActiveId is string destroyedActive)
                    {
                        values[VesselViewProvider.DestroyedActiveVesselKey] = destroyedActive;
                    }
                    if (activeVessel != null)
                    {
                        // Closest approach comes from the elected propagation
                        // provider (stock Kepler by default; an n-body provider when
                        // elected), sampled on this main thread at the current UT.
                        // Null when there's no target / no encounter -- stamped onto
                        // vessel.target below.
                        var target = CraftTarget.OfFlown(FlightGlobals.fetch.VesselTarget, ActiveVesselScope.Focused, SavedTarget);
                        ClosestApproach? closestApproach;
                        using (SampleTiming.Part("closestApproach"))
                        {
                            closestApproach = SolveClosestApproach(_propagation?.Invoke(), activeVessel, OrbitOf(activeVessel), target, ut);
                        }
                        var vesselEntry = BuildVesselEntry(activeVessel, ActiveVesselScope.Focused ?? activeVessel, ActiveActionGroups, _maneuverPlanSource?.Invoke(), new FlownTarget(target, closestApproach), _thrustObserver, _signalQuantity?.Invoke(), ut, _airForces, _flownCommsSettle, Samples(SnapshotGroups.Topology));
                        TryBuildGroup(vesselEntry, "light", () => SolveLight(activeVessel, ut));
                        values["vessel"] = vesselEntry;

                        // Science + parts/power/robotics capture-adds (this
                        // session) - both require an active vessel to have
                        // any parts to walk, so they're gated here alongside
                        // "vessel" itself rather than sampled unconditionally
                        // like "career" below. TryBuildGroup gives each its
                        // own try/catch-and-omit, same "one group's failure
                        // doesn't take out another" discipline as every
                        // vessel.* group above.
                        TryBuildGroup(values, "science", () => BuildScience(activeVessel));
                        TryBuildGroup(values, "parts", () => BuildParts(activeVessel));
                        AttachChargeRate(values, vesselEntry, activeVessel, ut);

                        // target.available -- everything the active vessel
                        // could target right now (generic ITargetable
                        // enumeration -- vessels, bodies, in-range docking
                        // ports). Active-vessel-scoped: distance,
                        // self-exclusion and isCurrent all need it. Its own
                        // TryBuildGroup so an enumeration hiccup can't take out
                        // the vessel/parts groups.
                        TryBuildGroup(values, "targetAvailable", () => BuildTargetAvailable(activeVessel, target));
                    }

                    // M3 R3 capture-add: the FULL known-vessel roster (not
                    // just the active one) -- trackingStation.catalog's raw source, for
                    // TargetPicker-style widgets. Same "omit the key entirely
                    // rather than emit an empty list when there's truly
                    // nothing yet" convention as "bodies" above; an empty
                    // FlightGlobals.Vessels (e.g. a save with nothing
                    // launched yet) still legitimately reports an EMPTY list
                    // here, never omits the key, since FlightGlobals itself
                    // is ready.
                    var allVessels = FlightGlobals.Vessels;
                    if (allVessels != null)
                    {
                        using var rosterTiming = SampleTiming.Part("roster");
                        var roster = new List<object?>(allVessels.Count);
                        foreach (var candidate in allVessels)
                        {
                            if (candidate == null || candidate.state == Vessel.State.DEAD || BoardedVessels.Boarded(candidate.id.ToString(), Planetarium.GetUniversalTime()) || !OrbitKnowledge.Known(DiscoveryLevelOf(candidate)))
                            {
                                continue;
                            }
                            roster.Add(BuildVesselRosterEntry(candidate));
                        }
                        values["vessels"] = roster;
                    }

                    /*
                     * Every kerbal currently outside a craft, and the state of
                     * the suit they are outside in (eva.crew).
                     *
                     * A separate walk rather than a group on the vessel entry,
                     * because while the craft a kerbal left is loaded the vessel
                     * entry is that craft: ActiveVesselScope reports the parent,
                     * so a kerbal outside belongs to no vessel entry at all. It
                     * also covers several kerbals outside at once, which the
                     * active-vessel resolution cannot see past the one KSP is
                     * flying. Loaded kerbals, those within physics range of the
                     * vessel in focus, are listed with their suit state; the
                     * rest follow in evaCrewUnloaded with no suit state.
                     *
                     * An empty list is published rather than the key omitted:
                     * "nobody is outside" is a real answer, and the mapper
                     * distinguishes it from a recording made before the channel
                     * existed, which has no key at all.
                     */
                    if (FlightGlobals.ready)
                    {
                        using var evaTiming = SampleTiming.Part("eva");
                        // A suit's state is read off a loaded kerbal, and none is loaded outside a flight.
                        var eva = new List<object?>();
                        var evaUnloaded = new List<object?>();
                        if (allVessels != null)
                        {
                            foreach (var candidate in allVessels)
                            {
                                if (candidate == null || candidate.vesselType != VesselType.EVA || candidate.state == Vessel.State.DEAD)
                                {
                                    continue;
                                }
                                if (!candidate.loaded)
                                {
                                    evaUnloaded.Add(BuildEvaUnloadedEntry(candidate));
                                    continue;
                                }
                                var entry = BuildEvaKerbalEntry(candidate);
                                if (entry != null)
                                {
                                    eva.Add(entry);
                                }
                            }
                        }
                        values["evaCrew"] = eva;
                        values[VesselViewProvider.EvaUnloadedKey] = evaUnloaded;
                    }

                    // Every planted flag in the save, empty when there is none. A flag is a vessel
                    // the save holds in every scene, so it is read from the protovessel when unloaded.
                    if (SystemCapture.ReadsPlantedFlags(readsTheSystem) && allVessels != null)
                    {
                        var sites = new List<object?>();
                        foreach (var candidate in allVessels)
                        {
                            if (candidate != null && candidate.vesselType == VesselType.Flag && candidate.state != Vessel.State.DEAD)
                            {
                                sites.Add(BuildSurfaceSiteEntry(candidate));
                            }
                        }
                        values["surfaceSites"] = sites;
                    }
                }

                // Time-warp/pause (G-5) is global game state, not tied to a
                // vessel or even FlightGlobals readiness - guarded in its own
                // try so a TimeWarp/FlightDriver hiccup can't take out
                // bodies/vessel above.
                try
                {
                    using var timeTiming = SampleTiming.Part("time");
                    values["time"] = BuildTime();
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("time snapshot build failed, omitting", ex);
                }

                // Career/KSC state (funds/reputation/science, facility
                // levels+costs, contracts, strategies, unlocked tech) is
                // ALSO global game state, not tied to FlightGlobals/a scene -
                // same "own try so a hiccup here can't take out bodies/
                // vessel" reasoning as "time" above. BuildCareer itself
                // returns null (the key is omitted entirely, never a
                // fabricated empty group) whenever the active save isn't
                // career mode - see its own doc comment.
                try
                {
                    using var careerTiming = SampleTiming.Part("career");
                    var career = Samples(SnapshotGroups.Career) ? CareerBuiltOrKept(ut) : null;
                    if (career != null)
                    {
                        values["career"] = career;
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("career snapshot build failed, omitting", ex);
                }

                // Whole-career R&D archive - global ground-side truth like
                // "career" above, so it's captured here rather than inside
                // the FlightGlobals/active-vessel block. Deliberately a
                // TOP-LEVEL "scienceArchive" key rather than nested under
                // "science": that group is entirely omitted with no active
                // vessel (see BuildScience's own guard above), but the
                // archive must stream at the Space Center with nothing
                // flying. BuildScienceArchive itself returns null when
                // ResearchAndDevelopment.Instance is null (Sandbox has no
                // archive to walk).
                TryBuildGroup(values, "scienceArchive", () => HomeNewsFeed.ScienceArchive(BuildScienceArchive(), ut));

                // Breaking Ground's deployed bases are every surface base in the
                // save, wherever they are and whatever is flying, so like the
                // archive they are captured in every game scene rather than with
                // the active vessel.
                TryBuildGroup(values, "deployedScience", () => BuildDeployedScience());

                // Game mode (SANDBOX / CAREER / SCIENCE_SANDBOX / ...) is a
                // ground-side game-global fact, captured in ALL modes - unlike
                // BuildCareer above, which returns null outside CAREER. A
                // sandbox/science save still needs widgets (SpaceCenterStatus,
                // TechTree, ...) to know which mode it is, and career.status
                // can't carry it (it's null in those modes). Own try so a
                // HighLogic hiccup can't take out the rest. The key is omitted
                // entirely when no game is loaded (main menu) - the provider
                // maps that to a null payload, "no data yet."
                try
                {
                    using var gameModeTiming = SampleTiming.Part("gameMode");
                    var gameMode = BuildGameMode();
                    if (gameMode != null)
                    {
                        values["gameMode"] = gameMode;
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("game-mode snapshot build failed, omitting", ex);
                }

                // Installed-DLC capability (game.dlc) is a ground-side,
                // scene-independent game fact - which expansions the install
                // has, NOT vessel/scene state - so it's captured
                // unconditionally here (no FlightGlobals gate), in its own try
                // so an ExpansionsLoader hiccup can't take out the groups
                // above. This is the Meta.Dlc path a widget uses to tell "no
                // DLC" apart from "DLC present, nothing deployed yet."
                try
                {
                    using var dlcTiming = SampleTiming.Part("dlc");
                    values["dlc"] = BuildDlc();
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("dlc snapshot build failed, omitting", ex);
                }

                // The running Making History mission (missions.active) is a
                // game fact, not vessel state, so like dlc it is captured
                // without a flight gate. MissionCapture returns null, and the
                // group is omitted, when the expansion is absent or no mission
                // is loaded.
                try
                {
                    using var missionsTiming = SampleTiming.Part("missions");
                    var missions = HomeNewsFeed.Mission(MissionCapture.Build(), ut);
                    if (missions != null)
                    {
                        values["missions"] = missions;
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("missions snapshot build failed, omitting", ex);
                }

                // Revert-availability (ksp.revertAvailability) is a flight-scene
                // fact - whether the two stock "revert" actions are available
                // right now - so it's gated to the flight scene rather than
                // captured unconditionally: FlightDriver's static flags carry
                // stale values from the previous flight in other scenes, so
                // omitting the key outside flight is what lets the provider tell
                // "not in flight" apart from "in flight, revert unavailable."
                // Own try so a FlightDriver hiccup can't take out the groups
                // above.
                try
                {
                    if (HighLogic.LoadedScene == CareerGates.RevertScene)
                    {
                        values["revert"] = BuildRevertAvailability();
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("revert-availability snapshot build failed, omitting", ex);
                }

                // The vessels the game offers to switch to (ksp.switchableVessels)
                // and which one is active (ksp.activeVessel): identity only, read
                // with no link to any vessel, so it is captured with the flight
                // scene and no active-vessel group. The active one is the craft
                // gonogo reports, the same every vessel.* reading is about, so a
                // kerbal on EVA names the craft they left; the list leaves out
                // the game's own.
                try
                {
                    // KSP's own active craft is the one the list leaves out, so this is the game's answer and not a reported vessel.
                    var flown = FlightGlobals.ActiveVessel;
                    if (HighLogic.LoadedScene == CareerGates.RevertScene && flown != null)
                    {
                        values["switchable"] = BuildSwitchableVessels(flown);
                        var reported = ActiveVesselScope.Current;
                        if (reported != null)
                        {
                            var named = BuildActiveVessel(reported);
                            var cameApartFrom = _breakaways.CameApartFrom(reported.id.ToString());
                            if (cameApartFrom != null)
                            {
                                named[SystemViewProvider.CameApartFromKey] = cameApartFrom;
                            }
                            values["activeVessel"] = named;
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("switchable-vessels snapshot build failed, omitting", ex);
                }

                // Current scene (spaceCenter.scene) is a global game fact -
                // resolvable in every scene, not tied to FlightGlobals - so it's
                // captured unconditionally here. The RAW GameScenes enum name is
                // passed through (not pre-mapped); SpaceCenterViewProvider.BuildScene
                // owns the fold to the six output strings, the same capture->provider
                // split as gameMode->CareerViewProvider. Own try so a HighLogic hiccup
                // can't take out the groups above.
                try
                {
                    using var sceneTiming = SampleTiming.Part("scene");
                    values["scene"] = BuildScene();
                    // Active launch site: the site currently selected in the
                    // editor (EditorLogic.launchSiteName). EditorLogic.fetch is
                    // null outside the editor, so this is null in flight / the
                    // space center: the provider passes it straight onto
                    // spaceCenter.scene.launchSite.
                    values["activeLaunchSite"] = BuildActiveLaunchSite();
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("scene snapshot build failed, omitting", ex);
                }

                // Launch sites (spaceCenter.launchSites) are the PSystemSetup
                // union - stock KSC pad + runway, Making History sites, and any
                // Kerbal Konstructs sites (KK registers into the same list via
                // AddLaunchSite, so no reflection/hard-link needed). Ground-side
                // facts, resolvable at the space center too, so captured
                // unconditionally (no FlightGlobals gate); BuildSpaceCenter omits
                // the key by returning null when PSystemSetup.Instance isn't ready
                // pre-load. Own try so a PSystemSetup hiccup can't take out the
                // groups above.
                try
                {
                    using var spaceCenterTiming = SampleTiming.Part("spaceCenter");
                    var spaceCenter = Samples(SnapshotGroups.SpaceCenter) ? BuildSpaceCenter() : null;
                    if (spaceCenter != null)
                    {
                        values["spaceCenter"] = spaceCenter;
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("space-center snapshot build failed, omitting", ex);
                }

                // Crew roster, saved ships and the buildable-part count share the
                // "spaceCenter" group but each has its own scene/career gating
                // (crew needs HighLogic.CurrentGame, saved ships + part count are
                // career-gated), so each is built and attached independently -
                // a null or failure in one never drops the others or launchSites.
                // The saved-ships disk walk is throttled to the keyframe cadence
                // inside its builder; the rest are in-memory reads.
                // The crew roster is read while signal delay is on whether or not
                // anyone is looking: a change has to be seen as it happens to be
                // held back for the news of it, and the crew count below is
                // corrected from it.
                List<object?>? crew = null;
                if (Samples(SnapshotGroups.SpaceCenter) || HomeNewsFeed.Delayed)
                {
                    try
                    {
                        using var crewTiming = SampleTiming.Part("spaceCenter.crewRoster");
                        crew = HomeNewsFeed.CrewRoster(BuildCrewRoster(ut), ut);
                    }
                    catch (Exception ex)
                    {
                        GonogoLog.WarnLimited("spaceCenter.crewRoster build failed, omitting", ex);
                    }
                }

                if (Samples(SnapshotGroups.SpaceCenter))
                {
                    AttachSpaceCenterGroup(values, "crewRoster", () => crew);
                    AttachSpaceCenterGroup(values, "astronautComplex", () => BuildAstronautComplex(ut));
                    AttachSpaceCenterGroup(values, "savedShips", () => BuildSavedShips(ut, _savedShipsWanted?.Invoke() ?? true, _launchHandlers?.Invoke()));
                    AttachSpaceCenterGroup(values, "partsAvailable", () => BuildPartsAvailable());
                    AttachSpaceCenterGroup(values, "contractTargets", BuildContractTargets);
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("Sample() failed, returning a degraded snapshot", ex);
            }

            return new KspSnapshot { Ut = ut, Values = values };
        }


        private static void AddLanePlan(Dictionary<string, object?> entry, Vessel vessel, StockManeuverPlanBackend? stockPlanner, double ut)
        {
            /* Marked first, so a read that throws leaves the plan unread rather than reported as no planner. */
            entry[VesselViewProvider.ManeuverPlanUnreadKey] = true;
            if (stockPlanner == null)
            {
                return;
            }
            TryBuildGroup(entry, "maneuverNodes", () =>
            {
                var plan = stockPlanner.PlanOf(vessel, ut);
                var nodes = BuildManeuverNodes(plan);
                if (plan != null)
                {
                    entry["maneuverPlanner"] = stockPlanner.ProviderId;
                }
                entry.Remove(VesselViewProvider.ManeuverPlanUnreadKey);
                return nodes;
            });
        }

        /// <summary>
        /// Primitives-only snapshot of <paramref name="vessel"/>, grouped by
        /// concern (identity/orbit/flight/attitude/resources/thermal/
        /// control/comms/misc). Each group is built independently and
        /// wrapped via <see cref="TryBuildGroup"/> so one group throwing
        /// (e.g. a resource lookup on a vessel mid-destruction) degrades
        /// only that group, not the whole vessel entry - matching this
        /// class's existing "never let Sample() throw" discipline.
        ///
        /// <para><paramref name="focused"/> is the vessel KSP is flying: where it is and how
        /// it moves (orbit, flight, attitude, surface, landing) is read off it, while
        /// everything else is the craft, <paramref name="vessel"/>. They differ while a
        /// kerbal is focused and the craft they left is loaded.</para>
        /// </summary>
        /// <summary>
        /// The vessel entry of a craft that is not the active one, for its lane:
        /// the same walk as the active craft's, with nothing that belongs to the
        /// active craft alone (its docking ports' approach, its navball, the signal
        /// quantity its own radio reports). Its target is its own, never the one the
        /// flown craft has, with the closest approach <paramref name="propagation"/>
        /// works out for the pair. Its action groups are read only when stock's
        /// are the ones in use, its planned burns only when stock's planner is
        /// (<paramref name="stockPlanner"/>, null otherwise), and its parts only when
        /// <paramref name="withParts"/>.
        /// </summary>
        internal static Dictionary<string, object?> BuildLaneVesselEntry(Vessel vessel, ThrustObserver thrustObserver, double ut, Func<IMeasuredAirForces?>? airForces, bool stockActionGroups, StockManeuverPlanBackend? stockPlanner, IPropagationProvider? propagation, bool withParts)
        {
            Func<IList<ActionGroupState>?>? actionGroups = null;
            if (stockActionGroups)
            {
                actionGroups = () => StockActionGroupsBackend.GroupsOf(vessel);
            }
            var entry = BuildVesselEntry(vessel, vessel, actionGroups, null, null, thrustObserver, null, ut, airForces, LaneCommsSettles.For(vessel.id), withParts);
            if (entry.TryGetValue("control", out var control) && control is Dictionary<string, object?> controls)
            {
                entry["control"] = CraftLaneControl.OfAnotherCraft(controls, vessel.loaded);
            }
            if (!vessel.loaded)
            {
                // What the game holds of a craft it has not loaded is its saved snapshot, so each parts-read group is read from that instead.
                TryBuildGroup(entry, "resources", () => BuildSavedResources(vessel));
                TryBuildGroup(entry, "crew", () => BuildSavedCrew(vessel));
                TryBuildGroup(entry, "misc", () => BuildSavedMisc(vessel));
                TryBuildGroup(entry, "attitude", () => BuildSavedAttitude(vessel));
                TryBuildGroup(entry, "thermal", () => BuildSavedThermal(vessel));
                TryBuildGroup(entry, "propulsion", () => BuildSavedPropulsion(vessel, thrustObserver, ut));
                TryBuildGroup(entry, "flight", () => BuildRailsFlight(vessel, ut));
                TryBuildGroup(entry, "inventories", () => BuildSavedInventories(vessel));
                TryBuildGroup(entry, "deltaV", () => StageFigures(vessel, ut));
                if (withParts)
                {
                    TryBuildGroup(entry, "topology", () => ProtoVesselTopology.Build(vessel.protoVessel));
                    entry[VesselPartsHold.FromSaveKey] = true;
                }
                PlaceOnRails(entry, vessel, ut);
            }
            TryBuildGroup(entry, "target", () => BuildLaneTarget(vessel, propagation, ut));
            AddLanePlan(entry, vessel, stockPlanner, ut);
            return entry;
        }

        private static Dictionary<string, object?>? BuildLaneTarget(Vessel vessel, IPropagationProvider? propagation, double ut)
        {
            var target = CraftTarget.OfAnother(vessel, SavedTarget);
            if (target == null)
            {
                return null;
            }
            var orbit = !vessel.loaded && AtRestOnRails(vessel) ? OrbitAtRest(vessel, ut) : OrbitOf(vessel);
            var approach = SolveClosestApproach(propagation, vessel, orbit, target, ut);
            return BuildTarget(vessel, target, approach, vessel.loaded ? null : StateOnRails(vessel, ut), null, ut);
        }

        /// <summary>The target a craft was saved with, by the game's own lookup. Null when it no longer exists or cannot be looked up.</summary>
        private static ITargetable? SavedTarget(ProtoTargetInfo saved)
        {
            try
            {
                return saved.FindTarget();
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("a craft's saved target could not be looked up, reading it as none", ex);
                return null;
            }
        }

        private static Orbit? OrbitOf(Vessel vessel) => vessel.orbitDriver != null ? vessel.orbitDriver.orbit : null;

        /// <summary>
        /// Where a craft or its target is in the scene, and its velocity about the
        /// body it orbits, both in the scene's axes.
        /// </summary>
        private readonly struct SceneState
        {
            public SceneState(Vector3d position, Vector3d velocity)
            {
                Position = position;
                Velocity = velocity;
            }

            public Vector3d Position { get; }

            public Vector3d Velocity { get; }
        }

        /// <summary>
        /// The state of a craft on rails from its orbit at <paramref name="ut"/>, or
        /// from its place on the ground. The object the game places for such a craft
        /// can be far from the scene's origin, where a position is good to kilometres
        /// only. Null with no orbit to read.
        /// </summary>
        private static SceneState? StateOnRails(Vessel vessel, double ut)
        {
            if (AtRestOnRails(vessel))
            {
                var place = vessel.GetWorldPos3D();
                return vessel.mainBody != null ? new SceneState(place, vessel.mainBody.getRFrmVel(place)) : (SceneState?)null;
            }
            return OnOrbit(OrbitOf(vessel), ut);
        }

        private static SceneState? OnOrbit(Orbit? orbit, double ut) =>
            orbit?.referenceBody == null
                ? (SceneState?)null
                : new SceneState(
                    orbit.referenceBody.position + orbit.getRelativePositionAtUT(ut).xzy,
                    orbit.getOrbitalVelocityAtUT(ut).xzy);

        /// <summary>The state of the target of a craft on rails, by the same reading as the craft's own.</summary>
        private static SceneState? StateOfTarget(ITargetable target, double ut)
        {
            if (target is CelestialBody body)
            {
                return new SceneState(body.position, body.orbit != null ? body.orbit.getOrbitalVelocityAtUT(ut).xzy : Vector3d.zero);
            }
            var owner = target.GetVessel();
            if (owner != null && !owner.loaded)
            {
                return StateOnRails(owner, ut);
            }
            var transform = target.GetTransform();
            return transform != null ? new SceneState(transform.position, target.GetObtVelocity()) : (SceneState?)null;
        }

        /// <summary>
        /// The situation of a craft on rails, and the orbit of one at rest on a
        /// surface. A moving craft's situation is worked out only while no craft is
        /// flown, since the game keeps it current in flight.
        /// </summary>
        private static void PlaceOnRails(Dictionary<string, object?> entry, Vessel vessel, double ut)
        {
            var identity = entry.TryGetValue("identity", out var group) ? group as Dictionary<string, object?> : null;
            if (AtRestOnRails(vessel))
            {
                TryBuildGroup(entry, "orbit", () => BuildOrbit(OrbitAtRest(vessel, ut)));
                if (identity != null)
                {
                    identity["situation"] = vessel.protoVessel.situation.ToString();
                }
                return;
            }
            if (identity != null && !FlightGlobals.ready && RailsSituationOf(vessel) is string situation)
            {
                identity["situation"] = situation;
            }
        }

        private static string? RailsSituationOf(Vessel vessel)
        {
            var orbit = vessel.orbitDriver != null ? vessel.orbitDriver.orbit : null;
            var body = orbit?.referenceBody;
            return body == null
                ? null
                : RailsSituation.Of(orbit!.eccentricity, orbit.ApR, orbit.PeA, vessel.altitude, body.sphereOfInfluence, body.atmosphere ? body.atmosphereDepth : 0.0);
        }

        /// <summary>
        /// Whether a craft on rails is standing on a surface, by the situation its
        /// saved snapshot holds: the game does not keep <c>Vessel.situation</c>
        /// current for a craft it has not loaded, and a craft at rest keeps the
        /// situation it was saved with.
        /// </summary>
        private static bool AtRestOnRails(Vessel vessel)
        {
            var saved = vessel.protoVessel?.situation;
            return saved == Vessel.Situations.LANDED
                || saved == Vessel.Situations.SPLASHED
                || saved == Vessel.Situations.PRELAUNCH;
        }

        /// <summary>
        /// The orbit of a craft standing on a surface, as the game works it out for
        /// a loaded one (<c>OrbitDriver</c>'s tracking): from its position and the
        /// velocity the body's turning gives that position. The orbit a craft is
        /// saved with is not kept for a craft at rest.
        /// </summary>
        private static Orbit? OrbitAtRest(Vessel vessel, double ut)
        {
            var body = vessel.mainBody;
            if (body == null)
            {
                return null;
            }
            var position = (vessel.GetWorldPos3D() - body.position).xzy;
            var velocity = body.rotates ? Vector3d.Cross(body.zUpAngularVelocity, -position) : Vector3d.zero;
            var orbit = new Orbit();
            orbit.UpdateFromStateVectors(position, velocity, body, ut);
            return orbit;
        }

        /// <summary>
        /// The flight group of a craft on rails. The game does not keep a craft's
        /// speed fields current while it is not loaded, so the speeds are worked out
        /// the way the game works them out for a loaded craft, from what it does
        /// keep: the orbit at <paramref name="ut"/> for the velocity
        /// (<c>obt_velocity</c>), less the body's rotation at the craft's position
        /// for the surface velocity (<c>mainBody.getRFrmVel</c>). A landed craft
        /// moves with the surface, so its surface and vertical speed are zero and
        /// its orbital speed is the surface's own. Free fall weighs nothing; a
        /// landed craft feels gravity less the surface's turning. The game's air
        /// figures for such a craft are left from when it was last loaded, so those
        /// are worked out too, by the game's own sums (see <see cref="AddRailsAir"/>).
        /// The remaining fields are the game's own.
        /// </summary>
        private static Dictionary<string, object?>? BuildRailsFlight(Vessel vessel, double ut)
        {
            var body = vessel.mainBody;
            if (body == null)
            {
                return null;
            }
            var flight = BuildFlight(vessel);
            double orbital;
            double surface;
            double vertical;
            double gForce;
            if (vessel.LandedOrSplashed || AtRestOnRails(vessel))
            {
                var fromCentre = vessel.GetWorldPos3D() - body.position;
                var surfaceVelocity = body.getRFrmVel(vessel.GetWorldPos3D());
                orbital = surfaceVelocity.magnitude;
                surface = 0.0;
                vertical = 0.0;
                var r = fromCentre.magnitude;
                var gravity = -fromCentre.normalized * (body.gravParameter / (r * r));
                var turning = Vector3d.Cross(body.angularVelocity, surfaceVelocity);
                gForce = (turning - gravity).magnitude / PhysicsGlobals.GravitationalAcceleration;
            }
            else
            {
                var orbit = vessel.orbitDriver != null ? vessel.orbitDriver.orbit : null;
                if (orbit == null)
                {
                    return null;
                }
                var position = orbit.getRelativePositionAtUT(ut).xzy;
                var velocity = orbit.getOrbitalVelocityAtUT(ut).xzy;
                orbital = velocity.magnitude;
                surface = (velocity - Vector3d.Cross(body.angularVelocity, position)).magnitude;
                vertical = Vector3d.Dot(velocity, position.normalized);
                gForce = 0.0;
            }
            flight["orbitalSpeed"] = orbital;
            flight["surfaceSpeed"] = surface;
            flight["verticalSpeed"] = vertical;
            flight["gForce"] = gForce;
            AddRailsAir(flight, vessel, body, surface);
            return flight;
        }

        /// <summary>
        /// The air at the craft's altitude and what moving through it at
        /// <paramref name="surfaceSpeed"/> does, by the sums and constants
        /// <c>FlightIntegrator</c> uses for a loaded craft. Out of the atmosphere
        /// there is no pressure, and the temperature is the game's one for space. The
        /// external temperature is the air's own: the hotter shock ahead of a fast
        /// craft is not worked out, since the game heats no craft it has not loaded.
        /// </summary>
        private static void AddRailsAir(Dictionary<string, object?> flight, Vessel vessel, CelestialBody body, double surfaceSpeed)
        {
            var density = 0.0;
            var mach = 0.0;
            var atmospheric = PhysicsGlobals.SpaceTemperature;
            if (body.atmosphere && vessel.altitude < body.atmosphereDepth)
            {
                /* The overload of GetFullTemperature that takes a position gives the sun's whole distance as its direction, so the game's sums are called as FlightIntegrator calls them. */
                var position = vessel.GetWorldPos3D();
                var sun = Planetarium.fetch.Sun;
                var toSun = RailsAir.ToSun(ScaledSpace.LocalToScaledSpace(position), sun.scaledBody.transform.position);
                var up = FlightGlobals.getUpAxis(body, position);
                body.GetAtmoThermalStats(false, sun, toSun, Vector3d.Dot(toSun, up), up, vessel.altitude, out var sunAndLatitudeOffset, out _, out _);
                atmospheric = body.GetFullTemperature(vessel.altitude, sunAndLatitudeOffset);
                var pressure = body.GetPressure(vessel.altitude);
                density = body.GetDensity(pressure, atmospheric);
                mach = RailsAir.Mach(surfaceSpeed, body.GetSpeedOfSound(pressure, density));
            }
            flight["dynamicPressure"] = RailsAir.DynamicPressureKPa(density, surfaceSpeed);
            flight["mach"] = mach;
            flight["atmDensity"] = density;
            flight["atmosphericTemperature"] = atmospheric;
            flight["externalTemperature"] = atmospheric;
        }

        /// <summary>
        /// The crew group of a craft on rails, from its saved snapshot: who is
        /// aboard, in which part, and what each is carrying. Whether moving a
        /// kerbal would leave the craft with no control is not given, since that
        /// is worked out from the loaded craft's parts.
        /// </summary>
        private static Dictionary<string, object?>? BuildSavedCrew(Vessel vessel)
        {
            var proto = vessel.protoVessel;
            if (proto?.protoPartSnapshots == null)
            {
                return null;
            }
            var capacity = 0;
            var members = new List<object?>();
            foreach (var pps in proto.protoPartSnapshots)
            {
                if (pps == null)
                {
                    continue;
                }
                capacity += pps.partInfo?.partPrefab != null ? ProtoVesselTopology.SeatCapacity(pps, pps.partInfo.partPrefab) : 0;
                if (pps.protoModuleCrew == null)
                {
                    continue;
                }
                foreach (var member in pps.protoModuleCrew)
                {
                    if (member == null)
                    {
                        continue;
                    }
                    var row = new Dictionary<string, object?>
                    {
                        ["name"] = member.name,
                        ["trait"] = member.trait,
                        ["experienceLevel"] = member.experienceLevel,
                        ["type"] = member.type.ToString(),
                        ["rosterStatus"] = member.rosterStatus.ToString(),
                        ["partId"] = pps.flightID.ToString(),
                        ["partTitle"] = GameWords.PartTitle(pps.partInfo) ?? "",
                    };
                    AddInventoryFields(row, member.KerbalInventoryModule);
                    members.Add(row);
                }
            }
            return new Dictionary<string, object?>
            {
                ["capacity"] = capacity,
                ["members"] = members,
            };
        }

        /// <summary>The structure group of a craft on rails: its saved stage, part count and crew count.</summary>
        private static Dictionary<string, object?>? BuildSavedMisc(Vessel vessel)
        {
            var proto = vessel.protoVessel;
            if (proto?.protoPartSnapshots == null)
            {
                return null;
            }
            var crew = 0;
            foreach (var pps in proto.protoPartSnapshots)
            {
                crew += pps?.protoModuleCrew?.Count ?? 0;
            }
            return new Dictionary<string, object?>
            {
                ["crewCount"] = crew,
                ["currentStage"] = proto.stage,
                ["partCount"] = proto.protoPartSnapshots.Count,
            };
        }

        /// <summary>
        /// The attitude group of a craft on rails. Such a craft keeps the
        /// orientation it was saved with relative to the body it orbits, which is
        /// how the game itself places it, so its control part's attitude is that
        /// saved rotation turned by the part's own saved rotation, measured in the
        /// same surface frame as a loaded craft's. Both frames are anchored at the
        /// craft's position, since its parts have no positions of their own on rails.
        /// </summary>
        private static Dictionary<string, object?>? BuildSavedAttitude(Vessel vessel)
        {
            var proto = vessel.protoVessel;
            var body = vessel.mainBody;
            if (proto == null || body == null || body.bodyTransform == null)
            {
                return null;
            }
            var craftRotation = body.bodyTransform.rotation * proto.rotation;
            var control = proto.protoPartSnapshots?.Find(pps => pps != null && pps.flightID == proto.refTransform);
            var referenceRotation = control != null ? craftRotation * control.rotation : craftRotation;
            var attitude = SurfaceAttitude(body, vessel.GetWorldPos3D(), referenceRotation);
            return new Dictionary<string, object?>
            {
                ["pitch"] = attitude.pitch,
                ["heading"] = attitude.heading,
                ["roll"] = attitude.roll,
                ["pitchRootFrame"] = attitude.pitch,
                ["headingRootFrame"] = attitude.heading,
                ["rollRootFrame"] = attitude.roll,
                ["sceneTurnsBelow"] = (double)body.inverseRotThresholdAltitude,
            };
        }

        /// <summary>
        /// The thermal group of a craft on rails, from each part's saved temperatures
        /// against its prefab's limits. The game does not warm or cool a craft it has
        /// not loaded, so the saved ones stand. A heat shield's flux is not saved, so
        /// it is left out and reads as unknown, never as none.
        /// </summary>
        private static Dictionary<string, object?>? BuildSavedThermal(Vessel vessel)
        {
            var parts = vessel.protoVessel?.protoPartSnapshots;
            if (parts == null || parts.Count == 0)
            {
                return null;
            }
            const double EngineOverheatRatio = 0.9;
            var maxInternalRatio = double.NegativeInfinity;
            var maxSkinRatio = double.NegativeInfinity;
            ProtoPartSnapshot? hottest = null;
            ProtoPartSnapshot? hottestShield = null;
            ProtoPartSnapshot? hottestEngine = null;
            var hottestEngineRatio = double.NegativeInfinity;
            var anyEnginesOverheating = false;
            var hasAnyEngine = false;
            foreach (var pps in parts)
            {
                var prefab = pps?.partInfo?.partPrefab;
                if (prefab == null)
                {
                    continue;
                }
                if (prefab.skinMaxTemp > 0 && pps!.skinTemperature > 0)
                {
                    maxSkinRatio = Math.Max(maxSkinRatio, pps.skinTemperature / prefab.skinMaxTemp);
                }
                if ((hottestShield == null || pps!.temperature > hottestShield.temperature) && prefab.FindModuleImplementing<ModuleAblator>() != null)
                {
                    hottestShield = pps;
                }
                if (prefab.maxTemp <= 0)
                {
                    continue;
                }
                var ratio = pps!.temperature / prefab.maxTemp;
                if (ratio > maxInternalRatio)
                {
                    maxInternalRatio = ratio;
                    hottest = pps;
                }
                if (prefab.FindModuleImplementing<ModuleEngines>() == null)
                {
                    continue;
                }
                hasAnyEngine = true;
                anyEnginesOverheating |= ratio >= EngineOverheatRatio;
                if (ratio > hottestEngineRatio)
                {
                    hottestEngineRatio = ratio;
                    hottestEngine = pps;
                }
            }
            var result = new Dictionary<string, object?>
            {
                ["maxSkinTempRatio"] = double.IsNegativeInfinity(maxSkinRatio) ? (double?)null : maxSkinRatio,
                ["maxInternalTempRatio"] = double.IsNegativeInfinity(maxInternalRatio) ? (double?)null : maxInternalRatio,
            };
            if (hottest != null)
            {
                result["hottestPartInternalTemp"] = hottest.temperature;
                result["hottestPartMaxTemp"] = hottest.partInfo.partPrefab.maxTemp;
                result["hottestPartSkinTemp"] = hottest.skinTemperature > 0 ? hottest.skinTemperature : (double?)null;
                result["hottestPartSkinMaxTemp"] = hottest.partInfo.partPrefab.skinMaxTemp;
                result["hottestPartName"] = GameWords.PartTitle(hottest.partInfo) ?? hottest.partName;
                result["hottestPartId"] = hottest.flightID != 0 ? hottest.flightID.ToString() : null;
            }
            if (hottestShield != null)
            {
                result["heatShieldTemp"] = hottestShield.temperature;
            }
            if (hottestEngine != null)
            {
                result["hottestEngineTemp"] = hottestEngine.temperature;
                result["hottestEngineMaxTemp"] = hottestEngine.partInfo.partPrefab.maxTemp;
                result["hottestEngineTempRatio"] = hottestEngineRatio;
            }
            if (hasAnyEngine)
            {
                result["anyEnginesOverheating"] = anyEnginesOverheating;
            }
            return result;
        }

        /// <summary>
        /// The propulsion group of a craft on rails: its saved masses, no thrust and
        /// no mass flow, since the game runs no engine of a craft it has not loaded,
        /// and what the engines it was left with lit could give.
        /// The thrust history is not moved by it, since an engine that was firing
        /// when the craft went on rails has not been seen to stop.
        /// </summary>
        private static Dictionary<string, object?>? BuildSavedPropulsion(Vessel vessel, ThrustObserver thrustObserver, double ut)
        {
            var parts = vessel.protoVessel?.protoPartSnapshots;
            if (parts == null)
            {
                return null;
            }
            var dryMass = 0.0;
            var resourceMass = 0.0;
            foreach (var pps in parts)
            {
                if (pps == null)
                {
                    continue;
                }
                dryMass += pps.mass;
                if (pps.resources == null)
                {
                    continue;
                }
                foreach (var res in pps.resources)
                {
                    if (res?.definition != null)
                    {
                        resourceMass += res.amount * res.definition.density;
                    }
                }
            }
            thrustObserver.Observe(vessel.id.ToString(), ut, 0.0, measurable: false);
            var availableThrust = SavedPartRules.AvailableThrust(SavedEngines(parts));
            return new Dictionary<string, object?>
            {
                ["totalMass"] = dryMass + resourceMass,
                ["dryMass"] = dryMass,
                ["currentThrust"] = 0.0,
                ["availableThrust"] = availableThrust ?? 0.0,
                ["availableThrustKnown"] = availableThrust.HasValue,
                ["thrustStartedUt"] = thrustObserver.ThrustStartedUt,
                ["lastThrustEndUt"] = thrustObserver.LastThrustEndUt,
                ["massFlow"] = 0.0,
            };
        }

        /// <summary>
        /// Every engine the craft was saved with. An engine's thrust is its prefab's
        /// unless something on the part changes it as it loads: a part upgrade, or a
        /// module that is not the game's own.
        /// </summary>
        private static IEnumerable<SavedPartRules.SavedEngine> SavedEngines(List<ProtoPartSnapshot> parts)
        {
            foreach (var pps in parts)
            {
                if (pps == null)
                {
                    continue;
                }
                foreach (var (saved, built) in ProtoVesselTopology.ModulesOf(pps))
                {
                    if (built is ModuleEngines engine)
                    {
                        yield return new SavedPartRules.SavedEngine(
                            PartModuleStates.Flag(saved.moduleValues, "EngineIgnited") == true,
                            PartModuleStates.Flag(saved.moduleValues, "flameout") == true,
                            engine.maxThrust,
                            KeepsPrefabValues(pps.partInfo.partPrefab));
                    }
                }
            }
        }

        private static bool KeepsPrefabValues(Part prefab)
        {
            foreach (PartModule module in prefab.Modules)
            {
                if (module != null && (module.GetType().Assembly != typeof(PartModule).Assembly || module.upgrades?.Count > 0))
                {
                    return false;
                }
            }
            return true;
        }

        /// <summary>
        /// The resources group of a craft on rails, from its saved snapshot, counted
        /// as <see cref="BuildResources"/> counts a loaded craft: the game's
        /// vessel-wide set of tanks that are unlocked and can give their resource
        /// up, plus every resource that never flows between parts (see
        /// <see cref="SavedTankCount"/>). Amounts are the snapshot's, which is where a mod that
        /// simulates unloaded craft writes its results. Null when the craft has no snapshot.
        /// </summary>
        private static Dictionary<string, object?>? BuildSavedResources(Vessel vessel)
        {
            var protoParts = vessel.protoVessel?.protoPartSnapshots;
            if (protoParts == null)
            {
                return null;
            }
            var counted = new List<VesselResourceTotals.Reading>();
            foreach (var pps in protoParts)
            {
                if (pps?.resources == null)
                {
                    continue;
                }
                foreach (var res in pps.resources)
                {
                    if (res == null)
                    {
                        continue;
                    }
                    var flowMode = SavedPartReads.TankFlowMode(ProtoVesselTopology.SavedTank(res));
                    var flowsBetweenParts = flowMode != PartResource.FlowMode.None;
                    var flowsOut = (flowMode & PartResource.FlowMode.Out) != PartResource.FlowMode.None;
                    if (SavedTankCount.Counts(flowsBetweenParts, flowsOut, res.flowState))
                    {
                        counted.Add(new VesselResourceTotals.Reading(res.resourceName, res.amount, res.maxAmount));
                    }
                }
            }
            return WithDisplayNames(VesselResourceTotals.Sum(counted, new List<VesselResourceTotals.Reading>()), PartResourceLibrary.Instance);
        }

        private IList<ActionGroupState>? ActiveActionGroups() => _actionGroupsBackend?.Invoke()?.Groups();

        private static Dictionary<string, object?> BuildVesselEntry(Vessel vessel, Vessel focused, Func<IList<ActionGroupState>?>? actionGroups, IManeuverPlanSource? maneuverPlanSource, FlownTarget? flown, ThrustObserver thrustObserver, SignalQuantity? signalQuantity, double ut, Func<IMeasuredAirForces?>? airForces, ConnectivitySettle commsSettle, bool withParts)
        {
            // vessel.orbit is a computed property (orbitDriver.orbit) that
            // NREs if orbitDriver is null (e.g. a just-spawned/EVA vessel
            // before its OrbitDriver attaches) - read the field directly and
            // guard here once, rather than in every group that needs it.
            var orbit = vessel.orbitDriver != null ? vessel.orbitDriver.orbit : null;

            var entry = new Dictionary<string, object?>();

            /* A group read off the vessel's live parts is omitted while the vessel is
               unloaded. Its part list is then empty and every sum over it reads as a zero,
               so such a group would publish an empty craft rather than an unknown one. */
            var loaded = vessel.loaded;
            void PartsGroup(string key, Func<object?> build, Vessel? readFrom = null)
            {
                if (readFrom != null ? readFrom.loaded : loaded)
                {
                    TryBuildGroup(entry, key, build);
                }
            }

            var focusedOrbit = focused.orbitDriver != null ? focused.orbitDriver.orbit : null;

            TryBuildGroup(entry, "identity", () => BuildIdentity(vessel, orbit));
            TryBuildGroup(entry, "orbit", () => BuildOrbit(focusedOrbit));
            TryBuildGroup(entry, "flight", () => BuildFlight(focused));
            PartsGroup("attitude", () => BuildAttitude(focused, focusedOrbit), focused);
            PartsGroup("resources", () => BuildResources(vessel));
            PartsGroup("thermal", () => BuildThermal(vessel));
            TryBuildGroup(entry, "control", () => BuildControl(vessel, actionGroups));
            TryBuildGroup(entry, "physics", () => BuildPhysics(vessel));
            TryBuildGroup(entry, "comms", () =>
            {
                var comms = BuildComms(vessel, signalQuantity);
                if (comms != null && commsSettle.IsUnknown(vessel, ut, (bool)comms["connected"]!))
                {
                    entry[VesselViewProvider.CommsUnreadKey] = true;
                    return null;
                }
                return comms;
            });
            PartsGroup("crew", () => BuildCrew(vessel));
            PartsGroup("inventories", () => BuildInventories(vessel));
            PartsGroup("misc", () => BuildMisc(vessel));
            PartsGroup("propulsion", () => BuildPropulsion(vessel, thrustObserver, ut));
            // ONE Plan() call per capture: it reads live KSP, so asking twice
            // is both wasted work and an invitation for the two answers to
            // disagree within a single tick.
            IList<Sitrep.Contract.ManeuverNode>? plan = null;
            try
            {
                using (SampleTiming.Part("maneuverPlan"))
                {
                    plan = maneuverPlanSource?.Plan();
                }
            }
            catch (Exception ex)
            {
                // A planner that fails takes its own burns away, never the rest of the snapshot
                GonogoLog.WarnLimited("the maneuver planner failed, omitting its burns", ex, "maneuverPlan");
            }
            TryBuildGroup(entry, "maneuverNodes", () => BuildManeuverNodes(plan));
            if (plan != null)
            {
                // Names the planner that answered, and its ABSENCE is how
                // "there is no planner" reaches the wire at all: an empty node
                // list cannot say it. See VesselManeuver.Planner.
                entry["maneuverPlanner"] = maneuverPlanSource!.ProviderId;
            }
            if (flown is { } own)
            {
                TryBuildGroup(entry, "target", () => BuildTarget(vessel, own.Target, own.Approach, null, ApproachHistory, ut));
                PartsGroup("dock", () => BuildDock(vessel, own.Target));
            }
            // One walk of every part's geometry serves both groups that read it.
            double? lowestPoint;
            double? touchdownLimit;
            double? touchdownSinkLimit;
            double? hangingLimit;
            using (SampleTiming.Part("lowestPoint"))
            {
                (lowestPoint, touchdownLimit, touchdownSinkLimit, hangingLimit) = LowestPointOrNull(focused);
            }
            TryBuildGroup(entry, "surface", () => BuildSurface(focused, focusedOrbit, lowestPoint));
            if (Samples(SnapshotGroups.Landing))
            {
                PartsGroup("landing", () => BuildLanding(focused, focusedOrbit, lowestPoint, touchdownLimit, touchdownSinkLimit, hangingLimit, airForces?.Invoke()), focused);
            }
            // The full part tree the vessel.parts channel
            // (VesselPartsViewProvider) maps. Per-part reads are individually
            // guarded in BuildTopology so one bad part can't blank the list.
            if (withParts)
            {
                PartsGroup("topology", () => BuildTopology(vessel));
            }
            // KSP's STOCK VesselDeltaV stage simulation (dv.stages / dv.summary
            // channels, StageDeltaVViewProvider). Heavier than a field read, so
            // its own try/omit group. Omitted (BuildDeltaV returns null) until
            // the stock sim is ready, the TryBuildGroup + null-return pattern
            // already carries "not ready yet" through to the provider as a null
            // payload.
            PartsGroup("deltaV", () => StageFigures(vessel, ut));
            return entry;
        }

        /// <summary>
        /// <paramref name="build"/> returns <c>object?</c> rather than
        /// <c>Dictionary&lt;string, object?&gt;?</c> so this same helper covers
        /// both per-group dictionaries (identity/orbit/flight/...) and
        /// per-group lists (maneuverNodes) - both are valid
        /// <see cref="KspSnapshot.Values"/> shapes, and a single
        /// try/catch-and-omit helper keeps one group's failure from
        /// degrading any other.
        /// </summary>
        private static void TryBuildGroup(Dictionary<string, object?> entry, string key, Func<object?> build)
        {
            try
            {
                using (SampleTiming.Part(key))
                {
                    entry[key] = build();
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("vessel." + key + " build failed, omitting", ex, key);
            }
        }

        private static Dictionary<string, object?> BuildIdentity(Vessel vessel, Orbit? orbit)
        {
            var parentBody = orbit?.referenceBody;
            return new Dictionary<string, object?>
            {
                ["name"] = GameWords.VesselName(vessel),
                ["vesselType"] = vessel.vesselType.ToString(),
                ["id"] = vessel.id.ToString(),
                ["situation"] = vessel.situation.ToString(),
                ["parentBody"] = parentBody != null ? parentBody.bodyName : null,
                ["launchTime"] = vessel.launchTime,
                // Set only for the vessel a kerbal's EVA is reported under, so the
                // flight reading can say the kerbal is outside.
                ["evaKerbal"] = ReferenceEquals(vessel, ActiveVesselScope.Current) ? ActiveVesselScope.EvaKerbalName : null,
                // The flightID of the root part: it outlasts a dock and an undock, which
                // give the craft a new vessel id.
                ["rootPartId"] = vessel.rootPart != null ? vessel.rootPart.flightID.ToString() : SavedRootPartId(vessel),
            };
        }

        private static string? SavedRootPartId(Vessel vessel)
        {
            var proto = vessel.loaded ? null : vessel.protoVessel;
            var parts = proto?.protoPartSnapshots;
            var root = parts != null && proto!.rootIndex >= 0 && proto.rootIndex < parts.Count ? parts[proto.rootIndex] : null;
            return root != null && root.flightID != 0 ? root.flightID.ToString() : null;
        }

        /// <summary>
        /// Same raw shape <see cref="BuildBodyEntry"/> uses for a body's
        /// orbit (sma/ecc/inc/lan/argPe/meanAnomalyAtEpoch/epoch), plus
        /// <c>mu</c> (the parent body's <c>gravParameter</c>, for
        /// dead-reckoning on the replay/consumer side), the
        /// apoapsis/periapsis altitudes callers actually display, the
        /// ground-truth state vector (<c>truthPosition</c>/<c>truthVelocity</c>
        /// - see below) with its <c>truthFrameRotating</c> flag, and the
        /// next patch/encounter (see below).
        ///
        /// <para><b>Ground truth:</b> <c>orbit.pos</c>/<c>orbit.vel</c> are KSP's
        /// own maintained state vectors, derived by <c>Orbit.UpdateFromUT</c>
        /// from the same six elements captured above. KSP stores them as
        /// <c>Planetarium.Zup.WorldToLocal</c> of the fixed-frame vector, and
        /// refreshes <c>Zup</c> only while a body is in its inverse-rotation
        /// regime, so the stored values are rotated about the polar axis by a
        /// frozen angle after any low flight. <c>truthPosition</c> and
        /// <c>truthVelocity</c> are therefore published as
        /// <c>Planetarium.Zup.LocalToWorld</c> of the stored vectors: always
        /// the fixed, non-rotating frame the elements are defined against,
        /// directly comparable to an elements-based reconstruction using the
        /// standard Vallado/AIAA 3-1-3 rotation (see
        /// <c>Sitrep.Propagation.KeplerProvider</c>). <c>truthFrameRotating</c>
        /// is always <c>false</c> for that reason. All three are null when the
        /// orbit has no reference body or the frame cannot be read. Reported parent-body-relative,
        /// matching every other vector in this dictionary.</para>
        ///
        /// <para><b>Encounter.</b> <c>nextPatch</c> is routinely non-null
        /// without there being a genuine upcoming SOI transition - KSP leaves
        /// a stale/inactive patch attached in the common case. Reporting one
        /// as an encounter needs both
        /// <c>nextPatch.activePatch</c> (the patch is actually part of the
        /// currently active patched-conics solution, not a leftover/
        /// beyond-the-conics-patch-limit one: the chain must be walked only
        /// <c>while (activePatch)</c>, or leftover patches from a superseded
        /// solution are reported as though they were still ahead) and
        /// <c>orbit.patchEndTransition</c> being genuinely <c>ENCOUNTER</c> or
        /// <c>ESCAPE</c> (never <c>FINAL</c>/<c>INITIAL</c>/<c>MANEUVER</c>/
        /// <c>COLLISION</c>). Confirmed via decompile:
        /// <c>Orbit.activePatch</c> is a plain <c>bool</c> field on the patch
        /// itself (read off <c>nextPatch</c>, not the current <c>orbit</c>).
        /// <c>encounter</c> is null whenever either condition fails - never a
        /// sentinel. When present, <c>transitionType</c> is
        /// <c>orbit.patchEndTransition</c> and <c>body</c> is the body of the
        /// patch being transitioned into.
        /// <see cref="Sitrep.Host.VesselViewProvider.MapOrbit"/> applies the
        /// same transitionType restriction defensively on the mapping side,
        /// so a payload with a stale <c>nextPatch</c> still maps to a null
        /// encounter on replay.</para>
        /// </summary>
        internal static Dictionary<string, object?>? BuildOrbit(Orbit? orbit)
        {
            if (orbit == null)
            {
                return null;
            }

            var body = orbit.referenceBody;
            Dictionary<string, object?>? encounter = null;
            var nextPatch = orbit.nextPatch;
            var transition = orbit.patchEndTransition;
            if (nextPatch != null && nextPatch.activePatch &&
                (transition == Orbit.PatchTransitionType.ENCOUNTER || transition == Orbit.PatchTransitionType.ESCAPE))
            {
                var encounterBody = nextPatch.referenceBody;
                encounter = new Dictionary<string, object?>
                {
                    ["transitionType"] = transition.ToString(),
                    ["transitionUt"] = orbit.EndUT,
                    ["body"] = encounterBody != null ? encounterBody.bodyName : null,
                };
            }

            var truth = OrbitTruthFrame.Read(body != null, orbit.pos, orbit.vel);
            return new Dictionary<string, object?>
            {
                ["sma"] = orbit.semiMajorAxis,
                ["ecc"] = orbit.eccentricity,
                ["inc"] = orbit.inclination,
                ["lan"] = orbit.LAN,
                ["argPe"] = orbit.argumentOfPeriapsis,
                ["meanAnomalyAtEpoch"] = orbit.meanAnomalyAtEpoch,
                ["epoch"] = OrbitEpochStamp.DescribedInstant(orbit.epoch),
                ["mu"] = body != null ? (double?)body.gravParameter : null,
                // ApA/PeA both dereference referenceBody.Radius internally -
                // only safe to call once we know body != null.
                ["apoapsisAlt"] = body != null ? (double?)orbit.ApA : null,
                ["periapsisAlt"] = body != null ? (double?)orbit.PeA : null,
                // KSP's own countdowns off the orbit as it stands this frame.
                // timeToAp is +Infinity on a hyperbolic orbit and timeToPe goes
                // negative once a hyperbolic periapsis has passed; the mapper
                // turns both into null.
                ["timeToAp"] = orbit.timeToAp,
                ["timeToPe"] = orbit.timeToPe,
                ["referenceBody"] = body != null ? body.bodyName : null,
                ["truthPosition"] = truth?.Position,
                ["truthVelocity"] = truth?.Velocity,
                ["truthFrameRotating"] = truth != null ? (bool?)false : null,
                ["encounter"] = encounter,
                ["patches"] = BuildOrbitPatchChain(orbit),
            };
        }

        /// <summary>Bound on <see cref="BuildOrbitPatchChain"/>'s walk -- see that method's doc comment.</summary>
        private const int MaxOrbitPatches = 16;

        /// <summary>
        /// The <c>vessel.landing</c> relevance-gate closure horizon: seconds-to-
        /// terrain above which a descent is not yet "landing" and the channel
        /// stays absent. The internally-tuned metric (see <see cref="LandingModel.IsRelevant"/>);
        /// a starting value, widened/narrowed once the PQS sample cost is benchmarked.
        /// </summary>
        private const double LandingGateHorizonSeconds = 180.0;

        /// <summary>
        /// Walks a patched-conic chain starting at <paramref name="start"/>
        /// (inclusive -- element 0 of the returned list is
        /// <paramref name="start"/> itself, restated in
        /// <see cref="Sitrep.Contract.OrbitPatch"/>'s shape) via
        /// <c>Orbit.nextPatch</c>, stopping at the first patch whose
        /// <c>nextPatch</c> is null or not <c>activePatch</c> (KSP reuses
        /// <c>Orbit</c> objects in its solver's internal pool --
        /// <c>activePatch</c> is what distinguishes a patch genuinely part of
        /// the current solved chain from a stale, recycled instance; the same
        /// signal <see cref="BuildOrbit"/>'s own encounter detection already
        /// gates on, see its doc comment). Capped at
        /// <see cref="MaxOrbitPatches"/> -- 150
        /// (<c>PatchedConicSolver.maxTotalPatches</c>) is KSP's own ceiling,
        /// but a client-side trajectory preview has no use for more than a
        /// handful of future patches.
        ///
        /// Returns null (never an empty list -- <see cref="TryBuildGroup"/>'s
        /// per-group discipline distinguishes "this field wasn't buildable"
        /// from "buildable and empty") when <paramref name="start"/> or its
        /// <c>referenceBody</c> is null. Each entry is a primitives-only
        /// <c>Dictionary&lt;string, object?&gt;</c> -- never a live
        /// <c>Orbit</c> reference (this class's "no KSP type escapes" rule,
        /// see class doc): sma/ecc/inc/lan/argPe/meanAnomalyAtEpoch/epoch/
        /// period/startUt/endUt/peA/apA/semiLatusRectum/semiMinorAxis/
        /// referenceBody/closestEncounterBody (body name strings, not
        /// indexes -- see <see cref="Sitrep.Contract.OrbitPatch"/>'s doc
        /// comment for why) plus patchStartTransition/patchEndTransition as
        /// the string name <see cref="Sitrep.Host.VesselViewProvider"/>'s
        /// <c>ParseTransitionType</c> already recognises -- KSP's own enum
        /// spells the impact case "IMPACT"; that parser's vocabulary is
        /// "COLLISION", so <see cref="MapTransition"/> translates it rather
        /// than teaching the parser a second synonym.
        /// </summary>

        /// <summary>
        /// A contract patch as the raw dictionary form the snapshot carries.
        /// The single wire encoding for a patch: the live-Orbit path reaches it
        /// through <see cref="OrbitToPatch"/>, and a maneuver-plan provider's
        /// already-typed patches come straight in. The snapshot stays
        /// dictionaries because it must round-trip through recorded JSON (see
        /// the replay tests) while a capability's return value is typed,
        /// because an interface trafficking in loose dictionaries is not a seam.
        /// </summary>
        private static Dictionary<string, object?> PatchToRaw(Sitrep.Contract.OrbitPatch patch) => new Dictionary<string, object?>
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
            ["patchStartTransition"] = patch.PatchStartTransition.ToString().ToUpperInvariant(),
            ["patchEndTransition"] = patch.PatchEndTransition.ToString().ToUpperInvariant(),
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

        private static List<object?>? BuildOrbitPatchChain(Orbit? start)
        {
            // Absent (null) and empty are different facts here and the
            // distinction predates this walk: null means there was no orbit to
            // chain from at all, so it stays a null return rather than [].
            if (start == null || start.referenceBody == null)
            {
                return null;
            }

            return WalkPatchChain(start).ConvertAll(p => (object?)PatchToRaw(p));
        }

        /// <summary>
        /// A live KSP <c>Orbit</c> as the contract's patch POCO. The one place
        /// orbit fields are read off KSP, so the vessel-orbit chain and a
        /// maneuver node's post-burn chain cannot drift apart: both build this
        /// and the wire encoding happens once, in <see cref="PatchToRaw"/>.
        ///
        /// A second encoder writing a dictionary directly, beside
        /// <see cref="PatchToRaw"/>'s POCO encoder, would have to agree with it
        /// key-for-key and nothing could check that it did. Going through the
        /// POCO also puts the every-public-property wire ratchet across this
        /// path, which only reaches the POCO encoder.
        /// </summary>
        private static double? FiniteOrNull(double value) =>
            double.IsNaN(value) || double.IsInfinity(value) ? (double?)null : value;

        internal static Sitrep.Contract.OrbitPatch OrbitToPatch(Orbit patch)
        {
            var body = patch.referenceBody;
            var closestEncounterBody = patch.closestEncounterBody;
            // KSP gives a hyperbolic orbit an infinite period and an apoapsis
            // altitude computed from its negative semi-major axis. An open
            // orbit has neither.
            var open = patch.eccentricity >= 1.0;

            return new Sitrep.Contract.OrbitPatch
            {
                Sma = patch.semiMajorAxis,
                Ecc = patch.eccentricity,
                Inc = patch.inclination,
                Lan = FiniteOrNull(patch.LAN),
                ArgPe = FiniteOrNull(patch.argumentOfPeriapsis),
                MeanAnomalyAtEpoch = FiniteOrNull(patch.meanAnomalyAtEpoch),
                Epoch = patch.epoch,
                Period = open ? null : FiniteOrNull(patch.period),
                StartUt = patch.StartUT,
                EndUt = patch.EndUT,
                PatchStartTransition = MapTransition(patch.patchStartTransition),
                PatchEndTransition = MapTransition(patch.patchEndTransition),
                // PeA/ApA/semiLatusRectum all dereference referenceBody
                // internally -- safe here since the caller already gated on
                // body != null.
                PeA = patch.PeA,
                ApA = open ? null : FiniteOrNull(patch.ApA),
                SemiLatusRectum = patch.semiLatusRectum,
                SemiMinorAxis = patch.semiMinorAxis,
                ReferenceBody = body!.bodyName,
                ClosestEncounterBody = closestEncounterBody != null ? closestEncounterBody.bodyName : null,
                // Index is the identity and the name is the display string;
                // see OrbitPatch.ReferenceBodyIndex for why both are carried.
                ReferenceBodyIndex = body.flightGlobalsIndex,
                ClosestEncounterBodyIndex = closestEncounterBody != null
                    ? (int?)closestEncounterBody.flightGlobalsIndex
                    : null,
                // Read off the same body the elements above are relative to, so
                // a patch propagates from what it carries with no trackingStation.bodies
                // join. Matches BuildOrbit's own mu read.
                Mu = body.gravParameter,
            };
        }

        /// <summary>
        /// KSP's transition enum onto the contract's. Impact is the one that is
        /// not a rename: the contract calls it Collision because "impact" reads
        /// as an atmospheric entry and it also covers hitting an airless body.
        /// An unrecognised value maps to Unknown rather than throwing, since a
        /// KSP update adding a transition type must not take the uplink down.
        /// </summary>
        private static Sitrep.Contract.TransitionType MapTransition(Orbit.PatchTransitionType t)
        {
            switch (t)
            {
                case Orbit.PatchTransitionType.INITIAL:
                    return Sitrep.Contract.TransitionType.Initial;
                case Orbit.PatchTransitionType.FINAL:
                    return Sitrep.Contract.TransitionType.Final;
                case Orbit.PatchTransitionType.ENCOUNTER:
                    return Sitrep.Contract.TransitionType.Encounter;
                case Orbit.PatchTransitionType.ESCAPE:
                    return Sitrep.Contract.TransitionType.Escape;
                case Orbit.PatchTransitionType.MANEUVER:
                    return Sitrep.Contract.TransitionType.Maneuver;
                case Orbit.PatchTransitionType.IMPACT:
                    return Sitrep.Contract.TransitionType.Collision;
                default:
                    return Sitrep.Contract.TransitionType.Unknown;
            }
        }

        /// <summary>
        /// Walk a patch chain from <paramref name="start"/> as POCOs. Shared by
        /// the vessel-orbit capture and the stock plan backend's per-node
        /// post-burn chain, which is the same walk over a different starting
        /// orbit.
        /// </summary>
        internal static List<Sitrep.Contract.OrbitPatch> WalkPatchChain(Orbit? start)
        {
            var result = new List<Sitrep.Contract.OrbitPatch>();
            if (start == null || start.referenceBody == null)
            {
                return result;
            }

            var current = start;
            var guard = 0;
            while (current != null && current.referenceBody != null && guard < MaxOrbitPatches)
            {
                result.Add(OrbitToPatch(current));
                guard++;

                var next = current.nextPatch;
                if (next == null || !next.activePatch)
                {
                    break;
                }
                current = next;
            }

            return result;
        }

        /// <summary>
        /// The altitude of the craft's centre of mass above sea level, in metres,
        /// or null where the game holds no finite centre of mass. The game's own
        /// <c>Vessel.altitude</c> is read at the root part.
        /// </summary>
        private static double? CentreOfMassAltitude(Vessel vessel)
        {
            if (!vessel.loaded || vessel.mainBody == null)
            {
                return null;
            }
            var altitude = vessel.mainBody.GetAltitude(vessel.CoMD);
            return double.IsNaN(altitude) || double.IsInfinity(altitude) ? (double?)null : altitude;
        }

        private static Dictionary<string, object?> BuildFlight(Vessel vessel)
        {
            return new Dictionary<string, object?>
            {
                // latitude/longitude/altitude are NOT derivable post-hoc from
                // anything else this class captures - they're read directly
                // off Vessel's own fields (G-1), not computed.
                ["latitude"] = vessel.latitude,
                ["longitude"] = vessel.longitude,
                ["altitudeAsl"] = vessel.altitude,
                ["altitudeAslCentreOfMass"] = CentreOfMassAltitude(vessel),
                ["altitudeTerrain"] = LandingModel.HeightAboveSurface(
                    vessel.mainBody != null && vessel.mainBody.ocean, vessel.altitude, vessel.radarAltitude),
                ["verticalSpeed"] = vessel.verticalSpeed,
                ["surfaceSpeed"] = vessel.srfSpeed,
                ["orbitalSpeed"] = vessel.obt_speed,
                ["gForce"] = vessel.geeForce,
                ["dynamicPressure"] = vessel.dynamicPressurekPa,
                ["mach"] = vessel.mach,
                ["atmDensity"] = vessel.atmDensity,
                // externalTemperature / atmosphericTemperature (G-11): plain
                // public double fields on Vessel (Kelvin) - read directly, not
                // derivable from anything else this class captures.
                ["externalTemperature"] = vessel.externalTemperature,
                ["atmosphericTemperature"] = vessel.atmosphericTemperature,
                // missionTime (G-3): confirmed via decompile as a plain
                // Vessel field. The snapshot's own game-UT (KspSnapshot.Ut)
                // already comes from Planetarium.GetUniversalTime() via
                // NowUt() above - this is the vessel-specific "time since
                // launch" clock, a different quantity.
                ["missionTime"] = vessel.missionTime,
            };
        }

        /// <summary>
        /// Heading/pitch/roll via the same construction MechJeb2 uses:
        /// build a local surface frame from the vessel's up/north vectors,
        /// then measure the vessel's reference-transform rotation against
        /// it. Reuses <paramref name="orbit"/>'s already-guarded
        /// <c>referenceBody</c> rather than the computed <c>vessel.mainBody</c>
        /// property (which would re-dereference the same possibly-null
        /// orbit driver).
        ///
        /// <para>Computes both named frames (see <c>Sitrep.Contract.VesselAttitude</c>'s
        /// class doc): the surface up/north vectors are measured once from
        /// <c>vessel.CoM</c> (the primary, CoM-referenced frame) and again
        /// from <c>vessel.rootPart</c>'s position (the root-part-referenced
        /// frame) - the reference-transform orientation is shared between
        /// both, only the up/north position differs, so the two frames
        /// diverge exactly when the root part sits away from the CoM.
        /// <c>rootPart</c> null (unusual - EVA kerbals still have a part) falls
        /// back to CoM so the root-frame fields degrade to a copy of the
        /// primary ones rather than going missing.</para>
        /// </summary>
        private static Dictionary<string, object?>? BuildAttitude(Vessel vessel, Orbit? orbit)
        {
            var body = orbit?.referenceBody;
            if (body == null)
            {
                return null;
            }

            var referenceTransform = vessel.GetTransform();
            if (referenceTransform == null)
            {
                return null;
            }

            var comAttitude = SurfaceAttitude(body, vessel.CoM, referenceTransform.rotation);

            var rootPart = vessel.rootPart;
            var rootPosition = rootPart != null ? (Vector3d)rootPart.transform.position : (Vector3d)vessel.CoM;
            var rootAttitude = SurfaceAttitude(body, rootPosition, referenceTransform.rotation);

            // The control reference's up is the vessel's nose and its forward faces the belly, the
            // pair a craft's pitch is measured in, against the vessel's velocity through the air.
            var surfaceVelocity = vessel.srf_velocity;
            var angleOfAttack = PitchPlaneAngle.Signed(
                Vector3d.Dot(surfaceVelocity, (Vector3d)referenceTransform.up),
                Vector3d.Dot(surfaceVelocity, (Vector3d)referenceTransform.forward),
                surfaceVelocity.magnitude);

            // The game turns a craft against its scene, which itself turns with the body while the
            // craft is low over it.
            var turn = vessel.angularVelocityD;
            var scene = body.inverseRotation ? body.angularVelocity : Vector3d.zero;
            var rates = CraftTurn.Rates(
                turn.x + Vector3d.Dot(scene, (Vector3d)referenceTransform.right),
                turn.y + Vector3d.Dot(scene, (Vector3d)referenceTransform.up),
                turn.z + Vector3d.Dot(scene, (Vector3d)referenceTransform.forward));

            return new Dictionary<string, object?>
            {
                ["pitch"] = comAttitude.pitch,
                ["heading"] = comAttitude.heading,
                ["roll"] = comAttitude.roll,
                ["pitchRootFrame"] = rootAttitude.pitch,
                ["headingRootFrame"] = rootAttitude.heading,
                ["rollRootFrame"] = rootAttitude.roll,
                ["pitchRate"] = rates?.Pitch,
                ["yawRate"] = rates?.Yaw,
                ["rollRate"] = rates?.Roll,
                ["sceneTurnsBelow"] = (double)body.inverseRotThresholdAltitude,
                ["angleOfAttack"] = angleOfAttack,
            };
        }

        /// <summary>
        /// Shared surface-frame construction behind <see cref="BuildAttitude"/>'s
        /// two named frames: build a local up/north frame anchored at
        /// <paramref name="position"/> (CoM for the primary frame,
        /// <c>rootPart.transform.position</c> for the root-part frame), then
        /// measure <paramref name="referenceRotation"/> against it
        /// (MechJeb2's construction).
        /// </summary>
        private static (double pitch, double heading, double roll) SurfaceAttitude(CelestialBody body, Vector3d position, Quaternion referenceRotation)
        {
            var up = (position - (Vector3d)body.position).normalized;
            var north = Vector3d.Exclude(up, body.position + (Vector3d)(body.transform.up * (float)body.Radius) - position).normalized;
            var surfaceRotation = Quaternion.LookRotation(north, up);
            var attitude = Quaternion.Inverse(Quaternion.Euler(90, 0, 0) * Quaternion.Inverse(referenceRotation) * surfaceRotation);

            var euler = attitude.eulerAngles;
            var pitch = euler.x > 180 ? 360.0 - euler.x : -(double)euler.x;
            var roll = euler.z > 180 ? euler.z - 360.0 : (double)euler.z;

            return (pitch, (double)euler.y, roll);
        }

        /// <summary>
        /// Per-named-resource {current,max} via <c>Vessel.GetConnectedResourceTotals</c>
        /// (every connected part, respecting crossfeed), plus a per-part sum of the
        /// resources whose flow mode is <c>None</c> (life support supplies, solid fuel,
        /// ablator), which the connected totals leave out. A resource id comes from
        /// <c>PartResourceLibrary.Instance.GetDefinition(name).id</c>, over every resource
        /// the game defines (see <see cref="VesselResourceNames"/>); one the vessel has no
        /// capacity for is skipped.
        /// </summary>
        private static Dictionary<string, object?> BuildResources(Vessel vessel)
        {
            var library = PartResourceLibrary.Instance;
            if (library == null)
            {
                return new Dictionary<string, object?>();
            }

            var connected = new List<VesselResourceTotals.Reading>();
            var defined = new List<string>();
            foreach (PartResourceDefinition candidate in library.resourceDefinitions)
            {
                defined.Add(candidate.name);
            }

            foreach (var name in VesselResourceNames.Order(defined))
            {
                var definition = library.GetDefinition(name);
                if (definition == null)
                {
                    continue;
                }

                vessel.GetConnectedResourceTotals(definition.id, out var amount, out var maxAmount);
                connected.Add(new VesselResourceTotals.Reading(name, amount, maxAmount));
            }

            var parts = new List<VesselResourceTotals.Reading>();
            foreach (var part in vessel.parts)
            {
                if (part == null || part.Resources == null)
                {
                    continue;
                }

                foreach (PartResource res in part.Resources)
                {
                    if (res == null)
                    {
                        continue;
                    }

                    parts.Add(new VesselResourceTotals.Reading(
                        res.resourceName,
                        res.amount,
                        res.maxAmount,
                        res.flowMode != PartResource.FlowMode.None));
                }
            }

            return WithDisplayNames(VesselResourceTotals.Sum(connected, parts), library);
        }

        private static Dictionary<string, object?> WithDisplayNames(Dictionary<string, object?> totals, PartResourceLibrary? library)
        {
            foreach (var entry in totals)
            {
                if (entry.Value is Dictionary<string, object?> reading
                    && library?.GetDefinition(entry.Key)?.displayName is string shown
                    && shown.Length > 0)
                {
                    reading["displayName"] = shown;
                }
            }

            return totals;
        }

        /// <summary>
        /// Max skin/internal temperature ratios (temperature/maxTemp) over
        /// every part, plus the raw readings for whichever part is hottest
        /// by internal-temperature ratio: and the same tracking scoped to
        /// engine parts only (any part carrying a <c>ModuleEngines</c>;
        /// covers <c>ModuleEnginesFX</c> too, see <c>BuildPropulsion</c>'s
        /// own comment for the decompile-verified subclass note). A part
        /// with <c>maxTemp &lt;= 0</c> (seen on some part configs) is
        /// excluded from that ratio rather than producing a divide-by-zero/
        /// NaN.
        ///
        /// <c>maxSkinRatio</c>/<c>maxInternalRatio</c> seed at
        /// <see cref="double.NegativeInfinity"/> (mirroring the
        /// <c>hottestRatio</c> guard two lines below) rather than 0 - a
        /// vessel where every part has <c>maxTemp &lt;= 0</c> now reports
        /// <c>null</c> for that ratio instead of an indistinguishable-from-
        /// real-data <c>0.0</c> ("no valid part" vs. "coldest possible
        /// part").
        ///
        /// "Overheating" has no dedicated KSP flag on <c>ModuleEngines</c>
        /// (verified by decompile: stock's own overheat/explosion logic is
        /// part-level, off <c>Part.temperature</c> vs <c>maxTemp</c>, not a
        /// per-module bool), so <c>anyEnginesOverheating</c> reuses the same
        /// 0.9 ratio threshold ThermalStatus's inline alert copy already
        /// states ("Engine overheating (&gt;90% max)").
        /// </summary>
        private static Dictionary<string, object?>? BuildThermal(Vessel vessel)
        {
            var parts = vessel.parts;
            if (parts == null || parts.Count == 0)
            {
                return null;
            }

            const double EngineOverheatRatio = 0.9;

            var maxSkinRatio = double.NegativeInfinity;
            var maxInternalRatio = double.NegativeInfinity;
            Part? hottest = null;
            var hottestRatio = double.NegativeInfinity;

            Part? hottestEngine = null;
            var hottestEngineRatio = double.NegativeInfinity;
            var anyEnginesOverheating = false;
            var hasAnyEngine = false;

            // Hottest ablative heat shield: the part carrying a ModuleAblator with
            // the highest internal temperature. Temperature is Part.temperature in
            // Kelvin (converted to °C below); flux is the ablator's own heat flux.
            Part? hottestShield = null;
            var hottestShieldTemp = double.NegativeInfinity;
            double hottestShieldFlux = 0;

            foreach (var part in parts)
            {
                if (part == null)
                {
                    continue;
                }

                var engines = part.Modules != null ? part.Modules.GetModules<ModuleEngines>() : null;
                var isEnginePart = engines != null && engines.Count > 0;

                if (part.maxTemp > 0)
                {
                    var internalRatio = part.temperature / part.maxTemp;
                    if (internalRatio > maxInternalRatio)
                    {
                        maxInternalRatio = internalRatio;
                    }
                    if (internalRatio > hottestRatio)
                    {
                        hottestRatio = internalRatio;
                        hottest = part;
                    }

                    if (isEnginePart)
                    {
                        hasAnyEngine = true;
                        if (internalRatio > hottestEngineRatio)
                        {
                            hottestEngineRatio = internalRatio;
                            hottestEngine = part;
                        }
                        if (internalRatio >= EngineOverheatRatio)
                        {
                            anyEnginesOverheating = true;
                        }
                    }
                }

                if (part.skinMaxTemp > 0)
                {
                    var skinRatio = part.skinTemperature / part.skinMaxTemp;
                    if (skinRatio > maxSkinRatio)
                    {
                        maxSkinRatio = skinRatio;
                    }
                }

                var ablators = part.Modules != null ? part.Modules.GetModules<ModuleAblator>() : null;
                if (ablators != null && ablators.Count > 0 && part.temperature > hottestShieldTemp)
                {
                    hottestShieldTemp = part.temperature;
                    hottestShield = part;
                    hottestShieldFlux = ablators[0].flux;
                }
            }

            var result = new Dictionary<string, object?>
            {
                ["maxSkinTempRatio"] = double.IsNegativeInfinity(maxSkinRatio) ? (double?)null : maxSkinRatio,
                ["maxInternalTempRatio"] = double.IsNegativeInfinity(maxInternalRatio) ? (double?)null : maxInternalRatio,
            };

            if (hottest != null)
            {
                result["hottestPartInternalTemp"] = hottest.temperature;
                result["hottestPartMaxTemp"] = hottest.maxTemp;
                result["hottestPartSkinTemp"] = hottest.skinTemperature;
                result["hottestPartSkinMaxTemp"] = hottest.skinMaxTemp;
                result["hottestPartName"] = GameWords.PartTitle(hottest.partInfo) ?? hottest.name;
                result["hottestPartId"] = hottest.flightID != 0 ? hottest.flightID.ToString() : null;
            }

            if (hottestShield != null)
            {
                // Kelvin, raw: the same unit as every other temperature on this
                // channel. Celsius is a PRESENTATION choice and belongs in the
                // client, not on the wire. Flux passes through in the ablator's
                // own units (kW).
                result["heatShieldTemp"] = hottestShieldTemp;
                result["heatShieldFlux"] = hottestShieldFlux;
            }

            if (hottestEngine != null)
            {
                result["hottestEngineTemp"] = hottestEngine.temperature;
                result["hottestEngineMaxTemp"] = hottestEngine.maxTemp;
                result["hottestEngineTempRatio"] = hottestEngineRatio;
            }

            if (hasAnyEngine)
            {
                result["anyEnginesOverheating"] = anyEnginesOverheating;
            }

            return result;
        }

        /// <summary>
        /// The names of the autopilot modes KSP's own per-mode check allows right
        /// now, the same check <c>vessel.control.setSasMode</c> is refused by.
        /// </summary>
        private static List<object?> SasModesAvailable(VesselAutopilot autopilot)
        {
            var modes = new List<object?>();
            foreach (VesselAutopilot.AutopilotMode mode in System.Enum.GetValues(typeof(VesselAutopilot.AutopilotMode)))
            {
                if (autopilot.CanSetMode(mode))
                {
                    modes.Add(mode.ToString());
                }
            }
            return modes;
        }

        /// <summary>
        /// <paramref name="actionGroupsBackend"/> is the elected action-groups
        /// backend (stock, or AGX once that phase lands), resolved by
        /// <see cref="GonogoAddon"/> and threaded down here rather than read
        /// from a global, exactly as <c>maneuverNodeIdRegistry</c> is.
        ///
        /// <para>This is the only correct place to call it: the backend reads
        /// live KSP, and this method runs on the main thread as part of the
        /// snapshot capture. A channel-source closure
        /// (<c>VesselViewProvider.BuildControlWire</c>) may run on the Courier
        /// thread and must never touch a backend, the same reason
        /// <see cref="CommsCoreUplink"/> reads its backend from
        /// <c>CaptureOnMain</c> rather than from its channel sources. See
        /// <see cref="IActionGroupsBackend"/>'s threading note.</para>
        /// </summary>
        private static Dictionary<string, object?> BuildControl(Vessel vessel, Func<IList<ActionGroupState>?>? customGroups)
        {
            var actionGroups = vessel.ActionGroups;
            var autopilot = vessel.Autopilot;
            var ctrlState = vessel.ctrlState;

            var sasSource = autopilot != null ? autopilot.SAS : null;
            var canEngageSas = sasSource != null ? (bool?)sasSource.CanEngageSAS() : null;

            var result = new Dictionary<string, object?>
            {
                ["sas"] = actionGroups != null ? (bool?)actionGroups[KSPActionGroup.SAS] : null,
                ["sasAvailable"] = canEngageSas,
                ["sasUnavailableReason"] = canEngageSas.HasValue ? ActionGroupWrite.SasUnavailableReason(canEngageSas.Value) : null,
                ["sasMode"] = autopilot != null ? autopilot.Mode.ToString() : null,
                ["sasModesAvailable"] = autopilot != null ? SasModesAvailable(autopilot) : null,
                ["speedMode"] = FlightGlobals.fetch != null ? FlightGlobals.speedDisplayMode.ToString() : null,
                ["rcs"] = actionGroups != null ? (bool?)actionGroups[KSPActionGroup.RCS] : null,
                ["gear"] = actionGroups != null ? (bool?)actionGroups[KSPActionGroup.Gear] : null,
                ["brakes"] = actionGroups != null ? (bool?)actionGroups[KSPActionGroup.Brakes] : null,
                ["lights"] = actionGroups != null ? (bool?)actionGroups[KSPActionGroup.Light] : null,
                ["abort"] = actionGroups != null ? (bool?)actionGroups[KSPActionGroup.Abort] : null,
                // Precision (fine-control) mode is a global flight-input singleton,
                // not a per-vessel field. Null when there's no active flight scene.
                ["precisionControl"] = FlightInputHandler.fetch != null ? (bool?)FlightInputHandler.fetch.precisionMode : null,
                ["flyByWire"] = (bool?)FlyByWireReadback.IsArmedOn(vessel),
                ["throttle"] = ctrlState != null ? (double?)ctrlState.mainThrottle : null,
                // Commanded fly-by-wire axis inputs: the ECHO half of the
                // vessel.control.{pitch,yaw,roll,translationX/Y/Z} setAxes stream
                // channels (VesselControl.cs). KSP's FlightCtrlState holds the
                // currently-applied axis values (-1..1); translation is X/Y/Z.
                // Null when there's no ctrlState (no active flight). This is what
                // the client's ControlDelayStream draws as the confirmed-readback
                // track, so a delayed axis command visibly lands after the round
                // trip. LIVE-TEST-REQUIRED: confirm these reflect the applied
                // stick, not a stale zero, on a real vessel.
                ["pitch"] = ctrlState != null ? (double?)ctrlState.pitch : null,
                ["yaw"] = ctrlState != null ? (double?)ctrlState.yaw : null,
                ["roll"] = ctrlState != null ? (double?)ctrlState.roll : null,
                ["translationX"] = ctrlState != null ? (double?)ctrlState.X : null,
                ["translationY"] = ctrlState != null ? (double?)ctrlState.Y : null,
                ["translationZ"] = ctrlState != null ? (double?)ctrlState.Z : null,
            };

            // The NAMED custom action groups, sourced from the elected backend
            // rather than spelled out as ag1..ag10 scalars here. The ten-ness
            // of stock lives in exactly ONE place, StockActionGroupsBackend.
            // This method knows neither how many groups there are nor what they
            // are called, which is what lets an AGX backend report 250
            // player-named groups through this same code with no edit.
            //
            // Null backend / null Groups() => no "actionGroups" key at all,
            // which VesselViewProvider maps to the contract's documented "not
            // available this tick". Deliberately not an empty list.
            var groups = customGroups?.Invoke();
            if (groups != null)
            {
                var wire = new List<object?>(groups.Count);
                foreach (var group in groups)
                {
                    wire.Add(new Dictionary<string, object?>
                    {
                        ["index"] = group.Index,
                        ["name"] = group.Name,
                        ["state"] = group.State,
                    });
                }
                result["actionGroups"] = wire;
            }

            return result;
        }

        /// <summary>
        /// The active vessel's physics-simulation regime, derived from KSP's
        /// own <c>Vessel.loaded</c>/<c>Vessel.packed</c> bool fields (confirmed
        /// via decompile). Emitted as a raw string under
        /// <c>vessel.physics.mode</c>; <c>VesselViewProvider.BuildPhysicsMode</c>
        /// maps it string→enum with an Unknown fallback (same convention as
        /// sasMode). Never null: the flags are always readable on a present
        /// vessel: so this is a single-key sub-group, not a whole-group
        /// absence case:
        /// <list type="bullet">
        /// <item><c>!loaded</c> ⇒ <c>OnRails</c></item>
        /// <item><c>loaded &amp;&amp; packed</c> ⇒ <c>Packed</c></item>
        /// <item><c>loaded &amp;&amp; !packed</c> ⇒ <c>Unpacked</c></item>
        /// </list>
        /// </summary>
        private static Dictionary<string, object?> BuildPhysics(Vessel vessel)
        {
            return new Dictionary<string, object?>
            {
                ["mode"] = PhysicsMode(vessel),
            };
        }

        private static string PhysicsMode(Vessel vessel)
        {
            if (!vessel.loaded) return "OnRails";
            if (vessel.packed) return "Packed";
            return "Unpacked";
        }

        /// <summary>
        /// The <c>vessel.comms</c> snapshot: what the craft's own
        /// <c>CommNetVessel</c> reports. Absent (null) when there is none to
        /// read, which covers two cases and both mean the same thing to a
        /// client: the craft has no connection object, or this save models no
        /// comms network at all.
        ///
        /// <para>The second used to emit connected:false / signalStrength:0 /
        /// controlState:None, read straight off the CommNetVessel KSP builds
        /// but never updates once the difficulty option is off. That is a
        /// fabricated blackout: the SignalLossIndicator's "Lost" verdict is
        /// keyed on a signal strength at or below zero, so a save with no comms
        /// model reported total signal loss on every craft. Absence is the
        /// honest answer and the client already handles it (the verdict
        /// requires a strength that is present).</para>
        /// </summary>
        private static Dictionary<string, object?>? BuildComms(Vessel vessel, SignalQuantity? signalQuantity)
        {
            if (CommsModelPresence.Present == false)
            {
                return null;
            }

            var connection = vessel.connection;
            if (connection == null)
            {
                return null;
            }

            var connected = connection.IsConnected;
            var strength = connection.SignalStrength;
            var control = connection.ControlState;
            if (!vessel.loaded)
            {
                // The game solves the link of a craft on rails once and leaves it. A comms mod's own connection keeps its up to date, so that one is taken at its word.
                if (connection.GetType() == typeof(CommNetVessel) && connection.Comm?.Net is { } net)
                {
                    var path = new CommPath();
                    connected = net.FindHome(connection.Comm, path) || net.FindClosestControlSource(connection.Comm, path);
                    strength = connected ? path.signalStrength : 0.0;
                }
                control = SavedControlOf(vessel, connected) ?? control;
            }

            return new Dictionary<string, object?>
            {
                ["connected"] = connected,
                ["signalStrength"] = strength,
                ["signalQuantity"] = signalQuantity?.ToString(),
                ["controlState"] = control.ToString(),
            };
        }

        /// <summary>
        /// The control a craft on rails has by its saved parts, or null when they
        /// cannot be read or one of them is a mod's own kind of control part, whose
        /// rule only that mod knows.
        /// </summary>
        private static VesselControlState? SavedControlOf(Vessel vessel, bool connected)
        {
            var saved = vessel.protoVessel?.protoPartSnapshots;
            if (saved == null)
            {
                return null;
            }
            var parts = new List<SavedControlPart>();
            foreach (var pps in saved)
            {
                var prefab = pps?.partInfo?.partPrefab;
                if (prefab == null)
                {
                    return null;
                }
                foreach (var (module, built) in ProtoVesselTopology.ModulesOf(pps!))
                {
                    if (built is not ICommNetControlSource)
                    {
                        continue;
                    }
                    if (built.GetType() == typeof(ModuleCommand))
                    {
                        parts.Add(SavedCommand((ModuleCommand)built, module.moduleValues, pps!, prefab, saved));
                        continue;
                    }
                    if (built.GetType() != typeof(KerbalSeat))
                    {
                        return null;
                    }
                    parts.Add(SavedSeat(module.moduleValues, saved));
                }
            }
            return SavedControl.Of(parts, connected, HighLogic.CurrentGame.Parameters.CustomParams<CommNetParams>().requireSignalForControl);
        }

        private static SavedControlPart SavedCommand(ModuleCommand built, ConfigNode values, ProtoPartSnapshot pps, Part prefab, List<ProtoPartSnapshot> craft)
        {
            var warping = TimeWarp.CurrentRate > 1f && TimeWarp.WarpMode == TimeWarp.Modes.HIGH;
            var part = new SavedControlPart
            {
                Supplied = built.resHandler.inputResources.TrueForAll(input => Holds(craft, pps, input)),
                Hibernating = SavedFlag(values, "hibernation", built.hibernation) || (warping && SavedFlag(values, "hibernateOnWarp", built.hibernateOnWarp)),
                MinimumCrew = built.minimumCrew,
                Seats = ProtoVesselTopology.SeatCapacity(pps, prefab),
                RequiresPilot = built.requiresPilot,
                RemoteControl = built.remoteControl,
                RequiresTelemetry = built.requiresTelemetry,
            };
            foreach (var member in pps.protoModuleCrew ?? new List<ProtoCrewMember>())
            {
                if (!member.inactive && member.HasEffect<FullVesselControlSkill>())
                {
                    part.Pilots++;
                }
                if (member.type == ProtoCrewMember.KerbalType.Tourist)
                {
                    continue;
                }
                part.Crew++;
                if (!member.inactive)
                {
                    part.ActiveCrew++;
                }
            }
            return part;
        }

        private static SavedControlPart SavedSeat(ConfigNode values, List<ProtoPartSnapshot> craft)
        {
            var sitting = uint.TryParse(values.GetValue("occupantID"), out var id)
                ? craft.Find(pps => pps != null && pps.flightID == id)?.protoModuleCrew
                : null;
            var occupant = sitting != null && sitting.Count > 0 ? sitting[0] : null;
            var active = occupant != null && !occupant.inactive;
            return new SavedControlPart
            {
                Seat = true,
                OccupantActive = active,
                Pilots = active && occupant!.HasEffect<FullVesselControlSkill>() ? 1 : 0,
            };
        }

        private static bool SavedFlag(ConfigNode values, string name, bool built) =>
            bool.TryParse(values.GetValue(name), out var saved) ? saved : built;

        /// <summary>Whether the saved craft holds any of <paramref name="input"/> where <paramref name="user"/> can draw it.</summary>
        private static bool Holds(List<ProtoPartSnapshot> craft, ProtoPartSnapshot user, ModuleResource input)
        {
            if (input.rate <= 0.0 || (CheatOptions.InfiniteElectricity && input.name == "ElectricCharge"))
            {
                return true;
            }
            foreach (var pps in craft)
            {
                if (pps == null || (input.flowMode == ResourceFlowMode.NO_FLOW && pps != user))
                {
                    continue;
                }
                if (pps.resources.Exists(res => res.resourceName == input.name && res.flowState && res.amount > 0.0))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>
        /// The <c>vessel.crew</c> roster + capacity (G-13 additive growth of the
        /// count-only channel). <c>Vessel.GetVesselCrew()</c> (verified: returns
        /// <c>List&lt;ProtoCrewMember&gt;</c>) walked per member for
        /// <c>name</c>/<c>trait</c>/<c>experienceLevel</c> (public fields) plus the
        /// <c>type</c> (<c>KerbalType</c>) and <c>rosterStatus</c>
        /// (<c>RosterStatus</c>) enums captured as string names;
        /// <c>Vessel.GetCrewCapacity()</c> (verified: returns <c>int</c>) for the
        /// seat count.
        /// </summary>
        /// <summary>
        /// Every part-hosted cargo hold on the vessel.
        ///
        /// <para>Parts only. A kerbal's own two slots ride on the crew group
        /// instead, beside the trait and experience level that decide whether
        /// they may act, because "what is aboard" and "who can do this now"
        /// are read at different moments by different surfaces.</para>
        /// </summary>
        private static Dictionary<string, object?> BuildInventories(Vessel vessel)
        {
            var stores = new List<object?>();
            var parts = vessel.parts;
            if (parts != null)
            {
                foreach (var part in parts)
                {
                    var inventory = part?.FindModuleImplementing<ModuleInventoryPart>();
                    if (inventory == null)
                    {
                        continue;
                    }

                    var row = new Dictionary<string, object?>
                    {
                        ["partId"] = part!.flightID.ToString(),
                        ["partName"] = GameWords.PartTitle(part.partInfo),
                    };
                    AddInventoryFields(row, inventory);
                    stores.Add(row);
                }
            }

            return new Dictionary<string, object?> { ["stores"] = stores };
        }

        /// <summary>
        /// The holds of a craft that is not loaded, as it was saved: each saved part
        /// whose prefab has an inventory, with that prefab's slots and limits. Null when
        /// any of them cannot be read, since a list missing one reads as a craft without it.
        /// </summary>
        private static Dictionary<string, object?>? BuildSavedInventories(Vessel vessel)
        {
            var parts = vessel.protoVessel?.protoPartSnapshots;
            if (parts == null)
            {
                return null;
            }

            var stores = new List<object?>();
            foreach (var part in parts)
            {
                var prefab = part?.partInfo?.partPrefab;
                if (prefab == null)
                {
                    return null;
                }

                var inventory = prefab.FindModuleImplementing<ModuleInventoryPart>();
                if (inventory == null)
                {
                    continue;
                }

                var stored = SavedPartReads.StoredParts(part!.modules?.Find(m => m?.moduleName == inventory.moduleName)?.moduleValues);
                if (stored == null)
                {
                    return null;
                }

                var row = new Dictionary<string, object?>
                {
                    ["partId"] = part.flightID.ToString(),
                    ["partName"] = GameWords.PartTitle(part.partInfo),
                };
                AddInventoryFields(row, inventory, stored, null);
                stores.Add(row);
            }

            return new Dictionary<string, object?> { ["stores"] = stores };
        }

        private static Dictionary<string, object?> BuildCrew(Vessel vessel)
        {
            var members = new List<object?>();
            var roster = vessel.GetVesselCrew();
            var seats = ReadCrewSeats(vessel);
            if (roster != null)
            {
                foreach (var member in roster)
                {
                    if (member == null)
                    {
                        continue;
                    }

                    var crewRow = new Dictionary<string, object?>
                    {
                        ["name"] = member.name,
                        ["trait"] = member.trait,
                        ["experienceLevel"] = member.experienceLevel,
                        ["type"] = member.type.ToString(),
                        ["rosterStatus"] = member.rosterStatus.ToString(),
                    };
                    if (member.name != null && seats.TryGetValue(member.name, out var seat))
                    {
                        crewRow["partId"] = seat.Id;
                        crewRow["partTitle"] = seat.Title;
                        crewRow["movesLeavingNoControl"] = KspCrewTransfer.MovesLeavingNoControl(vessel, member);
                    }
                    /*
                     * What this kerbal is personally carrying, read from their
                     * own inventory module rather than from an EVA part. A
                     * SEATED kerbal still has one: KerbalInventoryModule is on
                     * the ProtoCrewMember itself, so this works in flight
                     * without anyone going outside, which is the whole point
                     * for a command centre that cannot send anyone outside.
                     */
                    AddInventoryFields(crewRow, member.KerbalInventoryModule);
                    members.Add(crewRow);
                }
            }

            return new Dictionary<string, object?>
            {
                ["capacity"] = vessel.GetCrewCapacity(),
                ["members"] = members,
            };
        }

        /// <summary>The part a kerbal is seated in: its <c>flightID</c> and its title.</summary>
        private readonly struct CrewSeat
        {
            public CrewSeat(string id, string title)
            {
                Id = id;
                Title = title;
            }

            public string Id { get; }
            public string Title { get; }
        }

        /// <summary>Which part each kerbal aboard sits in, by name, read off each part's own crew list.</summary>
        private static Dictionary<string, CrewSeat> ReadCrewSeats(Vessel vessel)
        {
            var seats = new Dictionary<string, CrewSeat>(StringComparer.Ordinal);
            try
            {
                var parts = vessel.parts;
                if (parts == null)
                {
                    return seats;
                }
                foreach (var part in parts)
                {
                    var crew = part?.protoModuleCrew;
                    if (crew == null)
                    {
                        continue;
                    }
                    foreach (var kerbal in crew)
                    {
                        if (kerbal?.name != null)
                        {
                            seats[kerbal.name] = new CrewSeat(part!.flightID.ToString(), GameWords.PartTitle(part.partInfo) ?? "");
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("crew seat read failed, omitting", ex);
            }
            return seats;
        }

        /// <summary>
        /// Writes an inventory module's slots, limits and contents onto a raw
        /// row, or leaves the row untouched when there is no module.
        ///
        /// <para>Absent and empty are kept distinct on purpose: a kerbal with
        /// no inventory module at all reports nothing here, while a kerbal
        /// carrying nothing reports an empty list. A consumer deciding whether
        /// someone can act needs to tell "holding none" from "cannot tell".</para>
        ///
        /// <para><c>volumeCapacity</c> is KSP's used volume and
        /// <c>packedVolumeLimit</c> its ceiling, which read the wrong way round
        /// from the names alone.</para>
        /// </summary>
        internal static void AddInventoryFields(
            IDictionary<string, object?> row, ModuleInventoryPart? inventory)
        {
            if (inventory == null)
            {
                return;
            }

            var held = new List<KeyValuePair<string, int>>();
            if (inventory.storedParts != null)
            {
                foreach (var entry in inventory.storedParts.Values)
                {
                    if (entry != null && !string.IsNullOrEmpty(entry.partName))
                    {
                        held.Add(new KeyValuePair<string, int>(entry.partName, entry.quantity));
                    }
                }
            }

            AddInventoryFields(row, inventory, held, inventory.volumeCapacity);
        }

        /// <summary>
        /// The same fields for a hold known to store <paramref name="held"/>.
        /// <paramref name="volumeUsed"/> is the module's own figure, or null to add it
        /// up from the parts held, as the game does when it loads the hold.
        /// </summary>
        private static void AddInventoryFields(
            IDictionary<string, object?> row, ModuleInventoryPart inventory, List<KeyValuePair<string, int>> held, float? volumeUsed)
        {
            var items = new List<object?>();
            var volume = 0f;
            foreach (var entry in held)
            {
                var available = PartLoader.getPartInfoByName(entry.Key);
                var packedVolume = available?.partPrefab
                    ?.FindModuleImplementing<ModuleCargoPart>()
                    ?.packedVolume;
                volume += (packedVolume ?? 0f) * entry.Value;
                items.Add(new Dictionary<string, object?>
                {
                    ["name"] = entry.Key,
                    ["title"] = GameWords.PartTitle(available),
                    ["quantity"] = entry.Value,
                    ["packedVolume"] = packedVolume,
                });
            }

            row["carrying"] = items;
            row["slots"] = inventory.InventorySlots;
            row["slotsUsed"] = held.Count;
            row["packedVolumeLimit"] = inventory.HasPackedVolumeLimit
                ? (object?)inventory.packedVolumeLimit
                : null;
            row["packedVolumeUsed"] = volumeUsed ?? volume;
            row["massLimit"] = inventory.HasMassLimit ? (object?)inventory.massLimit : null;
        }

        private static Dictionary<string, object?> BuildMisc(Vessel vessel)
        {
            var parts = vessel.parts;
            return new Dictionary<string, object?>
            {
                ["crewCount"] = vessel.GetCrewCount(),
                ["currentStage"] = vessel.currentStage,
                ["partCount"] = parts != null ? (int?)parts.Count : null,
            };
        }

        /// <summary>
        /// Mass and thrust (G-4) - the TWR / dead-reckoning-under-thrust
        /// foundation. <c>dryMass</c> is summed from <c>Part.mass</c> (which
        /// is itself the part's dry mass - <c>Part.resourceMass</c> is
        /// tracked separately by KSP), not derived from
        /// <c>vessel.totalMass</c> minus anything, since summing the
        /// per-part field neither needs nor risks a resource-mass mismatch.
        /// Thrust sums every <c>ModuleEngines</c> (covers
        /// <c>ModuleEnginesFX</c> too - confirmed via decompile that it
        /// subclasses <c>ModuleEngines</c>, so <c>GetModules&lt;ModuleEngines&gt;()</c>
        /// already returns both) across every part: <c>finalThrust</c> for
        /// current thrust (kN, zero when not firing), and <c>GetMaxThrust()</c>
        /// for available thrust - but only from engines that are actually
        /// <c>EngineIgnited &amp;&amp; !flameout</c>, so a shut-down or
        /// flamed-out stage's rated thrust doesn't inflate "what can this
        /// vessel produce right now."
        /// </summary>
        /// <summary>
        /// <paramref name="thrustObserver"/> is fed the thrust this method
        /// already measures, and answers with the two latched instants that
        /// describe it over time. The walk stays here; the state machine is
        /// pure and lives in <c>Sitrep.Host</c>, same split as
        /// <see cref="BurnTiming"/>.
        /// </summary>
        private static Dictionary<string, object?> BuildPropulsion(Vessel vessel, ThrustObserver thrustObserver, double ut)
        {
            var parts = vessel.parts;
            double dryMass = 0;
            double currentThrust = 0;
            double availableThrust = 0;
            double? massFlowTonnes = 0; // unknown once any engine's draw is
            var lit = new List<KeyValuePair<object, double>>();

            if (parts != null)
            {
                foreach (var part in parts)
                {
                    if (part == null)
                    {
                        continue;
                    }

                    dryMass += part.mass;

                    var engines = part.Modules != null ? part.Modules.GetModules<ModuleEngines>() : null;
                    if (engines == null)
                    {
                        continue;
                    }

                    foreach (var engine in engines)
                    {
                        if (engine == null)
                        {
                            continue;
                        }

                        currentThrust += engine.finalThrust;
                        if (engine.EngineIgnited && !engine.flameout)
                        {
                            var maxThrust = engine.GetMaxThrust();
                            availableThrust += maxThrust;
                            lit.Add(new KeyValuePair<object, double>(engine, maxThrust));
                            massFlowTonnes += EngineMassFlow.Of(engine, FuelUsage(vessel), EnginePower(vessel));
                        }
                    }
                }
            }

            // Thrust is only READABLE on a loaded, unpacked craft: an on-rails
            // vessel has no parts to walk and so reports nothing, which is a
            // fact about the simulation and not about the engines. Passing that
            // through as a genuine zero would latch a shutdown every time the
            // operator switched away from a burning craft.
            var measurable = vessel.loaded && !vessel.packed;
            thrustObserver.Observe(vessel.id.ToString(), ut, currentThrust, measurable);

            return new Dictionary<string, object?>
            {
                ["totalMass"] = vessel.totalMass,
                ["dryMass"] = dryMass,
                ["currentThrust"] = currentThrust,
                ["availableThrust"] = availableThrust,
                ["availableThrustKnown"] = true,
                ["thrustStartedUt"] = thrustObserver.ThrustStartedUt,
                ["lastThrustEndUt"] = thrustObserver.LastThrustEndUt,
                ["massFlow"] = measurable ? massFlowTonnes * 1000.0 : null,
                ["thrustBuildUp"] = EngineThrottleResponses.Rows(lit, availableThrust),
            };
        }

        /// <summary>
        /// KSP's <c>VesselValues.FuelUsage</c> multiplier, read the way
        /// <c>ModuleEngines.CalculateThrust</c> reads it: a zero means unmodified.
        /// </summary>
        private static double FuelUsage(Vessel vessel)
        {
            var usage = vessel.VesselValues != null ? vessel.VesselValues.FuelUsage.value : 1f;
            return usage == 0f ? 1.0 : usage;
        }

        /// <summary>KSP's <c>VesselValues.EnginePower</c> multiplier, which every engine's <c>finalThrust</c> carries.</summary>
        private static double EnginePower(Vessel vessel) =>
            vessel.VesselValues != null ? vessel.VesselValues.EnginePower.value : 1.0;

        /// <summary>
        /// Planned burns (G-7) - null (not an empty list) whenever the
        /// vessel has no maneuver nodes queued, which is the common case;
        /// present whenever the player (or MechJeb, or a script) has queued
        /// at least one. <c>ManeuverNode.DeltaV</c> is in the node's own
        /// radial/normal/prograde frame, and the axis order is not the one
        /// the field name suggests: x=radial, y=normal, z=prograde.
        /// Established by decompile, and easy to get backwards. <c>solver.maneuverNodes</c> is already
        /// ordered by <c>UT</c> (the order the player queued them / the
        /// order they'll execute).
        /// </summary>
        private static List<object?>? BuildManeuverNodes(IList<Sitrep.Contract.ManeuverNode>? plan)
        {
            // Whatever the ELECTED provider answered, never patchedConicSolver
            // directly. Stock's own solver reaches here through
            // StockManeuverPlanBackend, the capability's vanilla, so nothing in
            // this file knows or cares which planner answered.
            if (plan == null)
            {
                // No planner at all, which is not the same fact as no burns and
                // is a state stock reaches on its own (an un-upgraded Tracking
                // Station leaves patchedConicSolver null). Omitting the group
                // is how that travels; the planner id below is what lets the
                // mapper tell it apart from an empty plan.
                return null;
            }

            var list = new List<object?>(plan.Count);
            foreach (var node in plan)
            {
                if (node == null)
                {
                    continue;
                }

                list.Add(new Dictionary<string, object?>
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
                    ["frame"] = node.Frame == null ? null : node.Frame.Value.ToString(),
                    ["patches"] = node.Patches.ConvertAll(PatchToRaw),
                });
            }

            return list;
        }

        /// <summary>
        /// The M3 R3 <c>trackingStation.catalog</c> roster capture-add's raw per-vessel
        /// entry (primitives only, same discipline as every other Build*
        /// helper in this class): id/name/vesselType/situation/mainBody, plus
        /// the VesselCatalog crew/comms capture-add (crewCount/crewCapacity/
        /// commsConnected/commsControlSource), plus the vessel's own orbital
        /// elements (see <see cref="AddRosterOrbitFields"/>).
        /// <c>mainBody</c> is the raw body name (not yet resolved to an
        /// index -- <c>SystemViewProvider.BuildTrackingStationCatalog</c> resolves it
        /// against <c>snapshot.Values["bodies"]</c>, same two-step pattern
        /// <c>BuildIdentity</c>'s <c>parentBody</c> already uses), read off
        /// <c>orbitDriver.orbit.referenceBody</c> directly (never the
        /// computed <c>Vessel.mainBody</c> property, which NREs when
        /// <c>orbitDriver</c> is null -- e.g. a vessel that hasn't finished
        /// spawning yet -- see this class's doc comment).
        ///
        /// <para>This runs for every known vessel each tick -- unlike
        /// <see cref="BuildCrew"/>/<see cref="BuildComms"/> above, which only
        /// ever see the (always-loaded) active vessel -- so most calls here
        /// are against an unloaded vessel. Both the crew and comms reads are
        /// therefore their own try/catch, defaulting to a null field rather
        /// than letting one bad vessel (mid-unload, a scene-transition race
        /// on a CommNet graph node that hasn't settled yet) take out this
        /// vessel's entire roster entry -- or, since the caller has no
        /// per-vessel guard of its own, the whole <c>Sample()</c> capture for
        /// the tick. Debris/asteroid/Unknown-type vessels are not a "bad
        /// vessel" case for comms -- see <see cref="AddRosterCommsFields"/>'s
        /// own doc comment: those three types never get a CommNet node at
        /// all, by design, so their null comms fields are an expected steady
        /// state, not a caught failure.</para>
        /// </summary>
        /// <summary>
        /// One kerbal outside a craft, for the <c>eva.crew</c> channel, or null
        /// when a loaded vessel carries no <c>KerbalEVA</c> to read.
        ///
        /// <para>The suit state lives on the <c>KerbalEVA</c> PartModule, not on
        /// <c>Vessel</c>, so everything below goes through the root part. A
        /// kerbal mid-spawn has no module yet and yields null rather than a row
        /// of nulls that would read as a kerbal with an empty tank.</para>
        ///
        /// <para>Only a loaded kerbal is asked about: a kerbal past physics range is
        /// not part of the craft being flown, so it has no row.</para>
        ///
        /// <para>Each read is its own try/catch for the same reason
        /// <see cref="BuildVesselRosterEntry"/>'s are: one bad kerbal must not
        /// take out the whole capture for the tick.</para>
        /// </summary>
        private static Dictionary<string, object?>? BuildEvaKerbalEntry(Vessel vessel)
        {
            KerbalEVA? eva;
            try
            {
                eva = vessel.rootPart != null
                    ? vessel.rootPart.FindModuleImplementing<KerbalEVA>()
                    : null;
            }
            catch
            {
                eva = null;
            }
            if (eva == null)
            {
                return null;
            }

            var entry = new Dictionary<string, object?>
            {
                ["kerbalVesselId"] = vessel.id.ToString(),
                ["name"] = GameWords.VesselName(vessel),
                ["situation"] = vessel.situation.ToString(),
            };
            AddEvaParent(entry, vessel);

            /* A tank with no capacity is one the game has not given this kerbal, so neither figure is
               reported: an amount of zero in a tank of zero would read as a kerbal who has run dry. */
            double? capacity = null;
            try
            {
                capacity = eva.FuelCapacity;
            }
            catch
            {
                capacity = null;
            }
            if (capacity is > 0)
            {
                TrySet(entry, "propellantAmount", () => (object?)eva.Fuel);
                TrySet(entry, "propellantCapacity", () => (object?)capacity);
            }
            TrySet(entry, "hasJetpack", () => (object?)eva.HasJetpack);
            TrySet(entry, "jetpackDeployed", () => (object?)eva.JetpackDeployed);
            TrySet(entry, "jetpackIsThrusting", () => (object?)eva.JetpackIsThrusting);
            TrySet(entry, "onALadder", () => (object?)eva.OnALadder);
            TrySet(entry, "lampOn", () => (object?)eva.lampOn);
            TrySet(entry, "focused", () => (object?)ReferenceEquals(vessel, ActiveVesselScope.Focused));
            TrySet(entry, "visorState", () => (object?)eva.VisorState.ToString());
            TrySet(entry, "willDieWithoutHelmet", () => (object?)eva.WillDieWithoutHelmet());
            TrySet(entry, "canSafelyRemoveHelmet", () => (object?)eva.CanSafelyRemoveHelmet());
            TrySet(entry, "helmetUnsafeReason", () => (object?)eva.HelmetUnsafeReason);
            TrySet(entry, "heldData", () => BuildEvaHeldData(vessel));
            TrySet(entry, "helmetOn", () =>
            {
                var crew = vessel.GetVesselCrew();
                return crew != null && crew.Count > 0 && crew[0] != null ? (object?)crew[0].hasHelmetOn : null;
            });
            try
            {
                AddInventoryFields(entry, vessel.rootPart.FindModuleImplementing<ModuleInventoryPart>());
            }
            catch
            {
                // The pack stays unread, which the wire says as null and not as empty.
            }

            return entry;
        }

        /// <summary>
        /// A kerbal outside a craft that is not loaded: who it is and which craft it left, and
        /// nothing of its suit, which only a loaded kerbal can be asked about.
        /// </summary>
        private static Dictionary<string, object?> BuildEvaUnloadedEntry(Vessel vessel)
        {
            var entry = new Dictionary<string, object?>
            {
                ["kerbalVesselId"] = vessel.id.ToString(),
                ["name"] = GameWords.VesselName(vessel),
            };
            AddEvaParent(entry, vessel);
            return entry;
        }

        /// <summary>
        /// Which craft a kerbal left, and whether the kerbal is within physics range of it. For a
        /// loaded kerbal that is the craft being loaded too. For one on rails it is the distance at
        /// which the game would load the two together, so the answer does not change when the
        /// player only looks at another craft. Neither is set where it cannot be told.
        /// </summary>
        private static void AddEvaParent(Dictionary<string, object?> entry, Vessel vessel)
        {
            if (!ActiveVesselScope.Book.TryParentOf(vessel.id, out var parentId))
            {
                return;
            }
            entry["parentVesselId"] = parentId.ToString();
            var parent = FlightGlobals.FindVessel(parentId);
            if (parent == null)
            {
                return;
            }
            TrySet(entry, VesselViewProvider.EvaNearParentKey, () =>
            {
                if (vessel.loaded)
                {
                    return parent.loaded;
                }
                if (vessel.mainBody == null || parent.mainBody != vessel.mainBody)
                {
                    return false;
                }
                double range = parent.vesselRanges.GetSituationRanges(vessel.situation).load;
                return (vessel.GetWorldPos3D() - parent.GetWorldPos3D()).sqrMagnitude <= range * range;
            });
        }

        /// <summary>
        /// The science results a kerbal on EVA is holding, read off the experiment and
        /// container modules of the kerbal's own parts (a surface sample and an EVA report
        /// are kept by the kerbal, not by the craft they left). An empty list is a kerbal
        /// holding none.
        /// </summary>
        private static object? BuildEvaHeldData(Vessel vessel)
        {
            var held = new List<object?>();
            if (vessel.parts == null)
            {
                return held;
            }

            foreach (var part in vessel.parts)
            {
                if (part == null || part.Modules == null)
                {
                    continue;
                }

                foreach (var experiment in part.Modules.GetModules<ModuleScienceExperiment>())
                {
                    AddHeldData(held, experiment.GetData());
                }

                foreach (var container in part.Modules.GetModules<ModuleScienceContainer>())
                {
                    AddHeldData(held, container.GetData());
                }
            }

            return held;
        }

        private static object? ToWire(List<EvaHeldData>? held)
        {
            if (held == null)
            {
                return null;
            }

            var wire = new List<object?>(held.Count);
            foreach (var item in held)
            {
                wire.Add(new Dictionary<string, object?>
                {
                    ["subjectId"] = item.SubjectId,
                    ["title"] = item.Title,
                    ["dataAmount"] = item.DataAmount,
                });
            }
            return wire;
        }

        /// <summary>
        /// The part modules the save holds for a vessel, for a vessel that is not loaded, or null
        /// when it has no saved state to read.
        /// </summary>
        private static List<SavedModule>? SavedModules(Vessel vessel)
        {
            var parts = vessel.protoVessel?.protoPartSnapshots;
            if (parts == null)
            {
                return null;
            }

            var modules = new List<SavedModule>();
            foreach (var part in parts)
            {
                if (part?.modules == null)
                {
                    continue;
                }

                foreach (var module in part.modules)
                {
                    if (module?.moduleValues == null)
                    {
                        continue;
                    }

                    var values = new Dictionary<string, string>();
                    foreach (ConfigNode.Value value in module.moduleValues.values)
                    {
                        values[value.name] = value.value;
                    }

                    var science = new List<Dictionary<string, string>>();
                    foreach (var node in module.moduleValues.GetNodes("ScienceData"))
                    {
                        var fields = new Dictionary<string, string>();
                        foreach (ConfigNode.Value value in node.values)
                        {
                            fields[value.name] = value.value;
                        }
                        science.Add(fields);
                    }

                    modules.Add(new SavedModule(module.moduleName, values, science));
                }
            }
            return modules;
        }

        private static void AddHeldData(List<object?> into, ScienceData[]? data)
        {
            if (data == null)
            {
                return;
            }

            foreach (var item in data)
            {
                if (item == null)
                {
                    continue;
                }

                into.Add(new Dictionary<string, object?>
                {
                    ["subjectId"] = item.subjectID,
                    ["title"] = item.title,
                    ["dataAmount"] = (double)item.dataAmount,
                });
            }
        }

        /// <summary>
        /// One planted flag, for the <c>surface.sites</c> channel. The name, place and moment
        /// come off the vessel, which is there whether or not it is loaded; the plaque and the
        /// planter live on the flag's own module, read live when it is loaded and from the save when not.
        /// </summary>
        private static Dictionary<string, object?> BuildSurfaceSiteEntry(Vessel vessel)
        {
            var entry = new Dictionary<string, object?>
            {
                ["siteId"] = vessel.id.ToString(),
                ["name"] = GameWords.VesselName(vessel),
            };
            TrySet(entry, "body", () => vessel.mainBody != null ? vessel.mainBody.bodyName : null);
            TrySet(entry, "latitude", () => (object?)vessel.latitude);
            TrySet(entry, "longitude", () => (object?)vessel.longitude);
            TrySet(entry, "plantedAt", () => (object?)vessel.launchTime);

            if (vessel.loaded)
            {
                var flag = vessel.rootPart != null ? vessel.rootPart.FindModuleImplementing<FlagSite>() : null;
                if (flag != null)
                {
                    TrySet(entry, "plantedBy", () => flag.placedBy);
                    TrySet(entry, "plaque", () => flag.PlaqueText);
                }
            }
            else
            {
                TrySet(entry, "plantedBy", () => SavedModuleReads.FlagValue(SavedModules(vessel), "placedBy"));
                TrySet(entry, "plaque", () => SavedModuleReads.FlagValue(SavedModules(vessel), "PlaqueText"));
            }

            return entry;
        }

        /// <summary>
        /// Set <paramref name="key"/> from <paramref name="read"/>, leaving it
        /// absent when the read throws. Absence is how "could not be read"
        /// reaches the wire; a caught failure must never become a zero or a
        /// false, which would read as a real measurement.
        /// </summary>
        private static void TrySet(
            Dictionary<string, object?> entry,
            string key,
            Func<object?> read
        )
        {
            try
            {
                entry[key] = read();
            }
            catch
            {
                // Deliberately absent: see this method's own doc comment.
            }
        }

        private static Dictionary<string, object?> BuildVesselRosterEntry(Vessel vessel)
        {
            var orbit = vessel.orbitDriver != null ? vessel.orbitDriver.orbit : null;
            var body = orbit?.referenceBody;

            var entry = new Dictionary<string, object?>
            {
                ["id"] = vessel.id.ToString(),
                ["name"] = GameWords.VesselName(vessel),
                ["vesselType"] = vessel.vesselType.ToString(),
                ["situation"] = vessel.situation.ToString(),
                ["mainBody"] = body != null ? body.bodyName : null,
            };

            AddRosterPlaceFields(entry, vessel);
            AddRosterCrewFields(entry, vessel);
            AddRosterCommsFields(entry, vessel);
            AddRosterOrbitFields(entry, orbit);

            return entry;
        }

        /// <summary>
        /// Where a vessel on the ground is: its named site and its latitude and
        /// longitude. A craft that is landed, splashed or pre-launch has a place
        /// on its body; one in flight or in orbit has none, because the point
        /// beneath it sweeps at orbital rate. Keys are left absent for such a
        /// craft and when the read throws, so an unread place never reaches the
        /// wire as a zero or an empty name.
        /// </summary>
        private static void AddRosterPlaceFields(Dictionary<string, object?> entry, Vessel vessel)
        {
            try
            {
                var onGround = vessel.situation == Vessel.Situations.LANDED
                    || vessel.situation == Vessel.Situations.SPLASHED
                    || vessel.situation == Vessel.Situations.PRELAUNCH;
                if (!onGround)
                {
                    return;
                }

                entry["latitude"] = vessel.latitude;
                entry["longitude"] = WrapLongitude(vessel.longitude);
                if (!string.IsNullOrEmpty(vessel.landedAt))
                {
                    entry["landedAt"] = GameWords.LaunchSiteName(vessel.landedAt);
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("roster place read failed for vessel " + vessel.id + ", omitting", ex);
                entry.Remove("latitude");
                entry.Remove("longitude");
                entry.Remove("landedAt");
            }
        }

        /// <summary>A longitude in degrees wrapped to (-180, 180], the range every geographic value on the wire uses.</summary>
        private static double WrapLongitude(double degrees)
        {
            var wrapped = degrees % 360.0;
            if (wrapped > 180.0)
            {
                return wrapped - 360.0;
            }
            if (wrapped <= -180.0)
            {
                return wrapped + 360.0;
            }
            return wrapped;
        }

        /// <summary>
        /// This vessel's own orbital elements, same raw key set (and same
        /// <c>SystemViewProvider.BuildOrbit</c> consumer) <see cref="BuildBodyEntry"/>
        /// uses for a body's orbit: the join key that positions a roster
        /// vessel, and a TrackingStation graph node keyed to it, client-side. Keys
        /// are omitted entirely (never emitted as explicit nulls) when
        /// <paramref name="orbit"/> is null, so <c>SystemViewProvider</c> maps
        /// the whole thing to a null <c>OrbitEntry</c> rather than an
        /// all-null one.
        /// </summary>
        private static void AddRosterOrbitFields(Dictionary<string, object?> entry, Orbit? orbit)
        {
            if (orbit == null)
            {
                return;
            }

            entry["sma"] = orbit.semiMajorAxis;
            entry["ecc"] = orbit.eccentricity;
            entry["inc"] = orbit.inclination;
            entry["lan"] = orbit.LAN;
            entry["argPe"] = orbit.argumentOfPeriapsis;
            entry["meanAnomalyAtEpoch"] = orbit.meanAnomalyAtEpoch;
            entry["epoch"] = orbit.epoch;
        }

        /// <summary>
        /// Crew count/capacity for one <see cref="BuildVesselRosterEntry"/>
        /// entry. <c>Vessel.GetCrewCount()</c>/<c>GetCrewCapacity()</c> (the
        /// same calls <see cref="BuildCrew"/>/<see cref="BuildMisc"/> use for
        /// the always-loaded active vessel) walk live <c>Part</c>s, which an
        /// unloaded vessel doesn't have -- so for an unloaded vessel this
        /// reads <c>Vessel.protoVessel</c> instead: <c>ProtoVessel.GetVesselCrew()</c>
        /// for the roster (count = its length), and the sum of each
        /// <c>ProtoPartSnapshot</c>'s prefab <c>CrewCapacity</c> for the seat
        /// count (there is no single proto-side capacity getter). Both fields
        /// stay null (never a fabricated zero) if the vessel is unloaded with
        /// no <c>protoVessel</c> yet, or if any read throws.
        /// </summary>
        private static void AddRosterCrewFields(Dictionary<string, object?> entry, Vessel vessel)
        {
            int? crewCount = null;
            int? crewCapacity = null;
            try
            {
                if (vessel.loaded)
                {
                    crewCount = vessel.GetCrewCount();
                    crewCapacity = vessel.GetCrewCapacity();
                }
                else
                {
                    var proto = vessel.protoVessel;
                    if (proto != null)
                    {
                        // Left null when the crew list is unreadable: a null
                        // list is "could not read", not "nobody aboard", and
                        // every other field here is careful to say so.
                        crewCount = proto.GetVesselCrew()?.Count;

                        var capacity = 0;
                        var protoParts = proto.protoPartSnapshots;
                        if (protoParts != null)
                        {
                            foreach (var pps in protoParts)
                            {
                                var prefab = pps?.partInfo?.partPrefab;
                                if (prefab != null)
                                {
                                    capacity += prefab.CrewCapacity;
                                }
                            }
                        }
                        crewCapacity = capacity;
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("roster crew read failed for vessel " + vessel.id + ", omitting", ex);
                crewCount = null;
                crewCapacity = null;
            }

            entry["crewCount"] = crewCount;
            entry["crewCapacity"] = crewCapacity;
        }

        /// <summary>
        /// Comms connectivity for one <see cref="BuildVesselRosterEntry"/>
        /// entry -- a new, direct read of stock <c>Vessel.connection</c>
        /// against every roster vessel, deliberately not routed through the
        /// active-vessel-only elected-backend <c>ICommsBackend</c>/<c>CommsElection</c>
        /// machinery (<see cref="BuildComms"/> above and <c>CommNetBackend</c>
        /// are that family; they only ever run against
        /// <see cref="ActiveVesselScope.Current"/>). Stock CommNet maintains its
        /// graph for every vessel regardless of load state, so this can read
        /// a background vessel's link -- but <c>CommNetBackend.Connection</c>'s
        /// own doc comment warns that <c>connection</c>/<c>ControlPath</c> can
        /// dereference torn-down state and NRE during a scene-transition
        /// settle window; both fields stay null (never a fabricated "no
        /// link") if that happens here, or if CommNet has no connection
        /// object for this vessel at all.
        ///
        /// <para><b>Verified (decompile, <c>CommNet.CommNetVessel.OnStart</c>):</b>
        /// a null <c>vessel.connection</c> is not only the rare scene-transition
        /// race described above -- it is the permanent, by-design state for
        /// three <c>VesselType</c>s. <c>CommNetVessel.OnStart</c> only assigns
        /// <c>vessel.connection = this</c> when <c>vesselType != Flag</c>,
        /// <c>vesselType &gt; Unknown</c>, and <c>vesselType != DeployedSciencePart</c>
        /// -- so <c>Debris</c>, <c>SpaceObject</c> (asteroids/comets) and
        /// <c>Unknown</c> (ordinals 0/1/2, all &lt;= <c>Unknown</c>) never get a
        /// <c>CommNetVessel</c> attached at all. A debris or asteroid roster
        /// entry therefore reports <c>commsConnected</c>/<c>commsControlSource</c>
        /// as null on every tick of its life, not just an occasional unsettled
        /// one -- this is the common case for those two vessel types, not an
        /// edge case.</para>
        /// </summary>
        private static void AddRosterCommsFields(Dictionary<string, object?> entry, Vessel vessel)
        {
            bool? connected = null;
            string? controlSource = null;
            int? routeHops = null;
            try
            {
                var conn = vessel.connection;
                if (conn != null)
                {
                    connected = FleetLinkReader.Shared.Read(vessel, CommsCoreUplink.SignalDelayConfig, Planetarium.GetUniversalTime());
                    /* The control level is the craft's persisted control state, which
                       the game recomputes only while the craft is loaded, so for any
                       other craft it is a stale value and is left absent. */
                    controlSource = vessel.loaded ? RosterControlSource.For(conn.GetControlLevel()) : null;
                    /* The same hops the craft's signal delay is measured over. */
                    routeHops = connected == true
                        ? CraftRoute.HopsHome(FleetCommsReader.ReadVesselRoute(vessel, CommsCoreUplink.SignalDelayConfig))
                        : null;
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("roster comms read failed for vessel " + vessel.id + ", omitting", ex);
                connected = null;
                controlSource = null;
                routeHops = null;
            }

            entry["commsConnected"] = connected;
            entry["commsControlSource"] = controlSource;
            entry[CraftRoute.Fact] = routeHops;
        }

        /// <summary>
        /// A vessel's discovery level, read defensively: a vessel with no
        /// discovery record is one the game created for the player, so it reads
        /// as owned.
        /// </summary>
        private static DiscoveryLevels DiscoveryLevelOf(Vessel vessel)
        {
            try
            {
                return vessel.DiscoveryInfo != null ? vessel.DiscoveryInfo.Level : DiscoveryLevels.Owned;
            }
            catch (Exception)
            {
                return DiscoveryLevels.Owned;
            }
        }

        /// <summary>
        /// The <c>target.available</c> raw group -- the list of everything the
        /// active vessel could target right now. Built generically: enumerate
        /// candidate <c>ITargetable</c>s from the game (vessels, bodies, and
        /// docking ports on loaded in-range vessels) and classify each by
        /// concrete type into a kind + stable id, rather than three hardcoded
        /// per-kind passes -- so a modded ITargetable falls through to "Other"
        /// with no code change. Filters the same vessel types the fork's
        /// <c>tar.availableVessels</c> did (Flag/EVA/Debris/Unknown) plus the
        /// active vessel itself; keeps SpaceObject (asteroids/comets). Each
        /// entry carries a metric <c>distance</c> to the active vessel (a
        /// coarse picker sort aid, not a HUD value) and <c>isCurrent</c> (== the
        /// target <c>vessel.target</c> reports). The host-side
        /// <c>SystemViewProvider.BuildTargetAvailable</c> maps the string enums
        /// to ordinals; this producer emits the raw shapes, mirroring
        /// <see cref="BuildVesselRosterEntry"/>.
        /// </summary>
        private static Dictionary<string, object?> BuildTargetAvailable(Vessel active, ITargetable? current)
        {
            var entries = new List<object?>();
            var activeTransform = active.GetTransform();
            Vector3d? activePos = activeTransform != null ? (Vector3d)activeTransform.position : (Vector3d?)null;

            double? DistanceTo(ITargetable t)
            {
                if (activePos == null)
                {
                    return null;
                }
                var tf = t.GetTransform();
                return tf != null ? (double?)((Vector3d)tf.position - activePos.Value).magnitude : null;
            }

            var vessels = FlightGlobals.Vessels;
            if (vessels != null)
            {
                foreach (var v in vessels)
                {
                    if (v == null || ReferenceEquals(v, active) || IsFilteredTargetVesselType(v.vesselType)
                        || !OrbitKnowledge.Known(DiscoveryLevelOf(v)))
                    {
                        continue;
                    }

                    var seen = new Dictionary<string, object?>
                    {
                        ["kind"] = "Vessel",
                        ["name"] = GameWords.VesselName(v),
                        ["vesselId"] = v.id.ToString(),
                        ["vesselType"] = v.vesselType.ToString(),
                        ["situation"] = v.situation.ToString(),
                        ["distance"] = DistanceTo(v),
                        ["isCurrent"] = ReferenceEquals(current, v),
                        // Loaded beside the active vessel, which is the game's own physics range: the one case where it sees the other as it is.
                        ["inRange"] = v.loaded,
                    };
                    // Its orbit as it stands is read only for a vessel the active one sees. Any other is known by what it was told.
                    if (v.loaded)
                    {
                        var orbit = v.orbitDriver != null ? v.orbitDriver.orbit : null;
                        seen["mainBody"] = orbit?.referenceBody != null ? orbit.referenceBody.bodyName : null;
                        AddRosterOrbitFields(seen, orbit);
                    }
                    entries.Add(seen);

                    // Docking ports on LOADED vessels only -- enumerating every
                    // part on every unloaded vessel is neither cheap nor useful,
                    // and only loaded ports are in physics/docking range.
                    if (v.loaded)
                    {
                        foreach (var node in v.FindPartModulesImplementing<ModuleDockingNode>())
                        {
                            if (node == null || node.part == null)
                            {
                                continue;
                            }
                            entries.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "Part",
                                ["name"] = node.GetName(),
                                ["vesselId"] = v.id.ToString(),
                                ["partId"] = node.part.flightID,
                                ["vesselType"] = v.vesselType.ToString(),
                                ["distance"] = DistanceTo(node),
                                ["isCurrent"] = ReferenceEquals(current, node),
                            });
                        }
                    }
                }
            }

            var bodies = FlightGlobals.Bodies;
            if (bodies != null)
            {
                for (var i = 0; i < bodies.Count; i++)
                {
                    var b = bodies[i];
                    if (b == null)
                    {
                        continue;
                    }
                    entries.Add(new Dictionary<string, object?>
                    {
                        // i is the trackingStation.bodies index (BuildBodyEntry
                        // enumerates FlightGlobals.Bodies in the SAME order).
                        ["kind"] = "Body",
                        ["name"] = b.GetName(),
                        ["bodyIndex"] = i,
                        ["distance"] = DistanceTo(b),
                        ["isCurrent"] = ReferenceEquals(current, b),
                    });
                }
            }

            return new Dictionary<string, object?> { ["entries"] = entries };
        }

        /// <summary>
        /// The vessel types the available-targets list drops (same filter the
        /// fork's <c>tar.availableVessels</c> applied): flags, EVA kerbals,
        /// debris, and unclassified. SpaceObject (asteroids/comets) is
        /// deliberately kept.
        /// </summary>
        private static bool IsFilteredTargetVesselType(VesselType type) =>
            type == VesselType.Flag
            || type == VesselType.EVA
            || type == VesselType.Debris
            || type == VesselType.Unknown;

        /// <summary>
        /// The M3 R3 <c>vessel.dock</c> capture-add's raw group -- docking
        /// alignment between the active vessel's nearest free (not currently
        /// docked/disabled) <see cref="ModuleDockingNode"/> and the
        /// currently-targeted docking port. Null (the group omitted
        /// entirely, via <see cref="TryBuildGroup"/>'s try/catch-and-omit)
        /// whenever docking isn't relevant right now: nothing targeted, the
        /// target isn't itself a docking port (<c>ITargetable</c> also
        /// covers vessels/bodies/waypoints -- see <see cref="BuildTarget"/>'s
        /// doc comment), or this vessel has no port free to dock with.
        ///
        /// <para>"Nearest free port" (rather than e.g. the vessel's
        /// reference-transform part) is the pragmatic reading of "the
        /// vessel's controlling/reference docking port": KSP has no single
        /// "the docking port" concept for a vessel that may carry several --
        /// picking the one physically closest to the target is the port a
        /// player doing a real rendezvous is actually about to use.
        /// A port that is shut off (<c>ModuleDockingNode.state == "Disabled"</c>)
        /// or docked to a craft other than the target is excluded; one already acquiring or docked to the target stays, so
        /// the channel keeps reporting through the dock and carries each port's
        /// state.</para>
        ///
        /// <para><see cref="ModuleDockingNode.GetFwdVector"/> is used for
        /// <c>forwardDot</c> and <c>ownPortForward</c>: it is the API KSP itself
        /// exposes for "which way does this docking port face". It returns
        /// <c>nodeTransform.forward</c>, and <see cref="ModuleDockingNode.GetTransform"/>
        /// returns that same <c>nodeTransform</c> (both read from the decompile), so
        /// the port frame <c>relativePosition</c> is given in and the facing the dot
        /// and the axes carry are one and the same.</para>
        ///
        /// <para>KSP clears the target as the ports dock, so the pair last
        /// approached is kept in <see cref="DockPairs"/> and reported through
        /// the capture, the join and the release; see
        /// <see cref="DockPairMemory{TPort}"/>.</para>
        /// </summary>
        private static Dictionary<string, object?>? BuildDock(Vessel vessel, ITargetable? target)
        {
            ModuleDockingNode? ownPort;
            ModuleDockingNode? targetPort = target as ModuleDockingNode;
            if (targetPort != null)
            {
                ownPort = NearestOwnPort(vessel, targetPort);
                if (ownPort != null)
                {
                    DockPairs.Seen(ownPort, targetPort);
                }
            }
            else
            {
                if (target != null)
                {
                    // A target that is not a port replaces the pair last approached.
                    DockPairs.Forget();
                    return null;
                }

                // The game clears the target as the ports dock, so the pair last
                // approached is recalled while the own port is in a stage of the
                // dock. With no pair known nothing is reported.
                var pair = DockPairs.Recall(
                    node => node.state,
                    node => node != null && node.part != null && node.part.vessel == vessel,
                    node => node != null && node.part != null);
                if (pair == null)
                {
                    return null;
                }

                ownPort = pair.Value.Own;
                targetPort = pair.Value.Target;
            }

            if (ownPort == null || targetPort == null)
            {
                // Nothing targeted that is a docking port, or this vessel has no
                // port that is not shut off -- nothing to report.
                return null;
            }

            var targetTransform = targetPort.GetTransform();
            if (targetTransform == null)
            {
                return null;
            }

            var ownTransform = ownPort.GetTransform();
            if (ownTransform == null)
            {
                return null;
            }

            var worldPos = (Vector3d)targetTransform.position - (Vector3d)ownTransform.position;
            var worldVel = (Vector3d)targetPort.GetObtVelocity() - (Vector3d)ownPort.GetObtVelocity();
            var relPos = ToPortFrame(ownTransform, worldPos);
            // The velocity the game reports for the pair is sampled at one instant and runs several
            // times under the real closing rate, so the slope of the ports' positions over a window
            // is used once it holds enough samples, taken in world axes and turned into the port's.
            DockHistory.Add(
                LoadedApproach.TrackKey(
                    vessel.id.ToString(),
                    ownTransform.GetInstanceID(),
                    targetPort.vessel != null ? targetPort.vessel.id.ToString() : null,
                    targetPort.part != null ? (uint?)targetPort.part.persistentId : null),
                Planetarium.GetUniversalTime(),
                new[] { worldPos.x, worldPos.y, worldPos.z });
            var slope = DockHistory.Velocity();
            var relVel = slope != null
                ? ToPortFrame(ownTransform, new Vector3d(slope[0], slope[1], slope[2]))
                : ToPortFrame(ownTransform, worldVel);
            var forwardDot = (double)Vector3.Dot(ownPort.GetFwdVector(), targetPort.GetFwdVector());
            var targetLoaded = targetPort.vessel != null && targetPort.vessel.loaded;

            return new Dictionary<string, object?>
            {
                ["relativePosition"] = new[] { relPos.x, relPos.y, relPos.z },
                ["relativeVelocity"] = new[] { relVel.x, relVel.y, relVel.z },
                ["distance"] = relPos.magnitude,
                ["forwardDot"] = forwardDot,
                ["ownPortState"] = ownPort.state,
                ["targetPortState"] = targetPort.state,
                ["targetVesselPersistentId"] = targetPort.vessel != null ? (double?)targetPort.vessel.persistentId : null,
                ["targetPortPersistentId"] = targetPort.part != null ? (double?)targetPort.part.persistentId : null,
                ["ownPortRight"] = SceneAxis(ownTransform.right),
                ["ownPortUp"] = SceneAxis(ownTransform.up),
                ["ownPortForward"] = SceneAxis(ownPort.GetFwdVector()),
                ["targetLoaded"] = targetPort.vessel != null ? (bool?)targetPort.vessel.loaded : null,
                ["targetSasOn"] = targetLoaded ? (bool?)targetPort.vessel.ActionGroups[KSPActionGroup.SAS] : null,
                ["targetSasMode"] = targetLoaded && targetPort.vessel.Autopilot != null ? targetPort.vessel.Autopilot.Mode.ToString() : null,
                ["targetTranslating"] = targetLoaded ? (bool?)DockingModel.AnyTranslation(targetPort.vessel.ctrlState.X, targetPort.vessel.ctrlState.Y, targetPort.vessel.ctrlState.Z) : null,
                ["targetPortForward"] = SceneAxis(targetPort.GetFwdVector()),
                ["ownAngularVelocity"] = TurnRate(vessel),
                ["targetAngularVelocity"] = targetLoaded ? TurnRate(targetPort.vessel) : null,
            };
        }

        /// <summary>The vessel's turn in the scene axes as a rotation vector in revolutions per minute, from its root part's body. Null where the body is not there.</summary>
        private static double[]? TurnRate(Vessel vessel)
        {
            var body = vessel != null && vessel.rootPart != null ? vessel.rootPart.rb : null;
            if (body == null)
            {
                return null;
            }

            var perMinute = 60.0 / (2.0 * Math.PI);
            var w = body.angularVelocity;
            return new double[] { w.x * perMinute, w.y * perMinute, w.z * perMinute };
        }

        private static double[] SceneAxis(Vector3 v) => new double[] { v.x, v.y, v.z };

        /// <summary>
        /// The most the body's ground can stand above its datum: the game's own bound on its terrain,
        /// <c>PQS.radiusMax</c> less the sphere's radius, which is the sum of what each terrain modifier can add.
        /// Not <c>PQS.mapMaxHeight</c>, which is the scale of the terrain map and is exceeded on some bodies.
        /// Null where the game has not set the bound up, which it does when the body's terrain is first built.
        /// </summary>
        private static double? HighestTerrain(CelestialBody body)
        {
            var pqs = body.pqsController;
            if (pqs == null || !(pqs.radiusMax > pqs.radius))
            {
                return null;
            }

            return pqs.radiusMax - pqs.radius;
        }

        private static readonly ApproachTrack DockHistory = new ApproachTrack();

        private static readonly DockPairMemory<ModuleDockingNode> DockPairs = new DockPairMemory<ModuleDockingNode>();

        /// <summary>The vessel's docking port nearest <paramref name="targetPort"/> that is not shut off, or null.</summary>
        private static ModuleDockingNode? NearestOwnPort(Vessel vessel, ModuleDockingNode targetPort)
        {
            var targetTransform = targetPort.GetTransform();
            if (targetTransform == null)
            {
                return null;
            }

            ModuleDockingNode? ownPort = null;
            var bestDistanceSqr = double.MaxValue;
            var parts = vessel.parts;
            if (parts == null)
            {
                return null;
            }

            foreach (var part in parts)
            {
                if (part == null || part.Modules == null)
                {
                    continue;
                }

                var candidates = part.Modules.GetModules<ModuleDockingNode>();
                if (candidates == null)
                {
                    continue;
                }

                foreach (var candidate in candidates)
                {
                    if (candidate == null
                        || candidate.state == "Disabled"
                        || DockingModel.IsTiedToAnother(candidate.state, candidate.otherNode, targetPort))
                    {
                        continue;
                    }

                    var candidateTransform = candidate.GetTransform();
                    if (candidateTransform == null)
                    {
                        continue;
                    }

                    var distanceSqr = ((Vector3d)candidateTransform.position - (Vector3d)targetTransform.position).sqrMagnitude;
                    if (distanceSqr < bestDistanceSqr)
                    {
                        bestDistanceSqr = distanceSqr;
                        ownPort = candidate;
                    }
                }
            }

            return ownPort;
        }

        private static Vector3d ToPortFrame(Transform port, Vector3d world)
        {
            var (x, y, z) = DockingModel.ToPortFrame(
                (world.x, world.y, world.z),
                Axis(port.right),
                Axis(port.up),
                Axis(port.forward));
            return new Vector3d(x, y, z);
        }

        private static (double, double, double) Axis(Vector3 v) => (v.x, v.y, v.z);

        /// <summary>
        /// The <c>vessel.surface</c> raw group: biome, landedAt and
        /// heightFromTerrain, for the LandingStatus widget. Null only when there
        /// is no reference body yet (mirrors <see cref="BuildAttitude"/>'s
        /// guard). The height is present only when KSP measured it this frame or
        /// its terrain model gave it (see <see cref="LandingModel.MeasuredHeightFromTerrain"/>),
        /// whatever the situation: KSP's orbiting is a periapsis-above-datum
        /// test, which an airless-body descent passes while inside the terrain.
        /// </summary>
        private static Dictionary<string, object?>? BuildSurface(Vessel vessel, Orbit? orbit, double? lowestPointHeight)
        {
            var body = orbit?.referenceBody;
            if (body == null)
            {
                return null;
            }

            string? biome = null;
            if (body.BiomeMap != null)
            {
                // CBAttributeMapSO.GetAtt expects RADIANS (confirmed via
                // decompile: it divides lat by Math.PI, not 180) -- vessel
                // lat/long are in degrees, same convention as every other
                // lat/long this class reads.
                var latRad = vessel.latitude * Math.PI / 180.0;
                var lonRad = vessel.longitude * Math.PI / 180.0;
                var attribute = body.BiomeMap.GetAtt(latRad, lonRad);
                biome = attribute != null ? attribute.name : null;
            }

            return new Dictionary<string, object?>
            {
                ["biome"] = biome,
                // Empty string means "landed/splashed somewhere with no
                // named site" -- null it out rather than ship a wire value
                // that's indistinguishable from "not present at all".
                ["landedAt"] = string.IsNullOrEmpty(vessel.landedAt) ? null : vessel.landedAt,
                ["heightFromTerrain"] = lowestPointHeight,
            };
        }

        /// <summary>
        /// The single read of KSP's <c>heightFromTerrain</c>, the height of the
        /// root part's origin; see <see cref="LandingModel.MeasuredHeightFromTerrain"/>.
        /// </summary>
        private static double? MeasuredHeightFromTerrain(Vessel vessel)
        {
            var body = vessel.mainBody;
            double? terrain = body != null
                ? body.TerrainAltitude(vessel.latitude, vessel.longitude, allowNegative: true)
                : (double?)null;
            var overSea = body != null && terrain.HasValue && LandingModel.IsOverSea(body.ocean, terrain.Value);
            return LandingModel.MeasuredHeightFromTerrain(
                vessel.loaded, vessel.packed, vessel.heightFromTerrain, vessel.altitude, overSea, terrain);
        }

        /// <summary>
        /// <see cref="LowestPointFromTerrain"/> off the measured root height, or
        /// nulls when the geometry walk threw.
        /// </summary>
        private static (double? height, double? touchdownLimit, double? sinkLimit, double? hangingLimit) LowestPointOrNull(Vessel vessel)
        {
            try
            {
                return LowestPointFromTerrain(vessel, MeasuredHeightFromTerrain(vessel));
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("lowest-point height read failed, omitting", ex);
                return (null, null, null, null);
            }
        }

        /// <summary>
        /// The height of the vessel's lowest point above the terrain: the root
        /// origin's measured height, lowered by how far the vessel's geometry
        /// reaches below that origin along the local up. With it, the speed the
        /// parts at that point survive meeting the ground at.
        /// </summary>
        private static (double? height, double? touchdownLimit, double? sinkLimit, double? hangingLimit) LowestPointFromTerrain(Vessel vessel, double? rootHeight)
        {
            if (rootHeight == null || vessel.parts == null || vessel.vesselTransform == null)
            {
                return (null, null, null, null);
            }

            var root = vessel.vesselTransform.position;
            Vector3 up = FlightGlobals.getUpAxis(vessel.mainBody, root);
            var offsets = new List<double>();
            var reaches = new List<(double lowestOffset, double crashTolerance)>();
            var pieces = new List<(double lowestOffset, bool tyre, double? limit)>();
            for (int i = 0; i < vessel.parts.Count; i++)
            {
                var part = vessel.parts[i];
                int before = offsets.Count;
                int tyres = AddLowestOffsets(part, root, up, offsets);
                bool rolls = tyres > 0 && part.FindModuleImplementing<ModuleWheelBase>() is ModuleWheelBase wheel
                    && wheel.wheelType != WheelType.LEG;
                double? tyreLimit = rolls ? TyreDamageSpeed(part) : null;
                for (int j = before; j < offsets.Count; j++)
                {
                    reaches.Add((offsets[j], part.crashTolerance));
                    bool tyre = rolls && j < before + tyres;
                    pieces.Add((offsets[j], tyre, tyre ? tyreLimit : rolls ? (double?)null : part.crashTolerance));
                }
            }

            var sinkLimit = LandingModel.TouchdownSinkLimit(pieces);
            double? hangingLimit = sinkLimit == null && vessel.mainBody.atmosphere ? HangingTouchdownLimit(vessel, root) : null;
            return (LandingModel.LowestPointHeight(rootHeight.Value, offsets), LandingModel.TouchdownLimit(reaches), sinkLimit, hangingLimit);
        }

        /// <summary><see cref="LandingModel.TouchdownLimit"/> for the attitude the craft's armed and open canopies will hang it in, or null with none.</summary>
        private static double? HangingTouchdownLimit(Vessel vessel, Vector3 root)
        {
            var centre = (Vector3)vessel.CoM;
            var canopies = new List<(double x, double y, double z)>();
            for (int i = 0; i < vessel.parts.Count; i++)
            {
                var part = vessel.parts[i];
                if (CarriesCanopy(part))
                {
                    var arm = part.transform.position - centre;
                    canopies.Add((arm.x, arm.y, arm.z));
                }
            }
            if (!(LandingModel.HangingUp(canopies) is var (x, y, z)))
            {
                return null;
            }

            var up = new Vector3((float)x, (float)y, (float)z);
            var offsets = new List<double>();
            var reaches = new List<(double lowestOffset, double crashTolerance)>();
            for (int i = 0; i < vessel.parts.Count; i++)
            {
                var part = vessel.parts[i];
                int before = offsets.Count;
                AddLowestOffsets(part, root, up, offsets);
                for (int j = before; j < offsets.Count; j++)
                {
                    reaches.Add((offsets[j], part.crashTolerance));
                }
            }
            return LandingModel.TouchdownLimit(reaches);
        }

        /// <summary>Whether a part has a parachute, stock or RealChute, armed or out.</summary>
        private static bool CarriesCanopy(Part part)
        {
            var modules = part.Modules;
            if (modules == null)
            {
                return false;
            }
            for (int m = 0; m < modules.Count; m++)
            {
                if (ModuleCarriesCanopy(modules[m]))
                {
                    return true;
                }
            }
            return false;
        }

        private static bool ModuleCarriesCanopy(PartModule module)
        {
            if (module is ModuleParachute chute)
            {
                return IsArmedOrOut(DeploymentOf(chute.deploymentState));
            }
            if (!(RealChuteReads.Read(module, WarnRealChuteUnread) is { } canopies))
            {
                return false;
            }
            foreach (var canopy in canopies)
            {
                if (IsArmedOrOut(canopy.Reading().Deployment))
                {
                    return true;
                }
            }
            return false;
        }

        private static bool IsArmedOrOut(string deployment) =>
            deployment == "armed" || deployment == "semi-deployed" || deployment == "deployed";

        /// <summary>The speed into the ground, in m/s, that damages a part's tyre, or null where the game sets none.</summary>
        private static double? TyreDamageSpeed(Part part)
        {
            var damage = part.FindModuleImplementing<ModuleWheelDamage>();
            return damage != null && damage.IsImpactDamageEnable ? damage.impactDamageVelocity : (double?)null;
        }

        private const int KerbalsLayer = 16;
        private const int InternalSpaceLayer = 20;
        private const int PartTriggersLayer = 21;
        private const int WheelCollidersIgnoreLayer = 26;
        private const int WheelCollidersLayer = 27;

        /// <summary>
        /// Each solid piece of one part's geometry, as its lowest point's signed
        /// offset along <paramref name="up"/> from <paramref name="root"/>, the tyres
        /// first. Returns how many of them are tyres.
        /// </summary>
        private static int AddLowestOffsets(Part part, Vector3 root, Vector3 up, List<double> offsets)
        {
            if (part == null)
            {
                return 0;
            }

            int before = offsets.Count;
            // A tyre reaches its radius below the visual wheel; the wheel-collider layers hold the suspension's WheelColliders, not the tyre.
            foreach (var wheel in part.GetComponentsInChildren<VehiclePhysics.VPWheelCollider>())
            {
                if (!wheel.isActiveAndEnabled || wheel.wheelTransform == null || !OwnedBy(wheel.gameObject, part))
                {
                    continue;
                }
                offsets.Add(Vector3.Dot(wheel.wheelTransform.position - root, up) - wheel.radius);
            }

            int tyres = offsets.Count - before;
            var farBelow = root - up * 1000f;
            foreach (var collider in part.GetComponentsInChildren<Collider>())
            {
                var layer = collider.gameObject.layer;
                if (!collider.enabled || collider.isTrigger || !OwnedBy(collider.gameObject, part)
                    || layer == KerbalsLayer || layer == InternalSpaceLayer || layer == PartTriggersLayer
                    || layer == WheelCollidersIgnoreLayer || layer == WheelCollidersLayer)
                {
                    continue;
                }
                offsets.Add(LowestOffset(collider, root, up, farBelow));
            }
            return tyres;
        }

        /// <summary>A part's transform children can include other parts, which own their own geometry.</summary>
        private static bool OwnedBy(GameObject gameObject, Part part) =>
            FlightGlobals.GetPartUpwardsCached(gameObject) == part;

        /// <summary>
        /// The point of a convex collider nearest a point far below is its lowest
        /// point along up. Physics answers that only for primitives and convex
        /// meshes, so any other collider is bounded by its world box instead,
        /// which can only place the lowest point lower than it is.
        /// </summary>
        private static double LowestOffset(Collider collider, Vector3 root, Vector3 up, Vector3 farBelow)
        {
            var convex = collider is BoxCollider || collider is SphereCollider || collider is CapsuleCollider
                || (collider is MeshCollider mesh && mesh.convex);
            if (convex)
            {
                return Vector3.Dot(collider.ClosestPoint(farBelow) - root, up);
            }

            var bounds = collider.bounds;
            var reach = Mathf.Abs(up.x) * bounds.extents.x + Mathf.Abs(up.y) * bounds.extents.y + Mathf.Abs(up.z) * bounds.extents.z;
            return Vector3.Dot(bounds.center - root, up) - reach;
        }

        /// <summary>
        /// The <c>vessel.landing</c> capture (B1 slice: relevance gate +
        /// atmosphere-aware descent estimate; PQS terrain fields follow). Reads
        /// the live vessel/body and feeds the KSP-free <see cref="LandingModel"/>
        /// so the maths stays unit-tested. Returns null (group omitted) unless
        /// the source relevance gate is open: descending toward a solid,
        /// PQS-backed surface within the closure horizon. Scalar results only,
        /// never an unverified 0.0.
        /// </summary>
        private static Dictionary<string, object?>? BuildLanding(
            Vessel vessel, Orbit? orbit, double? lowestPointHeight, double? touchdownLimit, double? touchdownSinkLimit, double? hangingLimit, IMeasuredAirForces? airModel)
        {
            var body = orbit?.referenceBody;
            if (body == null)
            {
                return null;
            }

            var rootHeight = MeasuredHeightFromTerrain(vessel);
            if (rootHeight == null || lowestPointHeight == null)
            {
                return null;
            }

            if (!LandingModel.IsRelevant(
                    body.hasSolidSurface,
                    body.pqsController != null,
                    vessel.verticalSpeed,
                    lowestPointHeight.Value,
                    LandingGateHorizonSeconds,
                    vessel.LandedOrSplashed))
            {
                return null;
            }

            var result = new Dictionary<string, object?>
            {
                ["touchdownLimit"] = touchdownLimit,
                ["touchdownSinkLimit"] = touchdownSinkLimit,
                ["touchdownLimitUnderParachutes"] = hangingLimit,
            };

            // This method READS; whether the reading is publishable is
            // LandingModel.AtmosphericFields' decision, on the pure side where it
            // can carry a test. Null drag is "the parts, or a canopy that pulls
            // on them, could not be read, or a mod flies the craft and does not
            // say what its drag is", and every speed derives from it. The
            // parachutes' own states are read apart from their drag, so those
            // are published whether or not it is known.
            var parts = vessel.parts;
            if (body.atmosphere)
            {
                // The craft's drag now (kN): a real measurement, no sim.
                double? dragForce = null;
                double liftForce = 0.0;
                string? parachuteState = null;
                var thrust = Vector3.zero;
                var areaCanopies = new List<AreaCanopy>();
                double vNow = vessel.srfSpeed;
                double rhoNow = vessel.atmDensity;
                if (parts != null)
                {
                    double drag = 0.0;
                    // The force of every lifting surface and lifting body, which `dragScalar` leaves out.
                    var lifting = Vector3.zero;
                    for (int i = 0; i < parts.Count; i++)
                    {
                        drag += parts[i].dragScalar;
                        lifting += LiftingForce(parts[i]);
                        thrust += EngineForce(parts[i]);
                    }
                    var along = (Vector3)vessel.srf_velocity.normalized;
                    var forward = Vector3.Dot(lifting, along);
                    var air = CraftAirForces.Read(
                        Math.Max(0.0, drag - forward), (lifting - along * forward).magnitude,
                        EditorUplink.StockDragApplies(), airModel, vessel);
                    liftForce = air.LiftKn ?? 0.0;
                    areaCanopies = BuildAreaCanopies(parts);
                    dragForce = air.WholeDragKn(areaCanopies, rhoNow, vNow);
                    var chutes = BuildParachuteReadings(parts, areaCanopies);
                    chutes.AddRange(air.Readings());
                    areaCanopies.AddRange(air.Canopies ?? Array.Empty<AreaCanopy>());
                    parachuteState = ParachuteSummary.State(chutes);
                    foreach (var field in ParachuteSummary.Fields(chutes))
                    {
                        result[field.Key] = field.Value;
                    }
                }

                double altAsl = vessel.altitude;
                double r = body.Radius + altAsl;
                // Local gravity g = GM / r^2; weight in kN (tonnes * m/s^2 = kN),
                // the same force unit as dragScalar so the ratio is unit-clean.
                double g = r > 0 ? body.gravParameter / (r * r) : 0.0;
                double weight = vessel.totalMass * g;

                // The ASL altitude of the ground beneath the root, whose altitude altAsl is.
                double groundAlt = Math.Max(0.0, altAsl - rootHeight.Value);
                double rhoGround = DensityAt(body, groundAlt);

                // Density profile down the fall column for the TTI integral.
                const int steps = 8;
                var alts = new double[steps + 1];
                var rhos = new double[steps + 1];
                for (int i = 0; i <= steps; i++)
                {
                    double a = altAsl - (altAsl - groundAlt) * i / steps;
                    alts[i] = a;
                    rhos[i] = DensityAt(body, a);
                }

                var atmospheric = LandingModel.AtmosphericFields(
                    dragForce, parachuteState, weight, vNow, rhoNow, rhoGround, alts, rhos,
                    liftForce, vessel.verticalSpeed);
                if (atmospheric != null)
                {
                    foreach (var field in atmospheric)
                    {
                        result[field.Key] = field.Value;
                    }
                    var opening = parts == null
                        ? null
                        : BuildOpeningCanopies(
                            parts,
                            areaCanopies,
                            vessel.totalMass,
                            rootHeight.Value,
                            height => body.GetPressure(groundAlt + height) * PhysicsGlobals.KpaToAtmospheres);
                    if (opening != null)
                    {
                        foreach (var field in LandingModel.FullDeployFields(
                            dragForce, vessel.totalMass, g, vNow, rhoNow, alts, rhos, opening))
                        {
                            result[field.Key] = field.Value;
                        }
                        var up = (Vector3)vessel.upAxis;
                        var overGround = Vector3.ProjectOnPlane((Vector3)vessel.srf_velocity, up);
                        foreach (var field in LandingModel.PoweredFields(
                            dragForce, liftForce, Vector3.Dot(thrust, up), Vector3.Dot(thrust, overGround.normalized),
                            vessel.totalMass, g, vessel.verticalSpeed, overGround.magnitude, rhoNow, alts, rhos, opening))
                        {
                            result[field.Key] = field.Value;
                        }
                    }
                }
            }

            // Terrain sampling: option 1 (mod-side predicted touchdown point)
            // with a sub-vessel fallback, behind an injectable sample-source.
            SampleTerrain(result, vessel, orbit, body);
            using (SampleTiming.Part("landing.track"))
            {
                SampleGroundTrack(result, vessel, body, lowestPointHeight.Value);
            }
            using (SampleTiming.Part("landing.grid"))
            {
                SampleSiteGrid(result, vessel, body, lowestPointHeight.Value);
            }
            using (SampleTiming.Part("landing.horizon"))
            {
                SampleHorizon(result, vessel, body, lowestPointHeight.Value);
            }

            // Outcome: atmosphere headlines when it was actually SOLVED, else
            // terrain-assessed once we have a slope reading, else the bare
            // vacuum case. Keyed on the solved field rather than on
            // body.atmosphere, because an atmospheric body whose drag we could
            // not read reaches here with none of the atmospheric fields set,
            // and "atmospheric-aware" would then be a headline over nothing.
            result["outcome"] = result.ContainsKey("terminalVelocity")
                ? "atmospheric-aware"
                : result.ContainsKey("predictedSlopeAngle")
                    ? "terrain-assessed"
                    : "vacuum-solved";

            return result;
        }

        /// <summary>
        /// The force, in kN and world axes, that a part's engines push it with now,
        /// shared among their nozzles as ModuleEngines applies it.
        /// </summary>
        private static Vector3 EngineForce(Part part)
        {
            var force = Vector3.zero;
            for (int i = 0; i < part.Modules.Count; i++)
            {
                if (!(part.Modules[i] is ModuleEngines engine) || !(engine.finalThrust > 0f))
                {
                    continue;
                }
                for (int n = 0; n < engine.thrustTransforms.Count; n++)
                {
                    force -= engine.thrustTransforms[n].forward * (engine.finalThrust * engine.thrustTransformMultipliers[n]);
                }
            }
            return force;
        }

        /// <summary>
        /// The force, in kN and world axes, that a part's wings and its own body
        /// make in the air beyond its drag: the lift and drag of each lifting
        /// surface or control surface, and the lift of the body.
        /// </summary>
        private static Vector3 LiftingForce(Part part)
        {
            var force = Vector3.zero;
            // The game leaves the last figures standing on a part inside a fairing or a bay.
            if (part.ShieldedFromAirstream)
            {
                return force;
            }
            // As FlightIntegrator.ApplyAeroLift works it out, which gives way to the part's own lifting surface.
            var wingInstead = part.bodyLiftOnlyUnattachedLiftActual
                && part.bodyLiftOnlyProvider != null && part.bodyLiftOnlyProvider.IsLifting;
            if (part.bodyLiftScalar != 0f && !wingInstead && !part.DragCubes.LiftForce.IsInvalid())
            {
                var lift = part.transform.rotation * (part.bodyLiftScalar * part.DragCubes.LiftForce);
                force += Vector3.ProjectOnPlane(lift, -part.dragVectorDir);
            }
            for (int i = 0; i < part.Modules.Count; i++)
            {
                if (part.Modules[i] is ModuleLiftingSurface wing)
                {
                    force += wing.liftForce + wing.dragForce;
                }
            }
            return force;
        }

        /// <summary>
        /// Sample terrain (slope / heading / residual roughness / elevation /
        /// biome) into the landing group. Tries the mod-side predicted-touchdown
        /// point first (the site the craft is heading for); falls back to the
        /// sub-vessel point when no touchdown solution is available. The live
        /// source is reported in <c>sampleSource</c>. All PQS reads are on the
        /// main thread (this runs in <see cref="Sample"/>), one at a time; a
        /// null pqsController was already gated out by the relevance check.
        /// </summary>
        private static void SampleTerrain(
            Dictionary<string, object?> result,
            Vessel vessel,
            Orbit? orbit,
            CelestialBody body)
        {
            double sampleLat;
            double sampleLon;
            string sampleSource;
            (double lat, double lon)? predicted;
            using (SampleTiming.Part("landing.predict"))
            {
                predicted = orbit != null ? PredictImpact(orbit, body) : null;
            }
            using var siteTiming = SampleTiming.Part("landing.site");
            SampleTiming.Count("landing.site.reads", 10);
            if (predicted.HasValue)
            {
                sampleLat = predicted.Value.lat;
                sampleLon = predicted.Value.lon;
                sampleSource = "predicted";
            }
            else
            {
                sampleLat = vessel.latitude;
                sampleLon = vessel.longitude;
                sampleSource = "sub-vessel";
            }

            result["sampleSource"] = sampleSource;
            result["predictedLatitude"] = sampleLat;
            result["predictedLongitude"] = sampleLon;
            // allowNegative so ocean floor reads honestly rather than clamping to 0.
            result["predictedTerrainElevation"] =
                body.TerrainAltitude(sampleLat, sampleLon, allowNegative: true);
            result["predictedBiome"] = BiomeAt(body, sampleLat, sampleLon);

            // Footprint wide enough that residual sigma grades on the shared
            // roughness scale (§2e). One ring gives slope + heading + residual
            // roughness from a single plane fit.
            const double footprintMeters = 100.0;
            var samples = LandingTerrain.Ring(
                body.Radius, sampleLat, sampleLon, footprintMeters,
                (la, lo) => body.TerrainAltitude(la, lo, allowNegative: true));
            var fit = LandingTerrain.FitSurface(samples, body.ocean);
            if (fit.HasValue)
            {
                result["predictedSlopeAngle"] = fit.Value.SlopeDeg;
                result["predictedSlopeHeading"] = fit.Value.HeadingDeg;
                result["predictedRoughness"] = fit.Value.Roughness;
                result["roughnessFootprintMeters"] = footprintMeters;
                result["slopeSampleRadiusMeters"] = footprintMeters;
            }
        }

        /// <summary>
        /// Sample terrain heights along the great circle through the point beneath
        /// the vessel and the predicted site (the sub-vessel point when no impact
        /// was predicted), into <c>groundTrackDistances</c> and
        /// <c>groundTrackElevations</c>: the footprint on the ground of a 120 degree
        /// cone about the vessel's travel vector (see <see cref="LandingCone"/>),
        /// widened by <see cref="LandingGroundTrack.Extent"/> to hold the ground
        /// beneath the vessel and the site, read at a fixed number of points, so it
        /// is finer as the strip narrows. The
        /// number of PQS reads per tick is fixed by <see cref="LandingGroundTrack"/>.
        /// Reads run on the main thread, one at a time, like the site sample.
        /// Does nothing without a predicted site.
        /// </summary>
        private static void SampleGroundTrack(
            Dictionary<string, object?> result,
            Vessel vessel,
            CelestialBody body,
            double heightAboveTerrain)
        {
            if (!(result.TryGetValue("predictedLatitude", out var siteLat) && siteLat is double lat2)
                || !(result.TryGetValue("predictedLongitude", out var siteLon) && siteLon is double lon2))
            {
                return;
            }

            // allowNegative so ocean floor reads honestly rather than clamping to 0.
            var (distances, elevations) = LandingGroundTrack.Track(
                vessel.latitude,
                vessel.longitude,
                lat2,
                lon2,
                heightAboveTerrain,
                vessel.verticalSpeed,
                vessel.srfSpeed,
                body.Radius,
                (la, lo) => body.TerrainAltitude(la, lo, allowNegative: true));

            SampleTiming.Count("landing.track.reads", distances.Length);
            result["groundTrackDistances"] = distances;
            result["groundTrackElevations"] = elevations;

        }

        /// <summary>The terrain grid last taken around the site, kept between ticks so it is retaken less often than the strip.</summary>
        private static double[]? siteGridHeights;
        private static double siteGridHalfExtent;
        private static double siteGridLat;
        private static double siteGridLon;
        private static long siteGridTicks;
        private static Guid siteGridVessel;
        private static CelestialBody? siteGridBody;

        /// <summary>The grid being taken, a few rows a sample, and the site, extent, craft and body it is taken for.</summary>
        private static LandingSiteGrid.Sweep? siteGridSweep;
        private static double siteGridSweepHalfExtent;
        private static double siteGridSweepLat;
        private static double siteGridSweepLon;
        private static long siteGridSweepTicks;
        private static Guid siteGridSweepVessel;
        private static CelestialBody? siteGridSweepBody;
        private static long siteGridLastSampleTicks;

        /// <summary>
        /// Sample a square of terrain heights around the predicted site into
        /// <c>siteHeights</c>, <c>siteHeightsSize</c> and
        /// <c>siteHeightsExtentMeters</c>. It is many more PQS reads than the track
        /// strip, so <see cref="LandingSiteGrid.NeedsRefresh"/> holds it to one
        /// grid a second at most, and the last grid is sent again in between. The
        /// site is the predicted touchdown point, or the sub-vessel point when none
        /// was predicted.
        ///
        /// <para>A grid is read a few rows a sample (see <see cref="LandingSweepPacing"/>),
        /// so no one frame pays for all of it, and is sent only once every row is in: until
        /// then the last whole grid stands. The first grid for a craft is read at once.</para>
        /// </summary>
        private static void SampleSiteGrid(
            Dictionary<string, object?> result,
            Vessel vessel,
            CelestialBody body,
            double heightAboveTerrain)
        {
            if (!(result.TryGetValue("predictedLatitude", out var siteLat) && siteLat is double lat)
                || !(result.TryGetValue("predictedLongitude", out var siteLon) && siteLon is double lon))
            {
                return;
            }

            double r = body.Radius;
            // The grid holds the whole window the touchdown plot draws, so it narrows as the vessel comes down and nears the site.
            double toSite = LandingGroundTrack.DistanceMeters(vessel.latitude, vessel.longitude, lat, lon, r);
            double halfExtent = LandingSiteGrid.HalfExtentMeters(toSite, heightAboveTerrain);

            // A grid taken for another craft or over another body describes nowhere this one is going.
            if (vessel.id != siteGridVessel || !ReferenceEquals(body, siteGridBody))
            {
                siteGridHeights = null;
            }
            if (siteGridSweep != null && (vessel.id != siteGridSweepVessel || !ReferenceEquals(body, siteGridSweepBody)))
            {
                siteGridSweep = null;
            }

            long now = System.Diagnostics.Stopwatch.GetTimestamp();
            double interval = (now - siteGridLastSampleTicks) / (double)System.Diagnostics.Stopwatch.Frequency;
            siteGridLastSampleTicks = now;
            double seconds = (now - siteGridTicks) / (double)System.Diagnostics.Stopwatch.Frequency;
            double moved = siteGridHeights == null
                ? 0.0
                : LandingGroundTrack.DistanceMeters(siteGridLat, siteGridLon, lat, lon, r);
            if (siteGridSweep == null
                && LandingSiteGrid.NeedsRefresh(siteGridHeights != null, seconds, moved, halfExtent, siteGridHalfExtent))
            {
                var sweepHalfExtent = halfExtent;
                siteGridSweep = new LandingSiteGrid.Sweep((row, col) =>
                {
                    var (east, north) = LandingSiteGrid.Offset(row, col, sweepHalfExtent);
                    var (la, lo) = LandingTerrain.Offset(r, lat, lon, east, north);
                    // allowNegative so ocean floor reads honestly rather than clamping to 0.
                    return body.TerrainAltitude(la, lo, allowNegative: true);
                });
                siteGridSweepHalfExtent = halfExtent;
                siteGridSweepLat = lat;
                siteGridSweepLon = lon;
                siteGridSweepTicks = now;
                siteGridSweepVessel = vessel.id;
                siteGridSweepBody = body;
            }

            var reads = 0;
            if (siteGridSweep != null)
            {
                var rows = siteGridHeights == null
                    ? LandingSiteGrid.Size
                    : LandingSweepPacing.PerSample(LandingSiteGrid.Size, interval, LandingSiteGrid.MinRefreshSeconds);
                reads = siteGridSweep.Advance(rows);
                if (siteGridSweep.Heights is { } heights)
                {
                    siteGridHeights = heights;
                    siteGridHalfExtent = siteGridSweepHalfExtent;
                    siteGridLat = siteGridSweepLat;
                    siteGridLon = siteGridSweepLon;
                    siteGridTicks = siteGridSweepTicks;
                    siteGridVessel = siteGridSweepVessel;
                    siteGridBody = siteGridSweepBody;
                    siteGridSweep = null;
                }
            }
            SampleTiming.Count("landing.grid.reads", reads);

            if (siteGridHeights != null)
            {
                result["siteHeights"] = siteGridHeights;
                result["siteHeightsSize"] = LandingSiteGrid.Size;
                result["siteHeightsExtentMeters"] = 2 * siteGridHalfExtent;
                SampleViewGrid(result, vessel, body, heightAboveTerrain, siteGridHeights, toSite);
            }
        }

        /// <summary>The grid of ground inside the craft's circle of view, kept between samples and read on over frames by <see cref="ReadLandingViewOn"/>.</summary>
        private static readonly LandingViewSampler landingView = new LandingViewSampler();
        private static Vessel? viewCraft;
        private static CelestialBody? viewBody;

        /// <summary>The longest one frame's share of the view grid has taken since the last sample, <c>Stopwatch</c> ticks. Kept only while sample timing is on.</summary>
        private static long viewFrameLongestTicks;

        /// <summary>
        /// Sample the ground inside the circle the craft looks through into
        /// <c>viewHeights</c> and the four fields that place it, when the site's own grid
        /// does not hold that ground finely enough (see <see cref="LandingViewGrid.Wanted"/>).
        /// A sample starts a grid and the frames after it read it (see <see cref="ReadLandingViewOn"/>).
        /// </summary>
        private static void SampleViewGrid(
            Dictionary<string, object?> result,
            Vessel vessel,
            CelestialBody body,
            double heightAboveTerrain,
            double[] siteHeights,
            double toSite)
        {
            if (!(result["predictedLatitude"] is double lat) || !(result["predictedLongitude"] is double lon)
                || !(result["predictedTerrainElevation"] is double elevation))
            {
                return;
            }

            var lowest = Math.Min(vessel.altitude - heightAboveTerrain, siteHeights.Min());
            // The sea's surface is what is seen over an ocean, not the floor under it.
            var floor = body.ocean ? 0.0 : double.NegativeInfinity;
            var look = new LandingViewGrid.Look(
                toSite,
                LandingGroundTrack.BearingDegrees(vessel.latitude, vessel.longitude, lat, lon),
                vessel.altitude,
                heightAboveTerrain,
                Math.Max(floor, elevation),
                Math.Max(floor, lowest),
                body.Radius);
            viewCraft = vessel;
            viewBody = body;
            var view = landingView.Sample(
                vessel,
                body,
                RealSeconds(),
                lat,
                lon,
                look,
                siteGridHalfExtent,
                (la, lo) => body.TerrainAltitude(la, lo, allowNegative: true),
                out var reads);
            SampleTiming.Count("landing.view.reads", reads);
            SampleTiming.Count("landing.view.frame.us", viewFrameLongestTicks * 1_000_000 / System.Diagnostics.Stopwatch.Frequency);
            viewFrameLongestTicks = 0;
            if (view == null)
            {
                return;
            }
            result["viewHeights"] = view.Heights;
            result["viewHeightsSize"] = LandingSiteGrid.Size;
            result["viewHeightsExtentMeters"] = view.ExtentMeters;
            result["viewHeightsLatitude"] = view.Latitude;
            result["viewHeightsLongitude"] = view.Longitude;
        }

        /// <summary>
        /// One frame's share of the view grid, for <see cref="SampleViewGrid"/> to send once
        /// it is whole. Main thread, every frame. Does nothing once the craft last sampled
        /// is gone or is no longer the one being flown.
        /// </summary>
        internal static void ReadLandingViewOn()
        {
            var vessel = viewCraft;
            var body = viewBody;
            if (vessel == null || body == null || !HighLogic.LoadedSceneIsFlight
                || !ReferenceEquals(vessel, ActiveVesselScope.Focused ?? ActiveVesselScope.Current) || !ReferenceEquals(vessel.mainBody, body))
            {
                viewCraft = null;
                return;
            }
            var started = SampleTiming.Enabled ? System.Diagnostics.Stopwatch.GetTimestamp() : 0;
            if (landingView.Frame() > 0 && started != 0)
            {
                viewFrameLongestTicks = Math.Max(viewFrameLongestTicks, System.Diagnostics.Stopwatch.GetTimestamp() - started);
            }
        }

        /// <summary>The skyline of the craft last sampled, read on over the frames between samples by <see cref="ReadLandingSkylineOn"/>.</summary>
        private static readonly LandingSkyline landingSkyline = new LandingSkyline();
        private static Vessel? skylineCraft;
        private static CelestialBody? skylineBody;
        private static Func<double, double, double>? skylineTerrain;

        /// <summary>The craft's altitude less its height above the ground, as last sampled: a frame has only the altitude to go by.</summary>
        private static double skylineGroundAltitude;

        /// <summary>
        /// Sample the skyline the vessel sees into <c>horizonAngles</c>:
        /// <see cref="LandingHorizon.AzimuthCount"/> bearings by
        /// <see cref="LandingHorizon.RangeSamples"/> terrain reads. That is the most
        /// expensive of the landing samples, so <see cref="LandingHorizon.NeedsRefresh"/>
        /// holds it to about one profile a second at the very most, and usually one in two,
        /// sending the last one again in between, and <see cref="LandingSkyline"/> spreads the
        /// reading over the frames before a sample. Does nothing without a predicted site,
        /// like the other terrain samples.
        /// </summary>
        private static void SampleHorizon(
            Dictionary<string, object?> result,
            Vessel vessel,
            CelestialBody body,
            double heightAboveTerrain)
        {
            if (!(result.ContainsKey("predictedLatitude") && result.ContainsKey("predictedLongitude")))
            {
                return;
            }

            if (skylineTerrain == null || !ReferenceEquals(body, skylineBody))
            {
                skylineBody = body;
                skylineTerrain = (lat, lon) =>
                {
                    // The sea's surface is what is seen over an ocean, not the floor under it.
                    var terrain = body.TerrainAltitude(lat, lon, allowNegative: true);
                    return body.ocean ? Math.Max(terrain, 0.0) : terrain;
                };
            }
            skylineCraft = vessel;
            skylineGroundAltitude = vessel.altitude - heightAboveTerrain;

            result["horizonAngles"] = landingSkyline.Sample(SkylineEye(vessel, body), RealSeconds(), out var reads);
            SampleTiming.Count("landing.horizon.reads", reads);
        }

        /// <summary>
        /// One frame's share of the landing skyline, for <see cref="SampleHorizon"/> to send
        /// once it is whole. Main thread, every frame. Does nothing once the craft last
        /// sampled is gone or is no longer the one being flown.
        /// </summary>
        internal static void ReadLandingSkylineOn()
        {
            var vessel = skylineCraft;
            var body = skylineBody;
            if (vessel == null || body == null || !HighLogic.LoadedSceneIsFlight
                || !ReferenceEquals(vessel, ActiveVesselScope.Focused ?? ActiveVesselScope.Current) || !ReferenceEquals(vessel.mainBody, body))
            {
                skylineCraft = null;
                return;
            }
            landingSkyline.Frame(SkylineEye(vessel, body), RealSeconds());
        }

        private static LandingSkyline.Eye SkylineEye(Vessel vessel, CelestialBody body) => new LandingSkyline.Eye(
            vessel,
            body,
            vessel.latitude,
            vessel.longitude,
            vessel.altitude,
            vessel.altitude - skylineGroundAltitude,
            body.Radius,
            skylineTerrain!);

        private static double RealSeconds() =>
            System.Diagnostics.Stopwatch.GetTimestamp() / (double)System.Diagnostics.Stopwatch.Frequency;

        /// <summary>KSP biome name at a lat/lon (degrees), or null when the body has no biome map.</summary>
        internal static string? BiomeAt(CelestialBody body, double lat, double lon)
        {
            if (body.BiomeMap == null)
                return null;
            var b = ScienceUtil.GetExperimentBiome(body, lat, lon);
            return string.IsNullOrEmpty(b) ? null : b;
        }

        /// <summary>
        /// Best-effort mod-side predicted touchdown lat/lon: a conic patch-walk
        /// of the live orbit to the terrain crossing (option 1), mirroring the
        /// client's proven <c>findImpactPoint</c>. Returns null (→ sub-vessel
        /// fallback) when the body does not rotate normally or the trajectory
        /// does not reach the surface within the horizon. The KSP-frame maths
        /// (position → lat/lon with the rotation correction) is Deck-to-verify;
        /// the pure search is unit-tested in <see cref="LandingPredictor"/>.
        /// </summary>
        private static (double lat, double lon)? PredictImpact(Orbit orbit, CelestialBody body)
        {
            double rot = body.rotationPeriod;
            if (!(rot > 0))
                return null;
            double now = Planetarium.GetUniversalTime();
            double degPerSec = 360.0 / rot;

            LandingPredictor.GeoPoint Sampler(double ut)
            {
                Vector3d wpos = orbit.getPositionAtUT(ut);
                double alt = body.GetAltitude(wpos);
                double lat = body.GetLatitude(wpos);
                // getPositionAtUT is inertial; GetLongitude uses the body's
                // CURRENT rotation, so correct for the rotation between now and
                // ut. KSP bodies rotate prograde; sign is Deck-to-verify.
                double lon = body.GetLongitude(wpos) - (ut - now) * degPerSec;
                lon = ((lon % 360.0) + 360.0) % 360.0;
                if (lon > 180.0)
                    lon -= 360.0;
                return new LandingPredictor.GeoPoint(lat, lon, alt);
            }

            double horizon = orbit.period > 0 ? Math.Min(orbit.period, 1200.0) : 1200.0;
            double step = Math.Max(1.0, horizon / 240.0);
            // The ground is met where the trajectory drops to the terrain, which over highlands is kilometres above the sea-level crossing.
            double ceiling = HighestTerrain(body) is double highest
                ? highest + 500.0
                : double.PositiveInfinity;
            var reads = 0;
            var impact = LandingPredictor.FindImpact(
                Sampler,
                now,
                horizon,
                step,
                -100.0,
                (lat, lon) =>
                {
                    reads++;
                    return body.TerrainAltitude(lat, lon, allowNegative: true);
                },
                ceiling);
            SampleTiming.Count("landing.predict.reads", reads);
            return impact;
        }

        /// <summary>Air density at an ASL altitude, via the body's pressure/temperature curves.</summary>
        private static double DensityAt(CelestialBody body, double altitude)
        {
            double pressure = body.GetPressure(altitude);
            double temperature = body.GetTemperature(altitude);
            return body.GetDensity(pressure, temperature);
        }

        /// <summary>The craft's canopies that pull on it outside its parts' own drag. Empty for a craft with none.</summary>
        private static List<AreaCanopy> BuildAreaCanopies(List<Part> parts)
        {
            var canopies = new List<AreaCanopy>();
            for (int i = 0; i < parts.Count; i++)
            {
                var modules = parts[i].Modules;
                if (modules == null)
                {
                    continue;
                }
                for (int m = 0; m < modules.Count; m++)
                {
                    if (RealChuteReads.Read(modules[m], WarnRealChuteUnread) is { } read)
                    {
                        canopies.AddRange(read);
                    }
                }
            }
            return canopies;
        }

        private static void WarnRealChuteUnread(string member) =>
            GonogoLog.WarnLimited("vessel.landing could not read a RealChute canopy: " + member, key: member);

        /// <summary>
        /// The craft's parachutes that have still to open further or be cut away,
        /// with the drag each gives in each state. Null when that could not be
        /// read for one of them.
        /// </summary>
        /// <param name="height">The craft's height above the ground, in metres.</param>
        /// <param name="pressureAt">Air pressure, in atmospheres, at a height above the ground.</param>
        private static List<OpeningCanopy>? BuildOpeningCanopies(
            List<Part> parts, List<AreaCanopy> areaCanopies, double mass, double height, Func<double, double> pressureAt)
        {
            var canopies = new List<OpeningCanopy>();
            foreach (var canopy in areaCanopies)
            {
                if (!canopy.TryOpening(mass, height, pressureAt, out var opening))
                {
                    return null;
                }
                if (opening.HasValue)
                {
                    canopies.Add(opening.Value);
                }
            }
            for (int i = 0; i < parts.Count; i++)
            {
                var modules = parts[i].Modules;
                if (modules == null)
                {
                    continue;
                }
                for (int m = 0; m < modules.Count; m++)
                {
                    if (modules[m] is ModuleParachute chute
                        && CraftCapabilityReader.Canopy(chute, parts[i], (float)mass) is { } reading)
                    {
                        canopies.Add(chute.deploymentState == ModuleParachute.deploymentStates.ACTIVE
                            ? OpeningCanopy.Armed(reading)
                            : OpeningCanopy.PartOpen(reading));
                    }
                }
            }
            return canopies;
        }

        /// <summary>
        /// Every parachute on the craft as the game reports it, stock and
        /// RealChute alike: how far it has opened, the game's own rating of
        /// opening it now (stock only: its canopy-heating check, the colour of
        /// its staging icon), and the height above the ground at which it opens
        /// fully.
        /// </summary>
        private static List<ParachuteReading> BuildParachuteReadings(List<Part> parts, List<AreaCanopy> areaCanopies)
        {
            var readings = new List<ParachuteReading>();
            for (int i = 0; i < parts.Count; i++)
            {
                var modules = parts[i].Modules;
                if (modules == null)
                {
                    continue;
                }
                for (int m = 0; m < modules.Count; m++)
                {
                    if (modules[m] is ModuleParachute chute)
                    {
                        readings.Add(new ParachuteReading(
                            DeploymentOf(chute.deploymentState),
                            SafetyOf(chute.deploymentSafeState),
                            chute.deployAltitude));
                    }
                }
            }
            foreach (var canopy in areaCanopies)
            {
                readings.Add(canopy.Reading());
            }
            return readings;
        }

        private static string DeploymentOf(ModuleParachute.deploymentStates state)
        {
            switch (state)
            {
                case ModuleParachute.deploymentStates.ACTIVE:
                    return "armed";
                case ModuleParachute.deploymentStates.SEMIDEPLOYED:
                    return "semi-deployed";
                case ModuleParachute.deploymentStates.DEPLOYED:
                    return "deployed";
                case ModuleParachute.deploymentStates.CUT:
                    return "cut";
                default:
                    return "stowed";
            }
        }

        private static string? SafetyOf(ModuleParachute.deploymentSafeStates state)
        {
            switch (state)
            {
                case ModuleParachute.deploymentSafeStates.SAFE:
                    return "safe";
                case ModuleParachute.deploymentSafeStates.RISKY:
                    return "risky";
                case ModuleParachute.deploymentSafeStates.UNSAFE:
                    return "unsafe";
                default:
                    return null;
            }
        }

        /// <summary>
        /// The next closest approach between a vessel on <paramref name="selfOrbit"/> and its
        /// target, asked of the elected propagation provider. Everything KSP is
        /// read here and turned into contract shapes; the provider sees two named
        /// targets, a frame and a window, and never a KSP type.
        ///
        /// <para>Null whenever there is nothing honest to say: no provider yet, no
        /// target, no orbit on either side, no encounter inside the window, or an
        /// encounter past the span the provider vouches for either craft. The
        /// old solver additionally refused any target that did not share a
        /// reference body, because it was calling KSP's two-body helper directly.
        /// That gate is gone: a provider holding the body table reaches a common
        /// frame across the hierarchy itself, and one that cannot simply declines.</para>
        /// </summary>
        private static ClosestApproach? SolveClosestApproach(IPropagationProvider? provider, Vessel vessel, Orbit? selfOrbit, ITargetable? target, double ut)
        {
            if (provider == null || target == null)
            {
                return null;
            }

            if (selfOrbit == null || selfOrbit.referenceBody == null)
            {
                return null;
            }

            var parentIndex = BodyIndexOf(selfOrbit.referenceBody);
            var subject = PropagationTarget.Vessel(
                vessel.id.ToString(), parentIndex, ElementsOf(selfOrbit));
            PropagationTarget? other = AsPropagationTarget(target);
            if (other == null)
            {
                return null;
            }

            // The vessel's own parent, so the common case needs no body
            // table at all and the cross-body case is the provider's walk to make.
            var frame = PropagationFrame.CentredOn(parentIndex);
            var window = ApproachWindow(provider, subject, other.Value);
            if (window == null)
            {
                return null;
            }

            return VouchedClosestApproach.Solve(provider, subject, other.Value, frame, ut, ut + window.Value);
        }

        /// <summary>The prediction last made for the light on the active craft, and what it was made from.</summary>
        private sealed class LightMemory
        {
            public string Key = "";
            public OrbitElements Elements;
            public double ComputedUt;
            public Dictionary<string, object?>? Result;
        }

        private LightMemory? _light;

        /// <summary>
        /// Seconds of game time a prediction is kept while the craft's orbit is
        /// changing under thrust, so a burn is not re-swept on every frame.
        /// </summary>
        private const double LightBurnReuseSeconds = 1.0;

        /// <summary>
        /// When the active craft next enters and leaves the shadow of the bodies
        /// it orbits, asked of the elected propagation provider, as the raw
        /// <c>light</c> group <c>vessel.light</c> is mapped from. A craft on the
        /// ground is carried round by its body's rotation instead of swept along
        /// an orbit.
        ///
        /// <para>Null whenever there is nothing honest to say: no provider, no
        /// orbit, or a craft orbiting the star itself, which has no body to hide
        /// behind. A prediction is kept until one of its instants passes, its
        /// orbit moves the craft by more than the instants resolve (see
        /// <see cref="LightReuse"/>) or half a cycle has gone by.</para>
        /// </summary>
        private Dictionary<string, object?>? SolveLight(Vessel vessel, double ut)
        {
            var provider = _propagation != null ? _propagation.Invoke() : null;
            var orbit = vessel.orbitDriver != null ? vessel.orbitDriver.orbit : null;
            if (provider == null || orbit == null || orbit.referenceBody == null)
            {
                return null;
            }
            var parent = orbit.referenceBody;
            var parentIndex = BodyIndexOf(parent);
            var star = StarOf(parent);
            var starIndex = BodyIndexOf(star);
            if (parentIndex < 0 || starIndex < 0 || parentIndex == starIndex)
            {
                return null;
            }

            var onGround = vessel.situation == Vessel.Situations.LANDED
                || vessel.situation == Vessel.Situations.SPLASHED
                || vessel.situation == Vessel.Situations.PRELAUNCH;
            var key = vessel.id.ToString() + (onGround ? "|g|" : "|o|") + parentIndex.ToString();
            var elements = ElementsOf(orbit);

            var memory = _light;
            if (memory != null && memory.Result != null && ut >= memory.ComputedUt)
            {
                var horizonUt = memory.Result.TryGetValue("sweptToUt", out var h) && h is double hd ? hd : ut;
                /* A craft on the ground is carried by its body's rotation, which its elements do not describe. */
                var sameOrbit = memory.Key == key
                    && (onGround
                        ? memory.Elements.Equals(elements)
                        : LightReuse.SameOrbit(memory.Elements, elements, ut, horizonUt));
                var instantsAhead = LightInstantAhead(memory.Result, "nextSunriseUt", ut)
                    && LightInstantAhead(memory.Result, "nextSunsetUt", ut);
                if (sameOrbit && instantsAhead && ut < horizonUt && ut - memory.ComputedUt < (horizonUt - memory.ComputedUt) / 4.0)
                {
                    return memory.Result;
                }
                if (!sameOrbit && ut - memory.ComputedUt < LightBurnReuseSeconds)
                {
                    return memory.Result;
                }
            }

            var frame = PropagationFrame.CentredOn(parentIndex);
            var occluders = new List<OccludingBody>();
            var body = parent;
            for (var depth = 0; body != null && body != star && depth < 16; depth++)
            {
                var index = BodyIndexOf(body);
                if (index >= 0)
                {
                    occluders.Add(new OccludingBody(index, body.Radius));
                }
                body = body.referenceBody;
            }
            if (occluders.Count == 0)
            {
                return null;
            }

            var subject = PropagationTarget.Vessel(vessel.id.ToString(), parentIndex, elements);
            SunLineOfSightGeometry geometry;
            double? limit = null;
            if (onGround)
            {
                // Either setting: an instant at the present, where the conic is exact.
                var position = provider.Solve(subject, frame, ut).Position;
                var spin = parent.rotationPeriod;
                if (!(Math.Abs(spin) > 0.0) || !(parent.Radius > 0.0) || !(position.Magnitude() > 0.0))
                {
                    return null;
                }
                var station = new RotatingGroundStation(position, ut, spin, parent.Radius, position.Magnitude() - parent.Radius);
                geometry = SunLineOfSightGeometry.ForSurface(provider, station, frame, starIndex, occluders);
            }
            else
            {
                geometry = SunLineOfSightGeometry.ForOrbit(provider, subject, frame, starIndex, occluders);
                limit = LightSweepLimit.For(orbit, ut, parent.sphereOfInfluence);
            }

            var found = LightPrediction.Predict(geometry, ut, onGround, limit);
            var result = new Dictionary<string, object?>
            {
                ["sunlit"] = found.Sunlit,
                ["nextSunriseUt"] = found.NextSunriseUt,
                ["nextSunsetUt"] = found.NextSunsetUt,
                ["sweptToUt"] = found.HorizonUt,
                ["basis"] = found.Basis,
            };
            _light = new LightMemory { Key = key, Elements = elements, ComputedUt = ut, Result = result };
            return result;
        }

        /// <summary>True when the named instant is absent or still ahead of <paramref name="ut"/>.</summary>
        private static bool LightInstantAhead(Dictionary<string, object?> light, string field, double ut) =>
            !light.TryGetValue(field, out var value) || !(value is double instant) || instant > ut;

        /// <summary>The body at the root of <paramref name="body"/>'s chain of parents, the star.</summary>
        private static CelestialBody StarOf(CelestialBody body)
        {
            var current = body;
            for (var depth = 0; depth < 16 && current != null; depth++)
            {
                var up = current.referenceBody;
                if (up == null || up == current)
                {
                    return current;
                }
                current = up;
            }
            return current;
        }

        /// <summary>
        /// The KSP target as something a provider can resolve. A body is named and
        /// a vessel is described, which is the asymmetry
        /// <see cref="PropagationTarget"/> draws: no provider has a registry to
        /// look a vessel id up in, but every provider knows where the bodies are.
        /// </summary>
        private static PropagationTarget? AsPropagationTarget(ITargetable target)
        {
            if (target is CelestialBody body)
            {
                var index = BodyIndexOf(body);
                return index >= 0 ? PropagationTarget.Body(index) : (PropagationTarget?)null;
            }

            var orbit = CurrentOrbitOf(target);
            if (orbit == null || orbit.referenceBody == null)
            {
                return null;
            }

            // A docking port is targeted as its owning vessel: a port's own offset
            // from its craft is metres against an approach measured in kilometres,
            // and the vessel is the thing that has a trajectory.
            var owner = target.GetVessel();
            var id = owner != null ? owner.id.ToString() : target.GetName();
            return PropagationTarget.Vessel(id, BodyIndexOf(orbit.referenceBody), ElementsOf(orbit));
        }

        /// <summary>
        /// The search window, derived from how fast the two objects actually move
        /// rather than fixed.
        ///
        /// <para>Three pulls, and all three are real. It has to reach past one
        /// cycle of the faster object, or a rendezvous three orbits out reads as no
        /// encounter at all. It should reach a cycle of the slower object, so a
        /// transfer is inside it. And it must stay short enough that the provider
        /// can still resolve the faster object's turns across it, which is what the
        /// upper bound is for: a window nothing can be resolved in is worse than a
        /// shorter one, because it answers.</para>
        ///
        /// <para>Null when neither object repeats. There is nothing to derive a
        /// window from then, and a made-up one would put a made-up horizon behind
        /// an answer of "no encounter".</para>
        /// </summary>
        private static double? ApproachWindow(
            IPropagationProvider provider, PropagationTarget subject, PropagationTarget other)
        {
            const int MinimumCyclesAhead = 16;
            const int MaximumCyclesAhead = 125;

            var subjectCycle = provider.CharacteristicCycleSeconds(subject);
            var otherCycle = provider.CharacteristicCycleSeconds(other);
            if (subjectCycle == null && otherCycle == null)
            {
                return null;
            }

            var fastest = subjectCycle == null
                ? otherCycle!.Value
                : otherCycle == null ? subjectCycle.Value : Math.Min(subjectCycle.Value, otherCycle.Value);
            var slowest = subjectCycle == null
                ? otherCycle!.Value
                : otherCycle == null ? subjectCycle.Value : Math.Max(subjectCycle.Value, otherCycle.Value);
            if (!(fastest > 0.0))
            {
                return null;
            }

            return Math.Min(Math.Max(slowest, fastest * MinimumCyclesAhead), fastest * MaximumCyclesAhead);
        }

        /// <summary>Index into <c>FlightGlobals.Bodies</c>, the index space every propagation frame and body target is keyed on. -1 when the list is not up yet.</summary>
        private static int BodyIndexOf(CelestialBody body)
        {
            var bodies = FlightGlobals.Bodies;
            return bodies == null || body == null ? -1 : bodies.IndexOf(body);
        }

        private static OrbitElements ElementsOf(Orbit orbit) =>
            OrbitElements.FromKspDegrees(
                sma: orbit.semiMajorAxis,
                ecc: orbit.eccentricity,
                incDegrees: orbit.inclination,
                lanDegrees: orbit.LAN,
                argPeDegrees: orbit.argumentOfPeriapsis,
                meanAnomalyAtEpochRadians: orbit.meanAnomalyAtEpoch,
                epoch: orbit.epoch,
                mu: orbit.referenceBody.gravParameter);

        /// <summary>The flown craft's target and the closest approach to it, each null where there is none.</summary>
        private readonly struct FlownTarget
        {
            public FlownTarget(ITargetable? target, ClosestApproach? approach)
            {
                Target = target;
                Approach = approach;
            }

            public ITargetable? Target { get; }

            public ClosestApproach? Approach { get; }
        }

        private static readonly ApproachTrack ApproachHistory = new ApproachTrack();

        /// <summary>
        /// Current docking/rendezvous/tracking target (G-8) - null when
        /// nothing is targeted (the common case). <c>ITargetable</c> covers
        /// vessels, celestial bodies, and docking ports/waypoints alike;
        /// <c>GetVessel()</c> is non-null only for the vessel case (a
        /// docking port target's <c>GetVessel()</c> returns the vessel it's
        /// attached to, so that's classified as a vessel target too).
        /// Relative position/velocity are computed against this vessel
        /// (target minus self), in the same world-space transform frame
        /// <see cref="BuildAttitude"/> already reads from
        /// <c>Vessel.GetTransform()</c> - safe here because both vessel and
        /// target sit inside the same floating-origin frame while relevant
        /// (rendezvous range), which is the only time a target's relative
        /// state matters.
        /// A craft on rails has no such frame, so its caller gives its own state
        /// in <paramref name="onRails"/> and the target's is read the same way.
        /// <paramref name="track"/> is the pair's recent path, null for a craft that
        /// is not the flown one.
        /// </summary>
        private static Dictionary<string, object?>? BuildTarget(Vessel vessel, ITargetable? target, ClosestApproach? closestApproach, SceneState? onRails, ApproachTrack? track, double ut)
        {
            if (target == null)
            {
                return null;
            }

            // Classify + resolve the target's OWN stable identity. Order
            // matters: a ModuleDockingNode's GetVessel() returns the OWNING
            // vessel (non-null), so a bare "GetVessel() != null -> Vessel"
            // would misread a docking port as a vessel. Check PartModule
            // FIRST. targetVesselId carries the vessel guid for a Vessel
            // target AND the owning vessel for a Part target (the parser reads
            // it for both); partId is the port's Part.flightID, Part only.
            var (targetType, targetVesselId, partId) = ClassifyTarget(target);

            var ownVelocity = onRails?.Velocity ?? vessel.obt_velocity;
            var targetOnRails = onRails != null ? StateOfTarget(target, ut) : null;
            var targetTransform = target.GetTransform();
            var vesselTransform = OwnRangeOrigin(vessel, target);
            Vector3d? apart = targetOnRails?.Position - onRails?.Position;
            if (onRails == null && targetTransform != null && vesselTransform != null)
            {
                apart = (Vector3d)targetTransform.position - (Vector3d)vesselTransform.position;
            }
            var relativePosition = apart is { } gap ? new[] { gap.x, gap.y, gap.z } : null;

            var relVel = (targetOnRails?.Velocity ?? (Vector3d)target.GetObtVelocity()) - ownVelocity;

            var result = new Dictionary<string, object?>
            {
                ["name"] = GameWords.Name(target.GetName(), target.GetName()),
                ["type"] = targetType,
                ["targetVesselId"] = targetVesselId,
                ["partId"] = partId,
                ["relativePosition"] = relativePosition,
                ["relativeVelocity"] = new[] { relVel.x, relVel.y, relVel.z },
            };

            if (relativePosition != null && vessel.mainBody != null)
            {
                var height = (onRails?.Position ?? vessel.CoMD) - vessel.mainBody.position;
                var velocity = ownVelocity;
                var inOrbit = TargetOrbitFrame.FromWorld(
                    new ContractVector(height.x, height.y, height.z),
                    new ContractVector(velocity.x, velocity.y, velocity.z),
                    new ContractVector(relativePosition[0], relativePosition[1], relativePosition[2]),
                    new ContractVector(relVel.x, relVel.y, relVel.z));
                if (inOrbit is { } split)
                {
                    result["orbitRelativePosition"] = new[] { split.Position.X, split.Position.Y, split.Position.Z };
                    result["orbitRelativeVelocity"] = new[] { split.Velocity.X, split.Velocity.Y, split.Velocity.Z };
                }
            }

            /*
             * The game takes a scene vector to the non-rotating axes as Zup.LocalToWorld(v.xzy), so the
             * scene's x axis lands on the frame's X and its z axis, written (x, z, y) as (0, 1, 0), on its Y.
             */
            var sceneX = Planetarium.Zup.LocalToWorld(new Vector3d(1, 0, 0));
            var sceneZ = Planetarium.Zup.LocalToWorld(new Vector3d(0, 1, 0));
            result["sceneTurn"] = SceneFrame.TurnAboutPole(
                new ContractVector(sceneX.x, sceneX.y, sceneX.z),
                new ContractVector(sceneZ.x, sceneZ.y, sceneZ.z));
            result["sceneTurnsBelow"] = vessel.mainBody != null ? (double?)vessel.mainBody.inverseRotThresholdAltitude : null;

            var targetOrbit = CurrentOrbitOf(target);
            if (targetOrbit != null)
            {
                result["orbit"] = BuildOrbit(targetOrbit);
            }

            // Mod-side closest approach from the elected solver (computed in
            // Sample at the current UT). Omit the key entirely when there's no
            // encounter -- the parser leaves VesselTarget.ClosestApproach null.
            // Inside physics range the figure comes from the two ports' real relative state: the
            // orbit model cannot resolve a pair this close.
            var approachUt = Planetarium.GetUniversalTime();
            track?.Add(LoadedApproach.TrackKey(vessel.id.ToString(), vesselTransform != null ? vesselTransform.GetInstanceID() : 0, targetVesselId, partId), approachUt, relativePosition);
            closestApproach = LoadedApproach.Combine(relativePosition, track?.Velocity() ?? new[] { relVel.x, relVel.y, relVel.z }, approachUt, closestApproach);
            if (closestApproach != null)
            {
                result["closestApproach"] = new Dictionary<string, object?>
                {
                    ["time"] = closestApproach.Time,
                    ["distance"] = closestApproach.Distance,
                    ["trajectoryKind"] = (int)closestApproach.TrajectoryKind,
                };
            }

            return result;
        }

        /// <summary>
        /// The point the target's range is measured from. For a docking port target while the
        /// vessel is controlled from one of its own docking ports, that port's capture face
        /// (<c>nodeTransform</c>, the same point the dock contact test and <c>vessel.dock</c> use),
        /// so the range is face to face. Otherwise the vessel's own reference transform.
        /// </summary>
        private static Transform? OwnRangeOrigin(Vessel vessel, ITargetable target)
        {
            if (target is ModuleDockingNode)
            {
                var controlled = vessel.GetReferenceTransformPart();
                var port = controlled != null ? controlled.FindModuleImplementing<ModuleDockingNode>() : null;
                if (port != null && port.nodeTransform != null)
                {
                    return port.nodeTransform;
                }
            }

            return vessel.GetTransform();
        }

        /// <summary>
        /// The target's orbit as it stands now. A physics-loaded vessel's stored
        /// elements can be minutes old, so its orbit is rebuilt from its position
        /// and velocity at the current time, the way stock's own vessel update
        /// does; see <see cref="TargetOrbitFreshness"/>.
        /// </summary>
        private static Orbit? CurrentOrbitOf(ITargetable target)
        {
            var stored = target.GetOrbit();
            var vessel = target.GetVessel();
            if (stored == null || stored.referenceBody == null || vessel == null
                || !TargetOrbitFreshness.RebuildsFromState(true, vessel.loaded, vessel.packed))
            {
                return stored;
            }

            var body = stored.referenceBody;
            var fresh = new Orbit();
            fresh.UpdateFromStateVectors(
                ((Vector3d)vessel.CoMD - body.position).xzy,
                vessel.obt_velocity.xzy,
                body,
                Planetarium.GetUniversalTime());
            return fresh;
        }

        private static (string Type, string? VesselId, uint? PartId) ClassifyTarget(ITargetable target)
        {
            if (target is CelestialBody) return ("CelestialBody", null, null);
            if (target is PartModule partModule)
            {
                // A part target -- in practice a docking port.
                return (
                    "Part",
                    partModule.vessel != null ? partModule.vessel.id.ToString() : null,
                    partModule.part != null ? partModule.part.flightID : (uint?)null);
            }

            var targetVessel = target.GetVessel();
            if (targetVessel != null) return (targetVessel.vesselType.ToString(), targetVessel.id.ToString(), null);
            return (target.GetType().Name, null, null);
        }

        /// <summary>
        /// Global (not per-vessel) time-warp/pause state (G-5) - drives
        /// WarpControl and disambiguates "paused" from "1x" in replay.
        /// <c>TimeWarp.CurrentRate</c>/<c>CurrentRateIndex</c>/<c>WarpMode</c>
        /// are confirmed via decompile to already guard their own
        /// <c>!fetch</c> case internally (returning 1x/HIGH defaults) - no
        /// extra null check needed here, unlike the Unity-object guards
        /// elsewhere in this class. The rung is the exception: its default
        /// is 1, which <see cref="WarpRung"/> reads as 0 where no scene can
        /// warp. <c>FlightDriver.Pause</c> reads a
        /// private static field (not instance-backed), so it's always safe
        /// to call too.
        /// </summary>
        public void RefreshTime(KspSnapshot snapshot)
        {
            if (!snapshot.Values.ContainsKey("time"))
            {
                return;
            }
            try
            {
                snapshot.Values["time"] = BuildTime();
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("time snapshot refresh failed, keeping the earlier read", ex);
            }
        }

        private static Dictionary<string, object?> BuildTime()
        {
            // The calendar rides in the same group as warp/pause because it is
            // the same KIND of fact: global game state with no vessel, present
            // in every scene. `KSPUtil.dateTimeFormatter` is a static the game
            // maintains for its own clock, so reading it is free and needs no
            // caching; Kopernicus and RSS replace the whole object, and the
            // stock implementation already answers for GameSettings.KERBIN_TIME,
            // so these numbers are correct under every configuration without
            // this code knowing which one it is in. The epoch beside them is
            // read off the same object, reflectively, because the interface
            // declares how long a day is and never which day it is.
            var calendar = KSPUtil.dateTimeFormatter;

            return new Dictionary<string, object?>
            {
                ["warpRate"] = (double)TimeWarp.CurrentRate,
                ["warpRateIndex"] = WarpRung.Index(TimeWarp.fetch != null, TimeWarp.CurrentRateIndex),
                ["warpRates"] = ReadWarpRates(),
                ["maxWarpRateIndex"] = ReadMaxWarpRateIndex(),
                ["warpMode"] = TimeWarp.WarpMode.ToString(),
                ["paused"] = FlightDriver.Pause,
                // The UT one FixedUpdate advances the game: the physics step,
                // scaled by the rate under rails warp. It is what bounds how
                // often the sample gate can be asked at all.
                ["tickUt"] = (double)TimeWarp.fixedDeltaTime,
                ["minuteSeconds"] = (double)calendar.Minute,
                ["hourSeconds"] = (double)calendar.Hour,
                ["daySeconds"] = (double)calendar.Day,
                ["yearSeconds"] = (double)calendar.Year,
                // The instant UT 0 is, when the formatter models a real
                // calendar. Null for the stock one, which has no such instant
                // and whose own UI prints Year 1 Day 1; see CalendarEpoch.
                ["epoch"] = CalendarEpoch.Read(calendar),
                ["kerbinTime"] = GameSettings.KERBIN_TIME,
            };
        }

        /// <summary>
        /// The highest warp rung the game allows right now, or null where there
        /// is no warp controller or no active vessel to read an altitude limit
        /// for. High warp is limited by a flying vessel's altitude over its
        /// reference body; physics warp has one fixed ceiling.
        /// </summary>
        private static int? ReadMaxWarpRateIndex()
        {
            var warp = TimeWarp.fetch;
            if (warp == null)
            {
                return null;
            }

            if (TimeWarp.WarpMode == TimeWarp.Modes.LOW)
            {
                return warp.maxPhysicsRate_index;
            }

            var vessel = ActiveVesselScope.Current;
            var body = vessel?.mainBody;
            var rates = warp.warpRates;
            if (vessel == null || body == null || rates == null || rates.Length == 0)
            {
                return null;
            }

            var orbit = vessel.orbit;
            var now = Planetarium.GetUniversalTime();
            var transitions = GameSettings.ORBIT_WARP_DOWN_AT_SOI
                && vessel.PatchedConicsAttached
                && orbit.patchEndTransition != Orbit.PatchTransitionType.FINAL;
            var craft = new WarpCap.Craft
            {
                KerbalOnLadder = AnyKerbalOnLadder(),
                LandedOrSplashed = vessel.LandedOrSplashed,
                SurfaceSpeedSquared = vessel.srf_velocity.sqrMagnitude,
                StaticPressure = body.GetPressure(vessel.altitude),
                GeeForce = vessel.geeForce,
                Altitude = vessel.altitude,
                PeriapsisAltitude = orbit.PeA,
                SecondsToTransition = transitions ? orbit.EndUT - now : (double?)null,
            };
            var surface = body.hasSolidSurface && body.pqsController != null
                ? Math.Max(body.pqsController.radiusMax - body.pqsController.radius, body.pqsController.meshVertMax)
                : 0;
            var rules = new WarpCap.Rules
            {
                TopIndex = rates.Length - 1,
                PhysicsIndex = warp.maxPhysicsRate_index,
                GeeThreshold = TimeWarp.GThreshold,
                LimitByCraftAltitude = GameSettings.ORBIT_WARP_MAXRATE_MODE == TimeWarp.MaxRailsRateMode.VesselAltitude,
                FreePeriapsisAltitude = Math.Max(surface, body.atmosphere ? body.atmosphereDepth : 0)
                    + GameSettings.ORBIT_WARP_PEMODE_SURFACE_MARGIN,
                Rate = i => rates[i],
                AltitudeLimit = i => warp.GetAltitudeLimit(i, body),
                RungForAltitude = () => warp.GetMaxRateForAltitude(vessel.altitude, body),
                Ahead = i =>
                {
                    var step = Time.fixedDeltaTime * (double)rates[i];
                    var toPe = orbit.timeToPe < 0 ? double.MaxValue : orbit.timeToPe;
                    var altitude = step > toPe
                        ? orbit.PeA
                        : orbit.getRelativePositionAtUT(now + step).magnitude - body.Radius;
                    return (altitude, body.GetPressure(altitude));
                },
            };
            return WarpCap.HighWarp(craft, rules);
        }

        private static bool AnyKerbalOnLadder()
        {
            foreach (var loaded in FlightGlobals.VesselsLoaded)
            {
                if (loaded.isEVA && loaded.GetComponent<KerbalEVA>() is { } kerbal && kerbal.OnALadder)
                {
                    return true;
                }
            }

            return false;
        }

        /// <summary>
        /// The install's own HIGH-warp rate table, widened to double, or null
        /// where there is no warp controller to read one off.
        ///
        /// <para>The one read in <see cref="BuildTime"/> that needs its own
        /// null guard: <c>TimeWarp.CurrentRate</c> and friends are statics that
        /// answer for a missing <c>fetch</c> themselves, and
        /// <c>fetch.warpRates</c> is an instance field with nothing standing in
        /// front of it. Null rather than a stock table on absence: this value
        /// exists to tell a client what the rungs mean on this install, and
        /// answering with stock's guess would defeat it in exactly the case the
        /// client cannot check.</para>
        /// </summary>
        private static double[]? ReadWarpRates()
        {
            var rates = TimeWarp.fetch?.warpRates;
            if (rates == null || rates.Length == 0)
            {
                return null;
            }

            var widened = new double[rates.Length];
            for (var i = 0; i < rates.Length; i++)
            {
                widened[i] = rates[i];
            }
            return widened;
        }

        /// <summary>
        /// Installed-DLC capability (<c>game.dlc</c>) - which KSP expansions
        /// the install has, read from <c>ExpansionsLoader.IsExpansionInstalled</c>
        /// (the same static check the stock game uses everywhere it gates
        /// Serenity/MakingHistory content). The internal expansion names are
        /// <c>"Serenity"</c> (Breaking Ground) and <c>"MakingHistory"</c> -
        /// confirmed against Assembly-CSharp's own call sites. Two plain
        /// bools, never null: a ground-side, scene-independent fact, so
        /// <see cref="Sample"/> captures it unconditionally.
        /// </summary>
        private static Dictionary<string, object?> BuildDlc()
        {
            return new Dictionary<string, object?>
            {
                ["breakingGround"] = ExpansionsLoader.IsExpansionInstalled("Serenity"),
                ["makingHistory"] = ExpansionsLoader.IsExpansionInstalled("MakingHistory"),
            };
        }

        /// <summary>
        /// The vessel the game is flying: name and id and nothing about
        /// where or how it is, so no link to it is needed.
        /// </summary>
        private static Dictionary<string, object?> BuildActiveVessel(Vessel active)
        {
            return new Dictionary<string, object?>
            {
                ["vesselId"] = active.id.ToString(),
                ["name"] = GameWords.VesselName(active),
            };
        }

        /// <summary>
        /// The other vessels the game offers to switch to: name, type and id
        /// and nothing about where or how each is. Filtered like
        /// <c>target.available</c> (no flags, EVAs, debris, or vessels the save
        /// has not discovered), but with no regard to any radio link.
        /// </summary>
        private static List<object?> BuildSwitchableVessels(Vessel active)
        {
            var entries = new List<object?>();
            var vessels = FlightGlobals.Vessels;
            if (vessels == null)
            {
                return entries;
            }

            foreach (var v in vessels)
            {
                if (v == null || ReferenceEquals(v, active) || IsFilteredTargetVesselType(v.vesselType)
                    || !OrbitKnowledge.Known(DiscoveryLevelOf(v)))
                {
                    continue;
                }

                entries.Add(new Dictionary<string, object?>
                {
                    ["vesselId"] = v.id.ToString(),
                    ["name"] = GameWords.VesselName(v),
                    ["vesselType"] = v.vesselType.ToString(),
                });
            }

            return entries;
        }

        /// <summary>
        /// Primitives-only snapshot of whether the two stock in-flight "revert"
        /// actions are currently available, read from the same static
        /// <c>FlightDriver</c> flags KSP's own pause menu
        /// (<c>PauseMenu.drawStockRevertOptions</c>) gates its revert buttons
        /// on. Only sampled in the flight scene (see the <c>Sample</c> call
        /// site): the flags are meaningless, and carry stale values from the
        /// previous flight, outside it.
        ///
        /// <para><b>Mapping (verified against <c>drawStockRevertOptions</c>):</b>
        /// the "Revert to Launch" button (calls <c>FlightDriver.RevertToLaunch()</c>,
        /// restoring the on-pad <c>PostInitState</c>) is gated on
        /// <c>CanRevertToPostInit</c>; the "Revert to VAB/SPH" buttons (call
        /// <c>FlightDriver.RevertToPrelaunch(...)</c>, returning to the editor)
        /// are gated on <c>CanRevertToPrelaunch</c>. So <c>canRevertToLaunch</c>
        /// reads <c>CanRevertToPostInit</c> and <c>canRevertToEditor</c> reads
        /// <c>CanRevertToPrelaunch</c>: the KSP field names read backwards to
        /// their button meaning, so this mapping is deliberately the inverse of
        /// a naive name-match.
        /// </summary>
        private static Dictionary<string, object?> BuildRevertAvailability()
        {
            /*
             * Each button has MORE than one gate, and we published one apiece.
             * `drawStockRevertOptions` shows Revert to Launch on
             * CanRevertToPostInit AND GameParameters.Flight.CanRestart, and
             * Revert to VAB/SPH on CanRevertToPrelaunch AND
             * GameParameters.Flight.CanLeaveToEditor AND a non-null
             * ShipConstruction.ShipConfig.
             *
             * Publishing only the FlightDriver half lit both controls on a save
             * with reverting switched off, which is a standard hard-mode preset,
             * and after any scene reload that leaves ShipConfig null. The game
             * drew no such button. A control offered where the game has none is
             * the wrong-positive shape: it fails at the press, having invited it.
             *
             * The difficulty flags are folded into the verdict rather than
             * published beside it, deliberately and for now: the wire shape is
             * pinned to RevertAvailability by a contract test, and "this save
             * disallows reverting" belongs with the rest of the difficulty rules
             * rather than as one field smuggled in here. That block is its own
             * tracked gap.
             */
            var flight = HighLogic.CurrentGame?.Parameters?.Flight;
            var canRestart = flight?.CanRestart ?? true;
            var canLeaveToEditor = flight?.CanLeaveToEditor ?? true;
            var haveShipConfig = ShipConstruction.ShipConfig != null;

            return new Dictionary<string, object?>
            {
                ["canRevertToEditor"] =
                    FlightDriver.CanRevertToPrelaunch && canLeaveToEditor && haveShipConfig,
                ["canRevertToLaunch"] = FlightDriver.CanRevertToPostInit && canRestart,
            };
        }

        // Space-center / launch-site capture (spaceCenter.scene + spaceCenter.launchSites) - ground-side game facts, DelayRole.TrueNow

        /// <summary>
        /// The raw <c>GameScenes</c> enum name of the current scene
        /// (<c>HighLogic.LoadedScene.ToString()</c>) - e.g. <c>"FLIGHT"</c>,
        /// <c>"SPACECENTER"</c>, <c>"TRACKSTATION"</c>. Passed straight through
        /// (not pre-mapped), same capture->provider split as
        /// <see cref="BuildGameMode"/>: <c>SpaceCenterViewProvider.BuildScene</c>
        /// owns the fold to the six output strings the legacy <c>kc.scene</c>
        /// key used. Global game state, so captured unconditionally.
        /// </summary>
        private static string BuildScene()
        {
            return HighLogic.LoadedScene.ToString();
        }

        /// <summary>
        /// The launch site currently selected in the editor
        /// (<c>EditorLogic.fetch.launchSiteName</c>). <c>EditorLogic.fetch</c>
        /// is null outside the editor scene, so this returns <c>null</c> in
        /// flight and at the space center: a genuine "no site selected right
        /// now," never a fabricated default. <c>SpaceCenterViewProvider.BuildScene</c>
        /// passes it straight through onto <c>spaceCenter.scene.launchSite</c>.
        /// </summary>
        private static string? BuildActiveLaunchSite()
        {
            var editor = EditorLogic.fetch;
            return editor != null ? editor.launchSiteName : null;
        }

        /// <summary>
        /// Primitives-only snapshot of the launch-site roster: the stock KSC
        /// pad and runway, then every <c>PSystemSetup.Instance.LaunchSites</c>
        /// entry (the alternate stock sites, Making History sites and Kerbal
        /// Konstructs sites; KK registers into that same list via the public
        /// <c>AddLaunchSite</c> API, so no reflection and no hard KK link).
        /// The pad and runway are <c>SpaceCenterFacility</c> entries and never
        /// appear in <c>LaunchSites</c>, so they are read from
        /// <c>SpaceCenterFacilityLaunchSites</c>; a name already emitted is not
        /// emitted twice. Returns <c>null</c> - the whole group - when
        /// <c>PSystemSetup.Instance</c> isn't ready (pre-load / main menu), so
        /// the provider distinguishes "no data yet" from "zero sites."
        ///
        /// <para><b>Occupancy</b> is read the way stock's launch admission reads
        /// it (<see cref="LaunchSiteOccupancy"/>), over the save's vessel list,
        /// so it holds in any scene and for a vessel that is not the active one.
        /// Every site carries it, the runway and the alternate sites included.
        /// Both fields are <c>null</c> when the save's vessel list is not
        /// loaded, rather than a false "clear".</para>
        /// </summary>
        private Dictionary<string, object?>? BuildSpaceCenter()
        {
            var setup = PSystemSetup.Instance;
            if (setup == null)
            {
                return null;
            }

            var launchSites = setup.LaunchSites;
            if (launchSites == null)
            {
                return null;
            }

            var saved = ReadSavedVessels();
            var standing = LaunchSiteStanding.Gather(_launchSiteVehicles?.Invoke());
            var limits = _launchSiteLimits?.Invoke();

            var sites = new List<object?>(launchSites.Count + 2);
            var emitted = new HashSet<string>();

            var facilities = setup.SpaceCenterFacilityLaunchSites;
            if (facilities != null)
            {
                foreach (var facility in facilities)
                {
                    var name = facility?.name;
                    if (facility == null || name == null || !emitted.Add(name))
                    {
                        continue;
                    }

                    double? latitude = null;
                    double? longitude = null;
                    if (facility.spawnPoints != null)
                    {
                        foreach (var spawnPoint in facility.spawnPoints)
                        {
                            if (spawnPoint != null && spawnPoint.latlonaltSet)
                            {
                                latitude = spawnPoint.latitude;
                                longitude = spawnPoint.longitude;
                                break;
                            }
                        }
                    }

                    var holder = saved == null ? null : LaunchSiteOccupancy.Holder(name, saved);
                    sites.Add(new Dictionary<string, object?>
                    {
                        ["name"] = name,
                        ["displayName"] = GameWords.LaunchSiteName(name),
                        ["editorFacility"] = facility.editorFacility.ToString(),
                        ["body"] = facility.hostBody != null ? facility.hostBody.bodyName : null,
                        ["isStock"] = true,
                        ["padOccupied"] = saved == null ? null : (object?)(holder != null),
                        ["padVesselTitle"] = holder,
                        ["padVesselId"] = saved == null ? null : LaunchSiteOccupancy.HolderId(name, saved),
                        ["standingVehicles"] = LaunchSiteStanding.NamesAt(name, standing),
                        ["launchableVehicles"] = LaunchSiteStanding.LaunchableAt(name, facility.editorFacility.ToString(), limits),
                        ["latitude"] = latitude,
                        ["longitude"] = longitude,
                    });
                }
            }

            foreach (var site in launchSites)
            {
                if (site == null || (site.name != null && !emitted.Add(site.name)))
                {
                    continue;
                }

                var name = site.name;
                var isStock = name != null && setup.IsStockLaunchSite(name);

                var body = site.Body;

                // spaceCenter.pois needs a coordinate per site to place it on
                // the map; the first spawn point that actually has one set
                // (LaunchSite.SpawnPoint.latlonaltSet) wins - most sites carry
                // exactly one. Both null when no spawn point has a set
                // coordinate - SpaceCenterViewProvider.BuildPois skips such a
                // site rather than emit a fabricated (0,0).
                double? spawnLatitude = null;
                double? spawnLongitude = null;
                var spawnPoints = site.spawnPoints;
                if (spawnPoints != null)
                {
                    foreach (var spawnPoint in spawnPoints)
                    {
                        if (spawnPoint != null && spawnPoint.latlonaltSet)
                        {
                            spawnLatitude = spawnPoint.latitude;
                            spawnLongitude = spawnPoint.longitude;
                            break;
                        }
                    }
                }

                var siteHolder = saved == null ? null : LaunchSiteOccupancy.Holder(name, saved);
                sites.Add(new Dictionary<string, object?>
                {
                    ["name"] = name,
                    ["displayName"] = name != null ? GameWords.LaunchSiteName(name) : site.launchSiteName,
                    ["editorFacility"] = site.editorFacility.ToString(),
                    ["body"] = body != null ? body.bodyName : null,
                    ["isStock"] = isStock,
                    ["padOccupied"] = saved == null ? null : (object?)(siteHolder != null),
                    ["padVesselTitle"] = siteHolder,
                    ["padVesselId"] = saved == null ? null : LaunchSiteOccupancy.HolderId(name, saved),
                    ["standingVehicles"] = LaunchSiteStanding.NamesAt(name, standing),
                    ["launchableVehicles"] = LaunchSiteStanding.LaunchableAt(name, site.editorFacility.ToString(), limits),
                    ["latitude"] = spawnLatitude,
                    ["longitude"] = spawnLongitude,
                });
            }

            return new Dictionary<string, object?>
            {
                ["launchSites"] = sites,
            };
        }

        /// <summary>
        /// The save's vessel list as the launch-site rule reads it, from the same
        /// <c>flightState</c> stock's <c>LaunchSiteClear</c> walks; null when
        /// there is no loaded game to ask.
        /// </summary>
        private static List<SiteVessel>? ReadSavedVessels()
        {
            var state = HighLogic.CurrentGame?.flightState;
            var protos = state?.protoVessels;
            if (protos == null)
            {
                return null;
            }

            var saved = new List<SiteVessel>(protos.Count);
            foreach (var proto in protos)
            {
                if (proto == null)
                {
                    continue;
                }

                saved.Add(new SiteVessel(proto.landedAt, GameWords.VesselName(proto.vesselName), proto.vesselType <= VesselType.Debris, proto.vesselID.ToString()));
            }

            return saved;
        }

        /// <summary>
        /// Primitives-only snapshot of the surface contract-waypoint roster -
        /// <c>FinePrint.WaypointManager.Instance().Waypoints</c> filtered down
        /// to genuine contract targets (<c>contractReference != null</c>) that
        /// sit on a surface (<c>isOnSurface</c>) - the raw contract state name
        /// is passed through unfiltered (the Active/Offered inclusion decision
        /// is <c>SpaceCenterViewProvider.BuildPois</c>'s job, the same
        /// capture-&gt;provider split <see cref="BuildCrewRoster"/> uses for
        /// <c>rosterStatus</c>). Returns <c>null</c> - the whole list - when
        /// <c>WaypointManager.Instance()</c> isn't ready (pre-load / main
        /// menu), so the provider distinguishes "no data yet" from "zero
        /// targets."
        /// </summary>
        private static List<object?>? BuildContractTargets()
        {
            var manager = FinePrint.WaypointManager.Instance();
            var waypoints = manager != null ? manager.Waypoints : null;
            if (waypoints == null)
            {
                return null;
            }

            var targets = new List<object?>();
            foreach (var wp in waypoints)
            {
                if (wp == null || wp.contractReference == null)
                {
                    continue;
                }

                var contract = wp.contractReference;
                targets.Add(new Dictionary<string, object?>
                {
                    ["navigationId"] = wp.navigationId.ToString(),
                    ["celestialName"] = wp.celestialName,
                    ["latitude"] = wp.latitude,
                    ["longitude"] = wp.longitude,
                    ["isOnSurface"] = wp.isOnSurface,
                    ["contractState"] = contract.ContractState.ToString(),
                    ["contractTitle"] = contract.Title,
                    ["contractAgent"] = contract.Agent != null ? contract.Agent.Name : null,
                    ["contractFundsAdvance"] = contract.FundsAdvance,
                    ["contractFundsCompletion"] = contract.FundsCompletion,
                    ["contractDateDeadline"] = contract.DateDeadline,
                });
            }

            return targets;
        }

        /// <summary>
        /// Attaches <paramref name="build"/>'s result under
        /// <c>values["spaceCenter"][<paramref name="key"/>]</c>, creating the
        /// <c>spaceCenter</c> group if <see cref="BuildSpaceCenter"/> didn't (its
        /// gating differs from these sub-groups'). A <c>null</c> result attaches
        /// nothing - the "no data yet" signal the providers read as a null
        /// payload - and each attach has its own try so one sub-group's failure
        /// never drops another or the launch-site roster.
        /// </summary>
        private static void AttachSpaceCenterGroup(Dictionary<string, object?> values, string key, Func<object?> build)
        {
            try
            {
                object? built;
                using (SampleTiming.Part("spaceCenter." + key))
                {
                    built = build();
                }
                if (built == null)
                {
                    return;
                }

                if (!(values.TryGetValue("spaceCenter", out var existing) && existing is Dictionary<string, object?> group))
                {
                    group = new Dictionary<string, object?>();
                    values["spaceCenter"] = group;
                }

                group[key] = built;
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("space-center " + key + " snapshot build failed, omitting", ex, key);
            }
        }

        /// <summary>
        /// Primitives-only snapshot of one kerbal, shared by the hired-crew
        /// roster and the Astronaut Complex applicant pool so both ride the
        /// same wire shape (<c>CrewRosterEntry</c>). <c>rosterStatus</c> and
        /// <paramref name="isApplicant"/> are passed through raw;
        /// <c>SpaceCenterViewProvider</c> folds them into <c>available</c>/
        /// <c>unavailableReason</c>/<c>situation</c>, the same capture-&gt;provider
        /// split <see cref="BuildScene"/> uses. <c>experienceTrait</c> can be
        /// null before a kerbal's stats have loaded, so its description fields
        /// are read defensively rather than assumed present.
        /// </summary>
        /// <summary>
        /// One kerbal's standing, plus who decided it: the elected backend's
        /// answer where it has one, otherwise the contract's own map of KSP's
        /// roster status.
        ///
        /// <para>The elected capability is exclusive, so when a mod backend wins
        /// it is the only one reachable, and it is handed every kerbal rather
        /// than only the ones it knows about. A backend that declines (null, or
        /// a null standing) is not a failure: it is the ordinary answer for the
        /// majority of a roster, and the default has to stand for it here rather
        /// than leave a hole.</para>
        ///
        /// <para>Fail-soft: a backend that throws costs this kerbal its
        /// correction and nothing else. A crew roster must not be able to take
        /// the whole space-centre capture down.</para>
        /// </summary>
        private CrewStandingResolution ReadCrewStanding(CrewStandingQuery query)
        {
            ICrewStandingBackend? backend;
            try
            {
                backend = _crewStandingBackend?.Invoke();
            }
            catch (Exception)
            {
                backend = null;
            }
            if (backend == null)
            {
                return CrewStandings.Resolve(query, null);
            }

            CrewStandingReading? reading;
            try
            {
                reading = backend.Read(query);
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("crew-standing backend threw for " + query.KerbalName + ", falling back to the roster status", ex);
                reading = null;
            }

            return CrewStandings.Resolve(query, reading);
        }

        private Dictionary<string, object?> BuildCrewEntry(ProtoCrewMember pcm, bool isApplicant, double ut)
        {
            var trait = pcm.experienceTrait;
            var ordinal = (int)pcm.rosterStatus;
            var standing = ReadCrewStanding(new CrewStandingQuery
            {
                KerbalName = pcm.name,
                // An applicant is not in the roster and has no RosterStatus at
                // all, so it is withheld rather than defaulted: a backend that
                // saw a zero here would read it as stock's Available.
                RosterStatusOrdinal = isApplicant ? (int?)null : ordinal,
                IsApplicant = isApplicant,
                Inactive = pcm.inactive,
                InactiveUntilUt = pcm.inactiveTimeEnd,
                Ut = ut,
            });

            return new Dictionary<string, object?>
            {
                ["name"] = pcm.name,
                ["trait"] = pcm.trait,
                ["experienceLevel"] = pcm.experienceLevel,
                ["rosterStatus"] = pcm.rosterStatus.ToString(),
                // KSP's own answer, published beside the standing rather than
                // instead of it: the two disagree for a kerbal standing down. See
                // Sitrep.Contract/CrewStanding.cs.
                ["rosterStatusOrdinal"] = ordinal,
                ["standing"] = (int)standing.Standing,
                ["standingAvailable"] = standing.Available,
                ["standingUnavailableReason"] = standing.UnavailableReason,
                ["standingEndsAtUt"] = standing.StandingEndsAtUt,
                ["isApplicant"] = isApplicant,
                ["inactive"] = pcm.inactive,
                ["inactiveUntilUt"] = pcm.inactiveTimeEnd,
                ["courage"] = (double)pcm.courage,
                ["stupidity"] = (double)pcm.stupidity,
                ["experience"] = (double)pcm.experience,
                ["experienceLevelDelta"] = (double)pcm.ExperienceLevelDelta,
                ["roleDescription"] = trait?.Description,
                ["descriptionEffects"] = trait?.DescriptionEffects,
            };
        }

        /// <summary>
        /// Primitives-only snapshot of the hired-crew roster -
        /// <c>HighLogic.CurrentGame.CrewRoster.Crew</c>, which filters on
        /// <c>type == KerbalType.Crew</c> and nothing else (verified in the
        /// disassembly): tourists and applicants are excluded, but a kerbal whose
        /// roster status is Dead or Missing is still owned crew and still here.
        /// That is why the standing matters: an RP-1 retiree carries stock's Dead
        /// and arrives on this list. Each entry is built by
        /// <see cref="BuildCrewEntry"/>. Returns <c>null</c> - the whole list -
        /// when no game is loaded (main menu) so the provider distinguishes "no
        /// data yet" from "zero crew."
        /// </summary>
        private List<object?>? BuildCrewRoster(double ut)
        {
            var game = HighLogic.CurrentGame;
            var roster = game?.CrewRoster;
            if (roster == null)
            {
                return null;
            }

            var crew = new List<object?>();
            foreach (var pcm in roster.Crew)
            {
                if (pcm == null)
                {
                    continue;
                }

                crew.Add(BuildCrewEntry(pcm, isApplicant: false, ut));
            }

            return crew;
        }

        /// <summary>
        /// Primitives-only snapshot of the Astronaut Complex hire tab, the live
        /// applicant pool (<c>KerbalRoster.Applicants</c>) plus the numbers a
        /// hire is gated on: the current active-crew count
        /// (<c>KerbalRoster.GetActiveCrewCount</c>), the facility-tier cap
        /// (<c>GameVariables.GetActiveCrewLimit</c> over the Astronaut Complex's
        /// normalised level), and the next-hire price
        /// (<c>GameVariables.GetRecruitHireCost</c>, a function of the
        /// active-crew count - one figure for the whole pool, not per
        /// applicant). Each applicant is built by <see cref="BuildCrewEntry"/>,
        /// the same shape as the hired-crew roster. Gated on
        /// a career or science game (a sandbox has no applicants to hire), so this
        /// returns <c>null</c> (the whole group omitted) in a sandbox, letting
        /// <c>SpaceCenterViewProvider.BuildAstronautComplex</c> distinguish "not
        /// a game that hires" from "a game with an empty pool." The cost/cap numbers are
        /// captured raw; the KSP-free provider owns any presentation fold.
        /// </summary>
        private Dictionary<string, object?>? BuildAstronautComplex(double ut)
        {
            var roster = HighLogic.CurrentGame?.CrewRoster;
            if (roster == null || !CareerGates.HasCrewHiring(HighLogic.CurrentGame?.Mode))
            {
                return null;
            }

            var gameVariables = GameVariables.Instance;
            var activeCrew = HomeNewsFeed.ActiveCrew(roster.GetActiveCrewCount());
            // A science game hires for nothing and has no price to quote, so the
            // figure is absent there rather than zero.
            double? nextHireCost = gameVariables != null && Funding.Instance != null
                ? (double?)gameVariables.GetRecruitHireCost(activeCrew)
                : null;

            int? crewCapacity = null;
            if (gameVariables != null && ScenarioUpgradeableFacilities.Instance != null)
            {
                var norm = ScenarioUpgradeableFacilities.GetFacilityLevel(SpaceCenterFacility.AstronautComplex);
                crewCapacity = gameVariables.GetActiveCrewLimit(norm);
            }

            // The game only retires expired applicants and tops the pool up when its own
            // Astronaut Complex opens, so a read first does what that screen does.
            roster.Update(ut);

            var applicants = new List<object?>();
            foreach (var pcm in roster.Applicants)
            {
                if (pcm == null)
                {
                    continue;
                }

                applicants.Add(BuildCrewEntry(pcm, isApplicant: true, ut));
            }

            return new Dictionary<string, object?>
            {
                ["applicants"] = applicants,
                ["activeCrew"] = activeCrew,
                ["crewCapacity"] = crewCapacity,
                ["nextHireCost"] = nextHireCost,
            };
        }

        /// <summary>
        /// How often, in real seconds, the saved-ship folders are walked again.
        /// Enumerating them and parsing each <c>.craft</c> file is disk I/O, so it
        /// is not done every tick.
        /// </summary>
        private const double SavedShipsRescanIntervalSeconds = 10.0;

        private static readonly RescanGate SavedShipsRescan = new RescanGate(SavedShipsRescanIntervalSeconds);
        private static List<object?>? _cachedSavedShips;

        /// <summary>
        /// Primitives-only snapshot of the save's saved craft - a disk walk of
        /// the VAB and SPH craft folders
        /// (<c>ShipConstruction.GetShipsPathFor</c>), each <c>.craft</c> file's
        /// metadata read via the stock <c>CraftProfileInfo</c> loader. Career-
        /// read in every game mode and rate-limited to
        /// <see cref="SavedShipsRescan"/> - between scans the cached
        /// list is returned so the disk isn't touched every tick, and no scan
        /// runs at all while <paramref name="wanted"/> is false. Returns
        /// <c>null</c> - the whole list - with no game loaded or before a save folder
        /// exists, so the provider reads "no data yet."
        /// </summary>
        private static List<object?>? BuildSavedShips(double ut, bool wanted, IEnumerable<object?>? launchHandlers)
        {
            var ships = ScanSavedShips(ut, wanted);
            return ships == null ? null : WithLaunchQuotes(WithLastLaunched(ships), launchHandlers);
        }

        /// <summary>
        /// The craft with each one's <c>requiresFunds</c> replaced by what the
        /// launch handler that would perform its launch charges, where one
        /// quotes it. Applied on every read for the same reason as
        /// <see cref="WithLastLaunched"/>: a vehicle a mod has paid for changes
        /// without a rescan.
        /// </summary>
        private static List<object?> WithLaunchQuotes(List<object?> ships, IEnumerable<object?>? launchHandlers)
        {
            if (launchHandlers == null)
            {
                return ships;
            }
            foreach (var entry in ships)
            {
                if (entry is not Dictionary<string, object?> copy)
                {
                    continue;
                }
                var file = copy.TryGetValue("file", out var f) ? f as string : null;
                var facility = copy.TryGetValue("facility", out var fa) ? fa as string : null;
                if (file == null || facility == null)
                {
                    continue;
                }
                var quoted = FlightOpsCommandProvider.QuotedLaunchCost(launchHandlers, file, facility);
                if (quoted != null)
                {
                    copy["requiresFunds"] = quoted.Value;
                }
            }
            return ships;
        }

        /// <summary>
        /// The scanned craft with each one's last launch added: the recorded launch
        /// of its file, else the launch time of the newest vessel in the save whose
        /// name is the craft's, marked as matched by name. Applied on every read
        /// rather than into the scan's cache, so a launch shows without a rescan.
        /// </summary>
        private static List<object?> WithLastLaunched(List<object?> scanned)
        {
            var vessels = new List<KeyValuePair<string, double>>();
            var protoVessels = HighLogic.CurrentGame?.flightState?.protoVessels;
            if (protoVessels != null)
            {
                foreach (var proto in protoVessels)
                {
                    if (proto == null)
                    {
                        continue;
                    }

                    var vesselName = GameWords.VesselName(proto.vesselName);
                    var launched = CraftLaunchLog.VesselLaunchTime(proto.situation == Vessel.Situations.PRELAUNCH, proto.launchTime);
                    if (!string.IsNullOrEmpty(vesselName) && launched != null)
                    {
                        vessels.Add(new KeyValuePair<string, double>(vesselName, launched.Value));
                    }
                }
            }

            var ships = new List<object?>(scanned.Count);
            foreach (var entry in scanned)
            {
                if (entry is not Dictionary<string, object?> raw)
                {
                    ships.Add(entry);
                    continue;
                }

                var copy = new Dictionary<string, object?>(raw);
                var name = raw.TryGetValue("name", out var n) ? n as string : null;
                var file = raw.TryGetValue("file", out var f) ? f as string : null;
                var facility = raw.TryGetValue("facility", out var fa) ? fa as string : null;
                if (facility != null && file != null && name != null)
                {
                    var recorded = CraftLaunchLog.Current.Recorded(facility, file, name);
                    var matched = recorded == null ? CraftLaunchLog.NewestVesselLaunch(vessels, name) : null;
                    if (recorded != null || matched != null)
                    {
                        copy["lastLaunchedUt"] = recorded ?? matched;
                        copy["lastLaunchedByName"] = recorded == null;
                    }
                }
                ships.Add(copy);
            }

            return ships;
        }

        /// <summary>
        /// What the craft needs to fly, read off each part's prefab: its seats
        /// and its command module's minimum crew. Null when any part is not
        /// installed, since the prefab cannot be read and a guess would put a
        /// wrong fact on the wire.
        /// </summary>
        private static Career.CraftControlFacts? ReadCraftControl(ConfigNode craft, bool everyPartInstalled)
        {
            if (!everyPartInstalled)
            {
                return null;
            }

            var parts = new List<Career.CraftPart>();
            foreach (var partNode in craft.GetNodes("PART"))
            {
                var name = CraftCatalogueBackend.PartNameFrom(partNode);
                var prefab = string.IsNullOrEmpty(name) ? null : PartLoader.getPartInfoByName(name)?.partPrefab;
                if (prefab == null)
                {
                    return null;
                }

                int? minimumCrew = null;
                foreach (var command in prefab.Modules.GetModules<ModuleCommand>())
                {
                    if (minimumCrew == null || command.minimumCrew < minimumCrew)
                    {
                        minimumCrew = command.minimumCrew;
                    }
                }

                parts.Add(new Career.CraftPart(prefab.CrewCapacity, minimumCrew));
            }

            return Career.CraftControl.Read(parts);
        }

        private static readonly SavedShipParseMemo _unbuildableCraft = new SavedShipParseMemo();

        /*
         * A craft that can be built is read again only when its file was written or the parts the
         * install can offer changed, which is what the read depends on besides the file. Loading
         * and parsing every craft file on the main thread is most of a rescan.
         */
        private static readonly SavedShipParseMemo _builtCraft = new SavedShipParseMemo();

        /*
         * What the rescan of an unchanged folder depends on besides the files: which parts the
         * career can offer, which moves on a research or a purchase. A rescan that finds the same
         * files at the same stamps under the same epoch hands back the last list untouched, and
         * the full pass still runs once a minute in case a mod moved the availability unseen.
         */
        private static int _partAvailabilityEpoch;
        private static string? _savedShipsSignature;
        private static int _savedShipsEpoch;
        private static double _savedShipsFullPassWall;
        private static bool _savedShipsPricingPending;
        private const double SavedShipsFullPassSeconds = 60.0;

        private void OnPartAvailabilityChanged(GameEvents.HostTargetAction<RDTech, RDTech.OperationResult> researched)
        {
            System.Threading.Interlocked.Increment(ref _partAvailabilityEpoch);
            CareerMoved();
        }

        private void OnPartAvailabilityChanged(AvailablePart purchased)
        {
            System.Threading.Interlocked.Increment(ref _partAvailabilityEpoch);
            CareerMoved();
        }

        /*
         * The cost in a craft file leaves out what modules add, and the rollout charges it all, so
         * a craft is priced again with its modules once per file version and parts set. That loads
         * every part of the craft, a long frame and a collection's worth of garbage, so one craft is
         * priced per scan, never in flight where nothing can be launched, and the price is kept on
         * disk so the next launch of the game does not pay it again. Until its turn a craft keeps
         * the file's cost. A craft naming a part this install lacks cannot be loaded, so it is
         * never priced and always keeps the file's cost.
         */
        private const int ModulePricingsPerScan = 1;
        private static readonly CraftPriceBook SavedShipCosts = new CraftPriceBook(
            Path.Combine(KSPUtil.ApplicationRootPath, "GameData", "Gonogo", "PluginData", "craft-prices.txt"),
            (message, ex) => GonogoLog.Warn(message, ex));

        private static string? _partsFingerprint;

        /// <summary>The fingerprint of the install's parts, taken once: the parts and assemblies are loaded before any game.</summary>
        private static string PartsFingerprint()
        {
            if (_partsFingerprint != null)
            {
                return _partsFingerprint;
            }

            var parts = new List<KeyValuePair<string, double>>();
            foreach (var part in PartLoader.LoadedPartsList)
            {
                if (part != null)
                {
                    parts.Add(new KeyValuePair<string, double>(part.name, part.cost));
                }
            }
            var assemblies = new List<string>();
            foreach (var assembly in AssemblyLoader.loadedAssemblies)
            {
                assemblies.Add(assembly.name + " " + assembly.versionMajor + "." + assembly.versionMinor + "." + assembly.versionRevision);
            }
            _partsFingerprint = CraftPriceBook.Fingerprint(parts, assemblies);
            return _partsFingerprint;
        }

        private static bool CanPriceNow => Funding.Instance != null && HighLogic.LoadedScene != GameScenes.FLIGHT;

        private static void ApplyModulePrice(string file, long stamp, Dictionary<string, object?> entry, ref int budget)
        {
            var fingerprint = PartsFingerprint();
            if (SavedShipCosts.TryGet(file, stamp, fingerprint, out var known))
            {
                if (known != null)
                {
                    entry["requiresFunds"] = known.Value;
                }
                return;
            }

            if (Funding.Instance == null)
            {
                return;
            }
            if (budget <= 0 || !CanPriceNow)
            {
                _savedShipsPricingPending = true;
                return;
            }

            budget--;
            var root = ConfigNode.Load(file);
            var cost = root == null ? (double?)null : CraftCatalogueBackend.CostWithModules(root);
            SavedShipCosts.Put(file, stamp, fingerprint, cost);
            if (cost != null)
            {
                entry["requiresFunds"] = cost.Value;
            }
        }

        private static List<object?>? ScanSavedShips(double ut, bool wanted)
        {
            var game = HighLogic.CurrentGame;
            if (game == null)
            {
                _cachedSavedShips = null;
                SavedShipsRescan.Forget();
                return null;
            }

            var gameName = HighLogic.SaveFolder;
            if (string.IsNullOrEmpty(gameName))
            {
                return null;
            }

            // Nobody is reading the list, so the disk is left alone and the last
            // scan stands in. A subscriber arriving finds the cache due again.
            if (!wanted)
            {
                return _cachedSavedShips;
            }

            var wallSeconds = System.Diagnostics.Stopwatch.GetTimestamp() / (double)System.Diagnostics.Stopwatch.Frequency;
            if (_cachedSavedShips != null && !SavedShipsRescan.Due(gameName, ut, wallSeconds))
            {
                return _cachedSavedShips;
            }

            string signature;
            using (SampleTiming.Part("savedShips.list"))
            {
                signature = SavedShipsSignature(gameName);
            }
            if (_cachedSavedShips != null
                && !(_savedShipsPricingPending && CanPriceNow)
                && string.Equals(signature, _savedShipsSignature, StringComparison.Ordinal)
                && _savedShipsEpoch == _partAvailabilityEpoch
                && wallSeconds - _savedShipsFullPassWall < SavedShipsFullPassSeconds)
            {
                SavedShipsRescan.Scanned(gameName, ut, wallSeconds);
                return _cachedSavedShips;
            }

            var epoch = _partAvailabilityEpoch;
            _savedShipsPricingPending = false;
            var ships = new List<object?>();
            var seenFiles = new HashSet<string>();
            var modulePricings = ModulePricingsPerScan;
            foreach (var facility in new[] { EditorFacility.VAB, EditorFacility.SPH })
            {
                string path;
                try
                {
                    path = ShipConstruction.GetShipsPathFor(gameName, facility);
                }
                catch (Exception ex)
                {
                    GonogoLog.Warn("saved-ships path lookup failed for " + facility + ", skipping", ex);
                    continue;
                }

                if (string.IsNullOrEmpty(path) || !Directory.Exists(path))
                {
                    continue;
                }

                foreach (var file in Directory.GetFiles(path, "*.craft"))
                {
                    try
                    {
                        var fileStamp = File.GetLastWriteTimeUtc(file).Ticks;
                        var known = _builtCraft.Recall(file, fileStamp);
                        if (known?.UnavailableWhenRead != null && SameParts(MissingPartsNames(known.PartNames), known.UnavailableWhenRead))
                        {
                            seenFiles.Add(file);
                            var kept = new Dictionary<string, object?>(known.Fields);
                            ApplyModulePrice(file, fileStamp, kept, ref modulePricings);
                            ships.Add(kept);
                            continue;
                        }

                        // A craft naming a part this install lacks stays so until the game restarts, so its file is not read again.
                        var remembered = _unbuildableCraft.Recall(file, fileStamp);
                        if (remembered != null)
                        {
                            seenFiles.Add(file);
                            var again = new Dictionary<string, object?>(remembered.Fields);
                            again["missingParts"] = MissingPartsNow(remembered.PartNames);
                            ships.Add(again);
                            continue;
                        }

                        var root = ConfigNode.Load(file);
                        if (root == null)
                        {
                            continue;
                        }

                        seenFiles.Add(file);
                        var stamp = fileStamp;
                        var buildable = CraftHasEveryPart(root);

                        var info = new CraftProfileInfo();
                        info.LoadDetailsFromCraftFile(root, file);

                        var missing = new List<object?>();
                        if (info.UnavailableShipParts != null)
                        {
                            foreach (var part in info.UnavailableShipParts)
                            {
                                missing.Add(part);
                            }
                        }

                        var control = ReadCraftControl(root, missing.Count == 0);

                        var entry = new Dictionary<string, object?>
                        {
                            ["name"] = GameWords.CraftName(info.shipName, Path.GetFileNameWithoutExtension(file)),
                            ["file"] = Path.GetFileNameWithoutExtension(file),
                            ["partCount"] = info.partCount,
                            ["totalMass"] = info.totalMass,
                            ["facility"] = info.shipFacility.ToString(),
                            // The ordinal is what the client branches on and
                            // sends back; the name is its display label.
                            ["facilityOrdinal"] = (int)info.shipFacility,
                            ["requiresFunds"] = info.totalCost,
                            ["missingParts"] = missing,
                            ["crewSeats"] = control?.CrewSeats,
                            ["canFlyUnmanned"] = control?.CanFlyUnmanned,
                            ["minimumCrew"] = control?.MinimumCrew,
                        };
                        if (buildable)
                        {
                            ApplyModulePrice(file, stamp, entry, ref modulePricings);
                        }

                        ships.Add(entry);
                        if (!buildable)
                        {
                            _unbuildableCraft.Remember(file, stamp, entry, info.partNames ?? new List<string>());
                        }
                        else
                        {
                            var names = info.partNames ?? new List<string>();
                            _builtCraft.Remember(file, stamp, new Dictionary<string, object?>(entry), names, MissingPartsNames(names));
                        }
                    }
                    catch (Exception ex)
                    {
                        GonogoLog.Warn("saved-ship parse failed for " + file + ", skipping", ex);
                    }
                }
            }

            _unbuildableCraft.Retain(seenFiles);
            _builtCraft.Retain(seenFiles);
            _cachedSavedShips = ships;
            _savedShipsSignature = signature;
            _savedShipsEpoch = epoch;
            _savedShipsFullPassWall = wallSeconds;
            SavedShipsRescan.Scanned(gameName, ut, wallSeconds);
            return ships;
        }

        /// <summary>Every craft file of both hangars with the time it was written, as one string to compare scans by.</summary>
        private static string SavedShipsSignature(string gameName)
        {
            var text = new System.Text.StringBuilder();
            foreach (var facility in new[] { EditorFacility.VAB, EditorFacility.SPH })
            {
                try
                {
                    var path = ShipConstruction.GetShipsPathFor(gameName, facility);
                    if (string.IsNullOrEmpty(path) || !Directory.Exists(path))
                    {
                        continue;
                    }

                    foreach (var file in Directory.GetFiles(path, "*.craft"))
                    {
                        text.Append(file).Append('|').Append(File.GetLastWriteTimeUtc(file).Ticks).Append(';');
                    }
                }
                catch (Exception)
                {
                    text.Append("unreadable;").Append((int)facility).Append(';');
                }
            }
            return text.ToString();
        }

        /// <summary>Whether this install's <c>PartLoader</c> knows every part the craft names.</summary>
        private static bool CraftHasEveryPart(ConfigNode craft)
        {
            foreach (var partNode in craft.GetNodes("PART"))
            {
                var name = CraftCatalogueBackend.PartNameFrom(partNode);
                if (!string.IsNullOrEmpty(name) && PartLoader.getPartInfoByName(name) == null)
                {
                    return false;
                }
            }
            return true;
        }

        private static List<string> MissingPartsNames(IReadOnlyList<string> partNames)
        {
            var missing = new List<string>();
            foreach (var name in partNames)
            {
                var part = PartLoader.getPartInfoByName(name);
                if (part == null || !ResearchAndDevelopment.PartTechAvailable(part))
                {
                    missing.Add(name);
                }
            }
            return missing;
        }

        private static bool SameParts(IReadOnlyList<string> a, IReadOnlyList<string> b)
        {
            if (a.Count != b.Count)
            {
                return false;
            }
            for (var i = 0; i < a.Count; i++)
            {
                if (!string.Equals(a[i], b[i], StringComparison.Ordinal))
                {
                    return false;
                }
            }
            return true;
        }

        /// <summary>The parts a remembered craft cannot be built from now: absent from the install, or not yet unlocked.</summary>
        private static List<object?> MissingPartsNow(IReadOnlyList<string> partNames)
        {
            var missing = new List<object?>();
            foreach (var name in partNames)
            {
                var part = PartLoader.getPartInfoByName(name);
                if (part == null || !ResearchAndDevelopment.PartTechAvailable(part))
                {
                    missing.Add(name);
                }
            }
            return missing;
        }

        /// <summary>
        /// The count of parts the player can place right now. In career this is
        /// tech-unlocked and purchased (<c>ResearchAndDevelopment.
        /// PartTechAvailable</c> + <c>PartModelPurchased</c>) over
        /// <c>PartLoader.LoadedPartsList</c>; outside career everything in the
        /// catalogue is placeable, so its full count is emitted. The
        /// <c>PartLoader.parts</c> field is not the list the R&amp;D tree reads.
        /// Returns <c>null</c>
        /// when <c>PartLoader</c> isn't ready (pre-load), or in career when
        /// <c>ResearchAndDevelopment.Instance</c> isn't ready, so the provider
        /// reads "no data yet."
        /// </summary>
        private static int? BuildPartsAvailable()
        {
            var loaded = PartLoader.Instance != null ? PartLoader.LoadedPartsList : null;
            if (loaded == null)
            {
                return null;
            }

            var game = HighLogic.CurrentGame;
            var researched = Gates.CareerGates.HasResearchTree(game?.Mode);
            if (!researched)
            {
                return loaded.Count;
            }

            if (ResearchAndDevelopment.Instance == null)
            {
                return null;
            }

            // Part purchases are paid in funds, which a science game does not have.
            var purchases = game!.Mode == Game.Modes.CAREER;

            var count = 0;
            foreach (var part in loaded)
            {
                if (part == null)
                {
                    continue;
                }

                if (ResearchAndDevelopment.PartTechAvailable(part)
                    && (!purchases || ResearchAndDevelopment.PartModelPurchased(part)))
                {
                    count++;
                }
            }

            return count;
        }


        /// <summary>
        /// The <c>SpaceCenterFacility</c> ids <see cref="BuildCareerFacilities"/>
        /// walks: every member of the enum, derived rather than written out.
        ///
        /// <para>This was a hand-written list of nine. It was complete, which is
        /// the problem with a list like it: nothing says so, and nothing would
        /// say otherwise the day KSP adds a tenth facility. The walk would simply
        /// not visit it, the client would show eight buildings out of nine, and
        /// no test in the tree would notice. Same shape as the action-group
        /// table beside it, so the same fix.</para>
        /// </summary>
        private static readonly SpaceCenterFacility[] TrackedFacilities =
            ((SpaceCenterFacility[])Enum.GetValues(typeof(SpaceCenterFacility)))
            .OrderBy(f => (int)f)
            .ToArray();

        /// <summary>
        /// Primitives-only snapshot of KSP's career-mode state - the
        /// funds/reputation/science balances, per-facility level/upgrade
        /// cost, active+offered contracts, active strategies, and unlocked
        /// tech count. Scene-independent (career state is global, unlike
        /// vessel/body data), so <see cref="Sample"/> attempts this every
        /// tick regardless of <c>FlightGlobals</c> readiness.
        ///
        /// <para>Returns <c>null</c> - the whole group, never a partial or
        /// fabricated-zero one - whenever the active save isn't career mode:
        /// Sandbox has no <c>Funding</c>/<c>ContractSystem</c>/
        /// <c>StrategySystem</c> to read at all, so reporting zeros there
        /// would be indistinguishable from "a career save with genuinely
        /// zero funds," which is exactly the kind of fabricated-sentinel
        /// this class's every other <c>Build*</c> helper refuses to do (see
        /// <see cref="BuildResources"/>'s doc comment for the same
        /// discipline). <c>Game.Modes.SCIENCE_SANDBOX</c> has
        /// <c>ResearchAndDevelopment</c> but no <c>Funding</c>/
        /// <c>ContractSystem</c>/<c>StrategySystem</c>/
        /// <c>ScenarioUpgradeableFacilities</c>, so it reports only the
        /// science balance and the tech tree.</para>
        /// </summary>
        private static string? BuildGameMode()
        {
            var game = HighLogic.CurrentGame;
            if (game == null)
            {
                return null;
            }

            // Raw Game.Modes name passed straight through (not pre-mapped) so
            // the provider (CareerViewProvider.ParseGameMode) owns the
            // enum-fold, same capture->provider split as every other pair
            // here. Emitted in ALL modes - unlike BuildCareer, which returns
            // null outside CAREER. HighLogic.CurrentGame.Mode is a Game.Modes
            // field (decompile-verified).
            return game.Mode.ToString();
        }

        /// <summary>
        /// Main-thread: <see cref="BuildCareer"/>, or the last one built while it still
        /// answers (see <see cref="CareerKept"/>), which the engine is told of so the
        /// career's readers wait for a sample that builds it.
        /// </summary>
        private static Dictionary<string, object?>? CareerBuiltOrKept(double ut)
        {
            var epoch = System.Threading.Volatile.Read(ref _careerEpoch);
            var wall = System.Diagnostics.Stopwatch.GetTimestamp() / (double)System.Diagnostics.Stopwatch.Frequency;
            var signature = ObjectivesSettledSignature();
            var save = HighLogic.CurrentGame;
            if (CareerKept.TryReuse(ut, wall, epoch, signature, save, FullSampleGate?.Invoke() ?? true, out var kept))
            {
                GroupReused?.Invoke(SnapshotGroups.Career);
                return kept;
            }

            var built = BuildCareer();
            CareerKept.Keep(built, ut, wall, epoch, signature, save);
            return built;
        }

        /// <summary>The settled objectives as the career group carries them, compared rather than read: their count and the newest.</summary>
        private static string ObjectivesSettledSignature()
        {
            var book = ObjectiveDelay.ObjectiveDelayLine.Book;
            if (book == null)
            {
                return "";
            }
            var count = 0;
            var lastKey = "";
            var lastUt = 0.0;
            foreach (var settled in book.Settled)
            {
                count++;
                lastKey = settled.Key;
                lastUt = settled.SettledUt;
            }
            return count + "|" + lastKey + "|" + lastUt.ToString("R", System.Globalization.CultureInfo.InvariantCulture);
        }

        private static Dictionary<string, object?>? BuildCareer()
        {
            var game = HighLogic.CurrentGame;
            if (game == null || !CareerGates.HasResearchTree(game.Mode))
            {
                return null;
            }

            var career = new Dictionary<string, object?>();
            TryBuildGroup(career, "balances", BuildCareerBalances);
            if (game.Mode != Game.Modes.CAREER)
            {
                // A science game has the research tree and its science balance
                // and nothing else of a career: no funds, reputation, contracts,
                // strategies or upgradeable buildings, so those groups are left
                // out rather than read as empty.
                TryBuildGroup(career, "tech", BuildCareerTech);
                return career;
            }

            TryBuildGroup(career, "facilities", BuildCareerFacilities);
            TryBuildGroup(career, "contracts", BuildCareerContracts);
            TryBuildGroup(career, "strategies", BuildCareerStrategies);
            TryBuildGroup(career, "tech", BuildCareerTech);
            career["objectivesSettled"] = BuildObjectivesSettled();
            return career;
        }

        /// <summary>The objective changes the delay line has settled, oldest first; empty while no save's line is bound.</summary>
        private static List<object?> BuildObjectivesSettled()
        {
            var result = new List<object?>();
            var book = ObjectiveDelay.ObjectiveDelayLine.Book;
            if (book == null)
            {
                return result;
            }
            foreach (var settled in book.Settled)
            {
                result.Add(new Dictionary<string, object?>
                {
                    ["key"] = settled.Key,
                    ["outcome"] = settled.Outcome.ToString(),
                    ["ut"] = settled.SettledUt,
                });
            }
            return result;
        }

        /// <summary>
        /// Funds/reputation/science - confirmed via decompile as
        /// <c>Funding.Instance.Funds</c> (double), <c>Reputation.Instance.
        /// reputation</c> (float property, lowercase - the decompiled
        /// source really does expose it that way, alongside the
        /// unrelated static <c>CurrentRep</c>), and <c>ResearchAndDevelopment.
        /// Instance.Science</c> (float). Each of these three lazy
        /// <c>ScenarioModule</c> singletons is independently null-checked -
        /// they can be transiently null even in career mode (e.g. mid
        /// scene-transition, right after <see cref="BuildCareer"/>'s own
        /// mode gate already passed) - so a hiccup in one doesn't blank the
        /// other two.
        /// </summary>
        private static Dictionary<string, object?>? BuildCareerBalances()
        {
            var funding = Funding.Instance;
            var reputation = Reputation.Instance;
            var rnd = ResearchAndDevelopment.Instance;
            if (funding == null && reputation == null && rnd == null)
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["funds"] = funding != null ? (double?)BalanceRounding.Round(funding.Funds) : null,
                ["reputation"] = reputation != null ? (double?)BalanceRounding.Round(reputation.reputation) : null,
                ["science"] = rnd != null ? (double?)BalanceRounding.Round(rnd.Science) : null,
            };
        }

        /// <summary>
        /// Per-facility integer tier/upgrade-cost, keyed by the raw
        /// <c>SpaceCenterFacility</c> enum name (e.g. <c>"LaunchPad"</c> -
        /// decompile-confirmed exact 9-member set: Administration/
        /// AstronautComplex/LaunchPad/MissionControl/ResearchAndDevelopment/
        /// Runway/TrackingStation/SpaceplaneHangar/VehicleAssemblyBuilding).
        ///
        /// <para>Read from the registered component's
        /// <c>UpgradeableFacility.FacilityLevel</c>/<c>MaxLevel</c> (0-based:
        /// <c>MaxLevel</c> is the top tier's own index) rather than
        /// <c>ScenarioUpgradeableFacilities.GetFacilityLevel</c>, whose
        /// fractional [0,1] reading cannot be turned into a tier without the
        /// tier count, which only the component has.</para>
        ///
        /// <para><b>A facility that cannot be read is left out, and a capture
        /// where none can be read is <c>null</c>.</b> The reading is gone
        /// through most of a session. Absence is said by omission, once, and
        /// the <c>career.facilities</c> channel is declared
        /// <c>NullIsUnreadable</c> so a whole-capture null goes out as
        /// silence: the client holds its last reading and dates it.</para>
        ///
        /// <para>Off-scene (the Tracking Station) the persisted level is
        /// normalised (<c>UpgradeableFacility.Save</c> writes <c>lvl =
        /// FacilityLevel / MaxLevel</c>) and the ladder lives only on the
        /// component, so the tier is read against the ladder
        /// <see cref="FacilityLadder"/> remembered from a registering scene, and
        /// left out when none has been seen.</para>
        /// </summary>
        private static Dictionary<string, object?>? BuildCareerFacilities()
        {
            if (ScenarioUpgradeableFacilities.Instance == null)
            {
                return null;
            }

            var result = new Dictionary<string, object?>();
            foreach (var facility in TrackedFacilities)
            {
                var facilityName = facility.ToString();
                var sanitizedId = ScenarioUpgradeableFacilities.SlashSanitize(facilityName);

                if (!ScenarioUpgradeableFacilities.protoUpgradeables.TryGetValue(sanitizedId, out var proto) ||
                    proto == null)
                {
                    continue;
                }

                if (proto.facilityRefs == null || proto.facilityRefs.Count == 0 ||
                    !FacilityLiveness.IsBuilt(proto.facilityRefs[0]))
                {
                    // An absent key says "unreadable here" once, and lets the whole channel be absent when every facility is in this state.
                    var offScene = OffSceneFacilityEntry(facility, sanitizedId, proto);
                    if (offScene != null) result[facilityName] = offScene;
                    continue;
                }

                var live = proto.facilityRefs[0];
                FacilityLadder.Remember(sanitizedId, live);
                result[facilityName] = new Dictionary<string, object?>
                {
                    // The map stays keyed by NAME: rekeying it to a number would
                    // be a breaking retype and would change every consumer's key
                    // walk. The ordinal rides inside the entry so a client can
                    // identify the facility without trusting the key.
                    ["facilityOrdinal"] = (int)facility,
                    ["currentTier"] = live.FacilityLevel,
                    ["maxTier"] = live.MaxLevel,
                    // Stock prices the tier above the top at 0, an upgrade that does not exist.
                    ["upgradeCost"] = live.FacilityLevel >= live.MaxLevel ? null : (double?)live.GetUpgradeCost(),
                };
            }

            return result.Count > 0 ? result : null;
        }

        /// <summary>
        /// A facility's entry where no component is registered: the save's
        /// persisted tier read against the ladder remembered from a registering
        /// scene, priced as <c>GetUpgradeCost</c> prices it. Null when no ladder
        /// has been seen this session.
        /// </summary>
        private static Dictionary<string, object?>? OffSceneFacilityEntry(
            SpaceCenterFacility facility,
            string sanitizedId,
            ScenarioUpgradeableFacilities.ProtoUpgradeable proto)
        {
            if (proto.configNode == null || !FacilityLadder.TryGet(sanitizedId, out var rungs)) return null;
            var tier = OffSceneFacilityUpgrade.PersistedTier(proto.configNode, rungs.MaxLevel);
            var raw = FacilityLadder.NextTierCost(rungs, tier);
            var multiplier = HighLogic.LoadedSceneIsGame && HighLogic.CurrentGame != null
                ? HighLogic.CurrentGame.Parameters.Career.FundsLossMultiplier
                : 1f;
            return new Dictionary<string, object?>
            {
                ["facilityOrdinal"] = (int)facility,
                ["currentTier"] = tier,
                ["maxTier"] = rungs.MaxLevel,
                ["upgradeCost"] = raw.HasValue ? raw.Value * multiplier : (double?)null,
            };
        }

        /// <summary>Bound on each recently-finished contracts list: the last N
        /// contracts finished in that state, by finish date, newest-first.</summary>
        private const int CompletedRecentLimit = 10;

        private static readonly StandingContracts<Dictionary<string, object?>> ContractBoard =
            new StandingContracts<Dictionary<string, object?>>();

        private static readonly System.Reflection.FieldInfo? ContractVersion = typeof(ContractSystem).GetField(
            ContractLoad.VersionField, System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);

        private static Dictionary<string, object?>? BuildCareerContracts()
        {
            var system = ContractSystem.Instance;
            var version = system == null ? null : ContractVersion?.GetValue(system) as string;
            return ContractBoard.Answer(ContractLoad.Finished(ContractSystem.loaded, version), HighLogic.SaveFolder ?? "", Planetarium.GetUniversalTime(), ReadCareerContracts);
        }

        /// <summary>
        /// Active + offered contracts (title/agent/rewards/advance/deadline/
        /// state) from <c>ContractSystem.Instance.Contracts</c> - the list
        /// of NOT-YET-FINISHED contracts - Plus a bounded recently-completed
        /// list from the separate <c>ContractSystem.Instance.ContractsFinished</c>
        /// (decompile-confirmed <c>List&lt;Contract&gt;</c>). Finished holds
        /// every terminal contract (completed/failed/expired/cancelled/
        /// withdrawn), so it is filtered to <c>Contract.State.Completed</c>,
        /// sorted newest-first by <c>Contract.DateFinished</c>
        /// (decompile-confirmed public <c>double</c>), and capped to
        /// <see cref="CompletedRecentLimit"/>. Every reward/advance field read
        /// here (<c>FundsAdvance</c>/<c>FundsCompletion</c>/<c>FundsFailure</c>/
        /// <c>ScienceCompletion</c>/<c>ReputationCompletion</c>/
        /// <c>ReputationFailure</c>) is a plain public field on
        /// <c>Contract</c>, confirmed via decompile - no getter indirection.
        /// Recently-completed and recently-failed entries reuse the exact same
        /// <see cref="BuildContractEntry"/> mapping as active/offered - no extra
        /// fields (their <c>state</c> is always <c>"Completed"</c> or
        /// <c>"Failed"</c>).
        /// </summary>
        private static Dictionary<string, object?>? ReadCareerContracts()
        {
            var system = ContractSystem.Instance;
            if (system == null)
            {
                return null;
            }

            var active = new List<object?>();
            var offered = new List<object?>();
            var all = system.Contracts;
            using (SampleTiming.Part("contracts.open"))
            {
                if (all != null)
                {
                    foreach (var contract in all)
                    {
                        if (contract == null)
                        {
                            continue;
                        }

                        switch (contract.ContractState)
                        {
                            case Contract.State.Active:
                                active.Add(BuildContractEntry(contract));
                                break;
                            case Contract.State.Offered:
                                offered.Add(BuildContractEntry(contract));
                                break;
                        }
                    }
                }
            }

            // The finished index goes first: it refreshes the entries the recent lists are drawn from.
            Dictionary<string, object?>? finished;
            using (SampleTiming.Part("contracts.finished"))
            {
                finished = BuildFinishedById(system);
            }
            List<object?> completedRecent;
            List<object?> failedRecent;
            using (SampleTiming.Part("contracts.recent"))
            {
                completedRecent = BuildFinishedRecent(system, Contract.State.Completed);
                failedRecent = BuildFinishedRecent(system, Contract.State.Failed);
            }

            return new Dictionary<string, object?>
            {
                ["active"] = active,
                ["offered"] = offered,
                ["completedRecent"] = completedRecent,
                ["failedRecent"] = failedRecent,
                ["finished"] = finished,
            };
        }

        // Main thread only. A finished contract no longer changes, so its entry
        // is built once per Contract object; a reload makes new objects, and so
        // new entries for a contract that finished differently this time.
        private static Dictionary<Contract, Dictionary<string, object?>> _finishedEntries =
            new Dictionary<Contract, Dictionary<string, object?>>();

        /// <summary>
        /// Every contract in <c>ContractSystem.ContractsFinished</c>, keyed by id,
        /// in the <see cref="BuildContractEntry"/> shape. In the snapshot only, for
        /// a reader that has to find a contract the recent lists have already
        /// dropped; null when the list could not be read.
        /// </summary>
        private static Dictionary<string, object?>? BuildFinishedById(ContractSystem system)
        {
            var finished = system.ContractsFinished;
            if (finished == null)
            {
                return null;
            }

            var byId = new Dictionary<string, object?>(StringComparer.Ordinal);
            var kept = new Dictionary<Contract, Dictionary<string, object?>>();
            void Index(Contract contract)
            {
                if (!_finishedEntries.TryGetValue(contract, out var entry))
                {
                    entry = BuildContractEntry(contract);
                }
                kept[contract] = entry;
                byId[contract.ContractID.ToString()] = entry;
            }

            foreach (var contract in finished)
            {
                if (contract != null)
                {
                    Index(contract);
                }
            }

            // Stock moves a contract that just finished into ContractsFinished on a
            // later step, so for a tick or two it sits in Contracts in its terminal
            // state, which neither the active list nor the finished list shows.
            if (system.Contracts != null)
            {
                foreach (var contract in system.Contracts)
                {
                    if (contract != null && IsTerminal(contract.ContractState))
                    {
                        Index(contract);
                    }
                }
            }
            _finishedEntries = kept;
            return byId;
        }

        private static bool IsTerminal(Contract.State state) =>
            state != Contract.State.Generated
            && state != Contract.State.Offered
            && state != Contract.State.Active;

        /// <summary>
        /// The last <see cref="CompletedRecentLimit"/> contracts from
        /// <c>ContractSystem.ContractsFinished</c> that finished in
        /// <paramref name="state"/>, newest-first by <c>DateFinished</c>.
        /// </summary>
        private static List<object?> BuildFinishedRecent(ContractSystem system, Contract.State state)
        {
            var result = new List<object?>();
            var finished = system.ContractsFinished;
            if (finished == null)
            {
                return result;
            }

            var matching = new List<Contract>();
            foreach (var contract in finished)
            {
                if (contract != null && contract.ContractState == state)
                {
                    matching.Add(contract);
                }
            }

            matching.Sort((a, b) => b.DateFinished.CompareTo(a.DateFinished));

            for (var i = 0; i < matching.Count && i < CompletedRecentLimit; i++)
            {
                result.Add(_finishedEntries.TryGetValue(matching[i], out var entry) ? entry : BuildContractEntry(matching[i]));
            }

            return result;
        }

        /// <summary>
        /// <c>id</c>/<c>parameters</c> are the M3b career-detail
        /// capture-add: <c>ContractManager</c>/<c>Objectives</c> hard-require
        /// a stable per-contract id (they drop any entry without one) and
        /// <c>parameters</c> drives their whole progress-bar UI - neither
        /// existed on the wire before this session. <c>id</c> is
        /// <c>Contract.ContractID</c> (decompile-confirmed <c>long</c>
        /// field, stringified since KSP contract IDs routinely exceed
        /// <c>Number.MAX_SAFE_INTEGER</c> on the JS side) rather than
        /// <c>ContractGuid</c> - <c>ContractID</c> is the identifier every
        /// other KSP-adjacent surface (save files, other mods) already keys
        /// contracts by.
        /// </summary>
        private static Dictionary<string, object?> BuildContractEntry(Contract contract)
        {
            return new Dictionary<string, object?>
            {
                ["id"] = contract.ContractID.ToString(),
                ["title"] = contract.Title,
                ["agent"] = contract.Agent != null ? contract.Agent.Name : null,
                ["state"] = contract.ContractState.ToString(),
                ["synopsis"] = SafeText(() => contract.Synopsys),
                ["briefing"] = SafeText(() => contract.Description),
                ["notes"] = SafeText(() => contract.Notes),
                ["prestige"] = contract.Prestige.ToString(),
                ["prestigeOrdinal"] = (int)contract.Prestige,
                ["fundsAdvance"] = contract.FundsAdvance,
                ["fundsCompletion"] = contract.FundsCompletion,
                ["fundsFailure"] = contract.FundsFailure,
                ["scienceCompletion"] = (double)contract.ScienceCompletion,
                ["reputationCompletion"] = (double)contract.ReputationCompletion,
                ["reputationFailure"] = (double)contract.ReputationFailure,
                ["dateAccepted"] = contract.DateAccepted,
                ["dateDeadline"] = contract.DateDeadline,
                ["dateExpire"] = contract.DateExpire,
                ["parameters"] = BuildContractParameters(contract),
            };
        }

        /// <summary>
        /// Flat top-level parameter list. Nested sub-parameters are not listed,
        /// but the altitude band of a <c>ReachAltitudeEnvelope</c> nested under
        /// a top-level parameter is carried on that parameter.
        /// <c>ParameterState</c>'s three values (Incomplete/Complete/Failed,
        /// decompile-confirmed) map 1:1 onto the widget's own
        /// <c>ContractParameterState</c> union, so <c>.ToString()</c> is a
        /// safe direct pass-through.
        /// </summary>
        private static List<object?> BuildContractParameters(Contract contract)
        {
            var result = new List<object?>();
            var count = contract.ParameterCount;
            for (var i = 0; i < count; i++)
            {
                var parameter = contract.GetParameter(i);
                if (parameter != null)
                {
                    result.Add(BuildContractParameter(parameter));
                }
            }

            return result;
        }

        private static FinePrint.Utilities.ProgressMilestone? FindMilestone(ContractParameter parameter)
        {
            if (parameter is FinePrint.Contracts.Parameters.ProgressTrackingParameter tracking)
            {
                return tracking.milestone;
            }

            for (var i = 0; i < parameter.ParameterCount; i++)
            {
                var child = parameter.GetParameter(i);
                var found = child == null ? null : FindMilestone(child);
                if (found != null)
                {
                    return found;
                }
            }

            return null;
        }

        /// <summary>The body a milestone is reached at: the one it names, else the home world, where a first-flight goal is set.</summary>
        private static CelestialBody? MilestoneBody(FinePrint.Utilities.ProgressMilestone milestone) =>
            milestone.body != null ? milestone.body : Planetarium.fetch?.Home;

        /// <summary>
        /// The altitude a milestone is reached at, where it has one: the edge of the atmosphere
        /// for reaching space. Null for every other milestone and for a body with no atmosphere to
        /// leave, so a goal with no altitude is not given one.
        /// </summary>
        private static double? MilestoneTargetAltitude(FinePrint.Utilities.ProgressMilestone milestone)
        {
            var body = MilestoneBody(milestone);
            if (milestone.type != FinePrint.Utilities.ProgressType.REACHSPACE || body == null || !body.atmosphere)
            {
                return null;
            }

            return body.atmosphereDepth;
        }

        private static Dictionary<string, object?> BuildContractParameter(ContractParameter parameter)
        {
            var envelope = FindAltitudeEnvelope(parameter);
            var milestone = FindMilestone(parameter);
            var target = ReadObjectiveTarget(parameter);
            var children = new List<object?>();
            for (var i = 0; i < parameter.ParameterCount; i++)
            {
                var child = parameter.GetParameter(i);
                if (child != null)
                {
                    children.Add(BuildContractParameter(child));
                }
            }

            return new Dictionary<string, object?>
            {
                ["title"] = parameter.Title,
                ["state"] = parameter.State.ToString(),
                // The ordinal is what the client branches on; the name is
                // its display label. See Sitrep.Contract/KspEnums.cs.
                ["stateOrdinal"] = (int)parameter.State,
                ["optional"] = parameter.Optional,
                ["notes"] = SafeText(() => parameter.Notes),
                ["children"] = children,
                ["minAltitude"] = envelope?.minAltitude,
                ["maxAltitude"] = envelope?.maxAltitude,
                ["milestone"] = milestone?.type.ToString(),
                ["milestoneBody"] = milestone == null ? null : MilestoneBody(milestone)?.bodyName,
                ["targetAltitude"] = milestone == null ? null : MilestoneTargetAltitude(milestone),
                ["parameterType"] = parameter.GetType().Name,
                ["targetBody"] = target.Body,
                ["situation"] = target.Situation,
                ["reach"] = target.Reach,
                ["requiredMinAltitude"] = target.MinAltitude,
                ["requiredMaxAltitude"] = target.MaxAltitude,
                ["requiredMinSpeed"] = target.MinSpeed,
                ["requiredMaxSpeed"] = target.MaxSpeed,
            };
        }

        /// <summary>What a flight objective asks for, read from the parameter itself and never from its children.</summary>
        private struct ObjectiveTarget
        {
            public string? Body { get; set; }
            public string? Situation { get; set; }
            public string? Reach { get; set; }
            public double? MinAltitude { get; set; }
            public double? MaxAltitude { get; set; }
            public double? MinSpeed { get; set; }
            public double? MaxSpeed { get; set; }
        }

        /// <summary>
        /// The target a stock or FinePrint flight objective names: its body, situation and the
        /// altitude and speed band it accepts. An objective of any other type has none, and a
        /// band the objective switches off (a flight envelope with its limits unused) is absent
        /// rather than the unused field's zero.
        /// </summary>
        private static ObjectiveTarget ReadObjectiveTarget(ContractParameter parameter)
        {
            switch (parameter)
            {
                case Contracts.Parameters.ReachAltitudeEnvelope altitude:
                    return new ObjectiveTarget { MinAltitude = altitude.minAltitude, MaxAltitude = altitude.maxAltitude };
                case Contracts.Parameters.ReachSpeedEnvelope speed:
                    return new ObjectiveTarget { MinSpeed = speed.minSpeed, MaxSpeed = speed.maxSpeed };
                case Contracts.Parameters.ReachSituation situation:
                    return new ObjectiveTarget { Situation = situation.Situation.ToString() };
                case Contracts.Parameters.ReachDestination destination:
                    return new ObjectiveTarget { Body = destination.Destination?.bodyName };
                case Contracts.Parameters.ReachFlightEnvelope envelope:
                    return new ObjectiveTarget
                    {
                        Body = envelope.Destination?.bodyName,
                        Situation = envelope.Situation.ToString(),
                        MinAltitude = envelope.useAltLimits ? envelope.minAltitude : (double?)null,
                        MaxAltitude = envelope.useAltLimits ? envelope.maxAltitude : (double?)null,
                        MinSpeed = envelope.useSpdLimits ? envelope.minSpeed : (double?)null,
                        MaxSpeed = envelope.useSpdLimits ? envelope.maxSpeed : (double?)null,
                    };
                case Contracts.Parameters.EnterOrbit orbit:
                    return new ObjectiveTarget { Body = orbit.TargetBody?.bodyName };
                case Contracts.Parameters.EnterSOI sphere:
                    return new ObjectiveTarget { Body = sphere.TargetBody?.bodyName };
                case Contracts.Parameters.LandOnBody land:
                    return new ObjectiveTarget { Body = land.TargetBody?.bodyName };
                case Contracts.Parameters.PlantFlag flag:
                    return new ObjectiveTarget { Body = flag.TargetBody?.bodyName };
                case FinePrint.Contracts.Parameters.VesselDestinationParameter vessel:
                    return new ObjectiveTarget { Body = vessel.targetBody?.bodyName, Reach = vessel.targetType.ToString() };
                case FinePrint.Contracts.Parameters.KerbalDestinationParameter kerbal:
                    return new ObjectiveTarget { Body = kerbal.targetBody?.bodyName, Reach = kerbal.targetType.ToString() };
                default:
                    return default;
            }
        }

        /// <summary>
        /// A contract's prose is built by a virtual method that a contract-pack
        /// mod overrides, so one that throws must not take the whole career
        /// snapshot down with it. Empty text is absent: the game's own default
        /// for a contract with no notes.
        /// </summary>
        private static string? SafeText(Func<string?> read)
        {
            try
            {
                var text = read();
                return string.IsNullOrEmpty(text) ? null : text;
            }
            catch (Exception)
            {
                return null;
            }
        }

        private static Contracts.Parameters.ReachAltitudeEnvelope? FindAltitudeEnvelope(ContractParameter parameter)
        {
            if (parameter is Contracts.Parameters.ReachAltitudeEnvelope envelope)
            {
                return envelope;
            }

            for (var i = 0; i < parameter.ParameterCount; i++)
            {
                var child = parameter.GetParameter(i);
                var found = child == null ? null : FindAltitudeEnvelope(child);
                if (found != null)
                {
                    return found;
                }
            }

            return null;
        }

        /// <summary>
        /// Active strategies (rich id/cost/eligibility shape - see
        /// <see cref="BuildStrategyEntry"/>) from <c>StrategySystem.Instance.
        /// Strategies</c>, filtered to <c>IsActive</c> - the raw active
        /// list, unfiltered against any admin-level cap. Deliberate: this
        /// project's own "KSP strategy over-cap quirk" finding is that the
        /// stock UI silently lets a save carry more active strategies than
        /// the Administration building's level allows, and the raw active
        /// list is the only surface that reveals it - re-deriving/enforcing
        /// the cap here would hide exactly the thing worth capturing.
        /// <c>activeCount</c> is simply this list's length, for a cheap
        /// "how many" read without a consumer needing to count the list
        /// itself.
        ///
        /// <para>M3b career-detail capture-add: <c>all</c> is the full
        /// roster (active + inactive), same entry shape as <c>active</c> -
        /// the Strategies widget's "browse and activate" list needs every
        /// strategy the current save knows about, not just the ones
        /// already committed to.</para>
        /// </summary>
        private static Dictionary<string, object?>? BuildCareerStrategies()
        {
            var system = StrategySystem.Instance;
            if (system == null)
            {
                return null;
            }

            var active = new List<object?>();
            var all = new List<object?>();
            var strategies = system.Strategies;
            if (strategies != null)
            {
                foreach (var strategy in strategies)
                {
                    if (strategy == null)
                    {
                        continue;
                    }

                    var entry = BuildStrategyEntry(strategy, system);
                    all.Add(entry);
                    if (strategy.IsActive)
                    {
                        active.Add(entry);
                    }
                }
            }

            return new Dictionary<string, object?>
            {
                ["active"] = active,
                ["all"] = all,
                ["activeCount"] = active.Count,
                ["activationPatched"] = ActivationPatched(),
            };
        }

        /// <summary>
        /// <see cref="StockActivationPatch"/>'s reading as the wire carries it:
        /// null when it could not be read, never a guessed <c>false</c>.
        /// </summary>
        private static bool? ActivationPatched()
        {
            switch (StockActivationPatch.Read().State)
            {
                case HarmonyPatchProbe.PatchState.Patched:
                    return true;
                case HarmonyPatchProbe.PatchState.Unpatched:
                    return false;
                default:
                    return null;
            }
        }

        /// <summary>
        /// Per-strategy id/cost/eligibility, shared by <c>active</c> and
        /// <c>all</c> in <see cref="BuildCareerStrategies"/> - the Strategies
        /// widget's full parser shape (activate/deactivate need the stable
        /// id; the cost/eligibility fields drive the affordability and
        /// blocked-reason UI). Every field here is a plain public getter on
        /// <c>Strategy</c>/<c>StrategyConfig</c>, confirmed via decompile -
        /// no scene gating, no extra allocation beyond the one dictionary.
        /// <c>id</c> is <c>StrategyConfig.Name</c> (the strategy's internal
        /// cfg name, e.g. <c>"OutsourceRnDStrategy"</c> - stable across a
        /// save, unlike a list index). <c>CanBeActivated</c>/
        /// <c>CanBeDeactivated</c> are confirmed via decompile as pure
        /// eligibility checks (Administration cap, conflicting-strategy
        /// group tags, funds-on-hand) - no state mutation, safe to call on
        /// every strategy including already-active ones.
        /// </summary>
        private static Dictionary<string, object?> BuildStrategyEntry(
            Strategy strategy, StrategySystem system)
        {
            // KSP answers this for itself only while the Administration Building
            // is open: CanBeActivated's first arm reads the active-strategy count
            // and the concurrent cap straight off Administration.Instance, a UI
            // MonoBehaviour that exists only while the player has that screen up,
            // so with it shut the very first arm throws for EVERY strategy on
            // EVERY tick. That left a console career unable to learn whether a
            // single one of its strategies was eligible.
            //
            // So the screen is asked when it is there, and the arms are put one at
            // a time when it is not. The off-screen route reaches a yes only where nothing patches stock's activation: the cap
            // arm is then asked off the roster and the career's limit. On a patched
            // career (RP-1 rewrites the screen's counter) it publishes the game's own
            // reason for everything the career refuses, and an honest silence on the
            // rest. The entry says which route answered.
            //
            // canActivate stays ABSENT rather than false whenever an arm could not
            // be put. A false with "eligibility check failed" beside it is a
            // fabricated no: it reads as a strategy that was judged and refused,
            // it reads as intermittent, and neither is true.
            //
            // An active strategy is never put to the gate at all (see
            // StrategyEligibility.Judge).
            //
            // The try/catch stays. A throw from anywhere in the eligibility walk
            // must not propagate: BuildCareerStrategies would lose the ENTIRE
            // strategies channel for every tick one bad strategy is in the roster.
            var id = strategy.Config != null ? strategy.Config.Name : null;
            StrategyEligibility eligibility;
            try
            {
                eligibility = StrategyEligibility.Judge(
                    strategy.IsActive,
                    () =>
                    {
                        if (Administration.Instance != null)
                        {
                            var answer = strategy.CanBeActivated(out var reason);
                            return StrategyEligibility.Screened(answer, reason);
                        }
                        return LiveStrategyArms.Eligibility(strategy, system);
                    });
            }
            catch (Exception ex)
            {
                eligibility = StrategyEligibility.Threw(ex.GetType().Name);
            }

            bool canDeactivate = false;
            string? deactivateBlockedReason = null;
            try
            {
                canDeactivate = strategy.CanBeDeactivated(out deactivateBlockedReason);
            }
            catch (Exception ex)
            {
                deactivateBlockedReason = "eligibility check failed: " + ex.GetType().Name;
            }

            return new Dictionary<string, object?>
            {
                ["id"] = id,
                ["title"] = strategy.Title,
                ["description"] = strategy.Description,
                ["department"] = strategy.DepartmentName,
                ["isActive"] = strategy.IsActive,
                ["factor"] = (double)strategy.Factor,
                ["dateActivated"] = strategy.DateActivated,
                ["requiredReputation"] = (double)strategy.RequiredReputation,
                ["initialCostFunds"] = (double)strategy.InitialCostFunds,
                ["initialCostScience"] = (double)strategy.InitialCostScience,
                ["initialCostReputation"] = (double)strategy.InitialCostReputation,
                ["requiredReputationMin"] = (double)strategy.RequiredReputationMin,
                ["requiredReputationMax"] = (double)strategy.RequiredReputationMax,
                ["initialCostFundsMin"] = (double)strategy.InitialCostFundsMin,
                ["initialCostFundsMax"] = (double)strategy.InitialCostFundsMax,
                ["initialCostScienceMin"] = (double)strategy.InitialCostScienceMin,
                ["initialCostScienceMax"] = (double)strategy.InitialCostScienceMax,
                ["initialCostReputationMin"] = (double)strategy.InitialCostReputationMin,
                ["initialCostReputationMax"] = (double)strategy.InitialCostReputationMax,
                ["hasFactorSlider"] = strategy.HasFactorSlider,
                ["factorSliderDefault"] = (double)strategy.FactorSliderDefault,
                ["factorSliderSteps"] = strategy.FactorSliderSteps,
                ["canActivate"] = eligibility.CanActivate,
                ["activateBlockedReason"] = eligibility.BlockedReason,
                ["activateVerdictSource"] = eligibility.VerdictSource,
                ["canDeactivate"] = canDeactivate,
                ["deactivateBlockedReason"] = deactivateBlockedReason,
                ["effect"] = strategy.Effect,
            };
        }

        /// <summary>
        /// Unlocked-tech count and ids, read from the same node walk as the
        /// per-node <c>unlocked</c> flag so the three can never disagree. When
        /// the static tree is not resolvable yet the ids fall back to the
        /// distinct <c>TechRequired</c> of every available part in
        /// <c>PartLoader.LoadedPartsList</c>, and <c>nodes</c> is
        /// <c>null</c>.
        /// </summary>
        private static Dictionary<string, object?>? BuildCareerTech()
        {
            var rnd = ResearchAndDevelopment.Instance;
            var loaded = PartLoader.Instance != null ? PartLoader.LoadedPartsList : null;
            if (rnd == null || loaded == null)
            {
                return null;
            }

            var nodes = BuildCareerTechNodes(loaded);
            var unlockedTechIds = new List<object?>();
            if (nodes != null)
            {
                foreach (var node in nodes)
                {
                    var entry = (Dictionary<string, object?>)node!;
                    if (entry["unlocked"] is true)
                    {
                        unlockedTechIds.Add(entry["id"]);
                    }
                }
            }
            else
            {
                var seen = new HashSet<string>();
                foreach (var part in loaded)
                {
                    if (part == null || string.IsNullOrEmpty(part.TechRequired))
                    {
                        continue;
                    }

                    if (ResearchAndDevelopment.PartTechAvailable(part) && seen.Add(part.TechRequired))
                    {
                        unlockedTechIds.Add(part.TechRequired);
                    }
                }
            }

            return new Dictionary<string, object?>
            {
                ["unlockedCount"] = unlockedTechIds.Count,
                ["unlockedIds"] = unlockedTechIds,
                ["nodes"] = nodes,
            };
        }

        /// <summary>
        /// Full tech-node structure (id/title/description/scienceCost/unlocked/
        /// prerequisite edges) for the TechTree widget. Sourced from
        /// <c>AssetBase.RnDTechTree.GetTreeNodes()</c> - confirmed via
        /// decompile to return the static, scene-independent
        /// <c>ProtoRDNode[]</c> graph (each node carries <c>parents</c>/
        /// <c>children</c>/<c>tech</c>), unlike the live <c>RDTech</c>
        /// <c>MonoBehaviour</c>s that only exist while the R&amp;D Building
        /// scene is open - so this, like <c>unlockedCount</c>/
        /// <c>unlockedIds</c> above, is available in career mode generally,
        /// not scene-gated.
        ///
        /// <para>Per-node <c>title</c> comes from <c>ResearchAndDevelopment.
        /// GetTechnologyTitle</c> and <c>unlocked</c> from
        /// <c>ResearchAndDevelopment.GetTechnologyState</c> - both static
        /// methods confirmed via decompile to read the current save's live
        /// state (not the tree's own baked default), and both confirmed to
        /// null/no-op-guard their own <c>Instance</c>/
        /// <c>HighLogic.CurrentGame</c> internally, so no extra guard is
        /// needed here beyond this method's own <c>ResearchAndDevelopment.
        /// Instance</c>/tree-null checks. <c>scienceCost</c> comes from
        /// <c>ProtoTechNode.scienceCost</c> - the tree's own baked config
        /// value, not save-scoped (a tech's cost doesn't change once
        /// defined). <c>description</c> comes off the tree's own
        /// <c>ConfigNode</c>, see <see cref="BuildCareerTechDescriptions"/> for
        /// why it cannot come from the node objects here.</para>
        ///
        /// <para><c>parts</c> lists the loaded parts whose <c>TechRequired</c>
        /// is the node's id, leaving out hidden parts and parts in
        /// <c>PartCategories.none</c> (the editor never offers those; stock keeps
        /// the pre-1.0 Reliant there beside its replacement), each with its
        /// <c>entryCost</c> and whether the save has purchased it.</para>
        ///
        /// <para><c>parents</c> (prerequisite edges) is included rather
        /// than deferred: <c>ProtoRDNode.parents</c> is already an in-memory
        /// object graph the walk below needs anyway for <c>tech.techID</c>
        /// resolution on the node itself, so collecting each parent's
        /// <c>techID</c> alongside is free - no extra ConfigNode parsing.
        /// A "Researchable" (prereqs-met-but-not-yet-unlocked) UI state is
        /// not computed here - the raw <c>unlocked</c> bool + <c>parents</c>
        /// edges are enough for a consumer to derive that client-side (the
        /// TechTree widget already walks <c>parents</c> for its own graph
        /// layout), matching this capture's usual "primitives, not derived
        /// UI state" discipline.</para>
        ///
        /// <para>Returns <c>null</c> - the whole <c>nodes</c> list, never a
        /// partial one - whenever the static tree itself isn't resolvable
        /// (e.g. <c>AssetBase.RnDTechTree</c>'s backing <c>fetch</c> hasn't
        /// spawned yet), which <see cref="BuildCareerTech"/>'s caller
        /// (<c>TryBuildGroup</c>, one level up in <c>BuildCareer</c>) maps
        /// to omitting the whole <c>tech</c> group on any exception - this
        /// method itself only returns <c>null</c> for the "tree not ready"
        /// case, it never throws deliberately.</para>
        /// </summary>
        private static List<object?>? BuildCareerTechNodes(List<AvailablePart> loadedParts)
        {
            var tree = AssetBase.RnDTechTree;
            var rdNodes = tree != null ? tree.GetTreeNodes() : null;
            if (rdNodes == null)
            {
                return null;
            }

            var descriptions = BuildCareerTechDescriptions(tree!);
            var partsByTech = new Dictionary<string, List<object?>>();
            foreach (var part in loadedParts)
            {
                if (part == null || part.TechHidden || part.category == PartCategories.none || string.IsNullOrEmpty(part.TechRequired))
                {
                    continue;
                }

                if (!partsByTech.TryGetValue(part.TechRequired, out var techParts))
                {
                    techParts = new List<object?>();
                    partsByTech[part.TechRequired] = techParts;
                }

                techParts.Add(new Dictionary<string, object?>
                {
                    ["name"] = part.name,
                    ["title"] = GameWords.PartTitle(part),
                    ["manufacturer"] = part.manufacturer,
                    ["category"] = part.category.ToString(),
                    ["entryCost"] = (double)part.entryCost,
                    ["purchased"] = ResearchAndDevelopment.PartModelPurchased(part),
                });
            }

            var nodes = new List<object?>();
            foreach (var rdNode in TechTreeWalk.DistinctByTechId(rdNodes, n => n != null && n.tech != null ? n.tech.techID : null))
            {
                var tech = rdNode!.tech;

                var parentIds = new List<object?>();
                if (rdNode!.parents != null)
                {
                    foreach (var parent in rdNode.parents)
                    {
                        var parentTechId = parent != null && parent.tech != null ? parent.tech.techID : null;
                        if (!string.IsNullOrEmpty(parentTechId))
                        {
                            parentIds.Add(parentTechId);
                        }
                    }
                }

                nodes.Add(new Dictionary<string, object?>
                {
                    ["id"] = tech.techID,
                    ["title"] = ResearchAndDevelopment.GetTechnologyTitle(tech.techID),
                    ["description"] = descriptions.TryGetValue(tech.techID, out var description) ? description : null,
                    ["scienceCost"] = (double)tech.scienceCost,
                    ["unlocked"] = ResearchAndDevelopment.GetTechnologyState(tech.techID) == RDTech.State.Available,
                    ["parents"] = parentIds,
                    ["parts"] = partsByTech.TryGetValue(tech.techID, out var nodeParts) ? nodeParts : new List<object?>(),
                });
            }

            return nodes;
        }

        /// <summary>
        /// Each tech node's flavour line, keyed by tech id, read off the tree's
        /// own <c>ConfigNode</c>.
        ///
        /// <para>The config is the only place a description survives outside the
        /// R&amp;D Building. <c>ProtoTechNode</c>, which the walk above holds,
        /// carries id/state/cost and nothing else; the <c>description</c> field
        /// lives on <c>RDTech</c>, a <c>MonoBehaviour</c> spawned only while
        /// that scene is open. <c>GetTreeConfigNode</c> hands back the same
        /// <c>TechTree</c> node <c>GetTreeNodes</c> was built from, loaded from
        /// the GameDatabase, so a tree a mod has replaced (RP-1) reads
        /// identically and a node's description is the one the save is actually
        /// playing.</para>
        ///
        /// <para>Values arrive from the database already localised. The
        /// <c>#autoLOC_</c> guard covers the file-loaded path KSP falls back to,
        /// and drops the value rather than showing an operator a key that did
        /// not resolve.</para>
        /// </summary>
        private static Dictionary<string, string> BuildCareerTechDescriptions(RDTechTree tree)
        {
            var byId = new Dictionary<string, string>();
            var treeNode = tree.GetTreeConfigNode();
            if (treeNode == null)
            {
                return byId;
            }

            foreach (var configNode in treeNode.GetNodes("RDNode"))
            {
                var id = configNode.GetValue("id");
                var description = configNode.GetValue("description");
                if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(description))
                {
                    continue;
                }

                if (description!.IndexOf("#autoLOC", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    description = GameWords.Sentence(description, string.Empty);
                    if (string.IsNullOrEmpty(description))
                    {
                        continue;
                    }
                }

                byId[id!] = description!;
            }

            return byId;
        }

        /// <summary>
        /// The tidal lock flag on the body in the solar system the game spawned its bodies
        /// from, or null when that system does not hold the body or cannot be read. The
        /// spawned bodies are copies, so nothing that changes a live body reaches it.
        /// </summary>
        private static bool? DefinedTidalLock(CelestialBody body)
        {
            try
            {
                var root = PSystemManager.Instance?.systemPrefab?.rootBody;
                if (root == null)
                {
                    return null;
                }

                var pending = new Stack<PSystemBody>();
                pending.Push(root);
                while (pending.Count > 0)
                {
                    var defined = pending.Pop();
                    if (defined == null)
                    {
                        continue;
                    }
                    if (defined.flightGlobalsIndex == body.flightGlobalsIndex && defined.celestialBody != null)
                    {
                        return defined.celestialBody.tidallyLocked;
                    }
                    if (defined.children != null)
                    {
                        foreach (var child in defined.children)
                        {
                            pending.Push(child);
                        }
                    }
                }

                return null;
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>
        /// Whether the save's progress record has the body's sphere of influence reached, or null
        /// where there is no progress record (sandbox) or it cannot be read.
        /// </summary>
        private static bool? BodyVisited(CelestialBody body)
        {
            try
            {
                var nodes = ProgressTracking.Instance?.celestialBodyNodes;
                if (nodes == null)
                {
                    return null;
                }

                foreach (var tree in nodes)
                {
                    if (tree != null && ReferenceEquals(tree.Body, body))
                    {
                        return tree.flyBy != null && tree.flyBy.IsReached;
                    }
                }

                return null;
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>
        /// Raw per-body dictionary in the exact shape
        /// <c>Sitrep.Host.SystemViewProvider.BuildSystemBodies</c> expects
        /// (see that class's doc comment) - primitives only, keyed exactly:
        /// name/index/parentIndex/radius/sma/ecc/inc/lan/argPe/
        /// meanAnomalyAtEpoch/epoch/mu - plus the physical parameters added
        /// for G-2 (gravParameter/mass/sphereOfInfluence/geeASL/
        /// rotationPeriod/initialRotation/rotationAngle), which
        /// <c>BuildSystemBodies</c> simply ignores (additive-only mapping -
        /// see its doc comment). <c>mu</c> is the parent body's
        /// <c>gravParameter</c> (needed to propagate this body's own orbit),
        /// not this body's own <c>gravParameter</c> (that's the separate
        /// <c>gravParameter</c> key, this body's own µ for satellites
        /// orbiting it).
        /// </summary>
        /// <summary>
        /// The figures CelestialBody.GetAtmoThermalStats heats a craft with, as flat
        /// keys (a nested dict would need special handling across the
        /// RecordedSessionCodec round trip). Each curve is its keys flattened to
        /// time, value, in tangent, out tangent. A body with air needs all five
        /// curves; one that cannot be read, or that holds a weighted key the
        /// client could not evaluate the same way, leaves out every thermal key.
        /// </summary>
        private static void AddThermal(Dictionary<string, object?> entry, CelestialBody body)
        {
            try
            {
                double[]? latBias = null, latSunMult = null, axialSunBias = null, axialSunMult = null, eccBias = null;
                double? seaLevel = null;
                if (body.atmosphere)
                {
                    latBias = CurveKeys(body.latitudeTemperatureBiasCurve);
                    latSunMult = CurveKeys(body.latitudeTemperatureSunMultCurve);
                    axialSunBias = CurveKeys(body.axialTemperatureSunBiasCurve);
                    axialSunMult = CurveKeys(body.axialTemperatureSunMultCurve);
                    eccBias = CurveKeys(body.eccentricityTemperatureBiasCurve);
                    if (latBias == null || latSunMult == null || axialSunBias == null || axialSunMult == null || eccBias == null)
                    {
                        return;
                    }
                    seaLevel = body.GetTemperature(0.0);
                }

                entry["thermalEmissivity"] = body.emissivity;
                entry["thermalAlbedo"] = body.albedo;
                entry["thermalSolarDayLength"] = body.solarDayLength;
                entry["thermalCoreTemperatureOffset"] = body.coreTemperatureOffset;
                entry["thermalSeaLevelTemperature"] = seaLevel;
                entry["thermalLatitudeBias"] = latBias;
                entry["thermalLatitudeSunMult"] = latSunMult;
                entry["thermalAxialSunBias"] = axialSunBias;
                entry["thermalAxialSunMult"] = axialSunMult;
                entry["thermalEccentricityBias"] = eccBias;
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("a body's thermal figures unreadable, omitting them", ex);
            }
        }

        /// <summary>A FloatCurve's keys as time, value, in tangent, out tangent in turn, or null when it has a weighted key or none at all.</summary>
        private static double[]? CurveKeys(FloatCurve? curve)
        {
            var keys = curve?.Curve?.keys;
            if (keys == null || keys.Length == 0)
            {
                return null;
            }

            var flat = new double[keys.Length * 4];
            for (var i = 0; i < keys.Length; i++)
            {
                var k = keys[i];
                if (k.weightedMode != WeightedMode.None)
                {
                    return null;
                }
                flat[i * 4] = k.time;
                flat[i * 4 + 1] = k.value;
                flat[i * 4 + 2] = k.inTangent;
                flat[i * 4 + 3] = k.outTangent;
            }
            return flat;
        }

        private static Dictionary<string, object?> BuildBodyEntry(CelestialBody body)
        {
            var refBody = body.referenceBody;
            // See the class doc comment: referenceBody returns the body
            // ITSELF (never null) when there's no orbitDriver - the sun.
            var isRoot = refBody == null || ReferenceEquals(refBody, body);
            int? parentIndex = isRoot ? (int?)null : refBody!.flightGlobalsIndex;

            var entry = new Dictionary<string, object?>
            {
                ["name"] = body.bodyName,
                ["index"] = body.flightGlobalsIndex,
                ["parentIndex"] = parentIndex,
                ["radius"] = body.Radius,
                ["gravParameter"] = body.gravParameter,
                ["mass"] = body.Mass,
                ["sphereOfInfluence"] = body.sphereOfInfluence,
                ["geeASL"] = body.GeeASL,
                // PositiveInfinity for the root star, which the provider's
                // non-finite-is-absent rule turns into a null rather than a
                // token: nothing bounds the star.
                ["hillSphere"] = body.hillSphere,
                ["rotationPeriod"] = body.rotationPeriod,
                ["initialRotation"] = body.initialRotation,
                ["rotationAngle"] = body.rotationAngle,
                // Almanac enrichment consumed by SystemViewProvider.BuildBody.
                ["tidallyLocked"] = TidalLock.Of(DefinedTidalLock(body), body.tidallyLocked),
                ["hasOcean"] = body.ocean,
                // The highest the body's terrain can reach above its datum, as the sum of what each of its terrain modifiers can add; null where the game has not set it up.
                ["highestTerrain"] = HighestTerrain(body),
                ["description"] = body.bodyDescription,
                ["isHome"] = body.isHomeWorld,
                ["visited"] = body.isHomeWorld ? true : BodyVisited(body),
                /* Atmosphere as FLAT keys (a nested dict here would need special
                   handling across the RecordedSessionCodec JSON round-trip); the
                   provider reassembles them into the nested wire object. The two
                   pressure-profile arrays below are added conditionally rather
                   than as nulls, so an airless body carries no trace of a
                   profile at all. */
                ["hasAtmosphere"] = body.atmosphere,
                ["atmosphereDepth"] = body.atmosphere ? (double?)body.atmosphereDepth : null,
                ["atmosphereHasOxygen"] = body.atmosphere ? (bool?)body.atmosphereContainsOxygen : null,
                ["atmosphereSeaLevelPressure"] = body.atmosphere ? (double?)body.atmospherePressureSeaLevel : null,
            };

            if (body.atmosphere)
            {
                var profile = PressureProfileFor(body);
                entry["atmospherePressureAltitudes"] = profile?.Altitudes;
                entry["atmospherePressureSamples"] = profile?.Pressures;
            }

            if (!isRoot)
            {
                AddThermal(entry, body);
            }

            var orbit = body.orbit;
            if (!isRoot && orbit != null)
            {
                entry["sma"] = orbit.semiMajorAxis;
                entry["ecc"] = orbit.eccentricity;
                entry["inc"] = orbit.inclination;
                entry["lan"] = orbit.LAN;
                entry["argPe"] = orbit.argumentOfPeriapsis;
                entry["meanAnomalyAtEpoch"] = orbit.meanAnomalyAtEpoch;
                entry["epoch"] = orbit.epoch;
                entry["mu"] = refBody != null ? (double?)refBody.gravParameter : null;
            }

            return entry;
        }

        private sealed class PressureProfile
        {
            public double Depth;
            public double SeaLevel;
            public double[]? Altitudes;
            public double[]? Pressures;
        }

        /// <summary>
        /// Cached per-body pressure profile, keyed by the body's stable index.
        ///
        /// <para>The profile is a property of the atmosphere and nothing moves
        /// it, but this method is on the once-per-second body-roster path and
        /// the sampler costs a few hundred <c>GetPressure</c> calls, so
        /// resampling every body every tick would spend that on the game's own
        /// thread for a table that never changes. The cached depth and
        /// sea-level pressure are re-checked rather than assumed, so a
        /// Kopernicus reload that genuinely reshapes an atmosphere is picked
        /// up.</para>
        /// </summary>
        private static readonly Dictionary<int, PressureProfile> PressureProfiles =
            new Dictionary<int, PressureProfile>();

        private static PressureProfile? PressureProfileFor(CelestialBody body)
        {
            var depth = body.atmosphereDepth;
            var seaLevel = body.atmospherePressureSeaLevel;
            if (PressureProfiles.TryGetValue(body.flightGlobalsIndex, out var cached)
                && cached.Depth == depth
                && cached.SeaLevel == seaLevel)
            {
                return cached;
            }

            var profile = new PressureProfile { Depth = depth, SeaLevel = seaLevel };
            if (AtmospherePressureProfile.TryBuild(body.GetPressure, depth, out var altitudes, out var pressures))
            {
                profile.Altitudes = altitudes;
                profile.Pressures = pressures;
            }
            PressureProfiles[body.flightGlobalsIndex] = profile;
            return profile;
        }


        /// <summary>
        /// Primitives-only snapshot of the active vessel's science state -
        /// mirrors <see cref="BuildCareer"/>'s "own try per sub-group"
        /// discipline via <see cref="TryBuildGroup"/> so a failure reading
        /// e.g. a Breaking Ground module can't blank the onboard-experiment
        /// list. Speed-prioritized for this session: every field is a raw
        /// primitive pass-through of what KSP already tracks - no derived
        /// "true" science value is computed here (that's
        /// <c>ResearchAndDevelopment.Instance.ScienceValue</c>'s job, a
        /// follow-up if a consumer needs it).
        /// </summary>
        private static Dictionary<string, object?> BuildScience(Vessel vessel)
        {
            var entry = new Dictionary<string, object?>();
            TryBuildGroup(entry, "experiments", () => BuildScienceExperiments(vessel));
            TryBuildGroup(entry, "instruments", () => BuildScienceInstruments(vessel));
            TryBuildGroup(entry, "sensors", () => BuildScienceSensors(vessel));
            TryBuildGroup(entry, "lab", () => BuildScienceLab(vessel));
            TryBuildGroup(entry, "experimentBreakdown", () => BuildScienceExperimentBreakdown(vessel));
            return entry;
        }

        /// <summary>
        /// Per-subject rollup of the same stored <see cref="ScienceData"/>
        /// <see cref="BuildScienceExperiments"/> lists one-row-per-blob. This is
        /// the home of the <c>sci.experimentBreakdown</c> enrichment, which the
        /// base wire carries no equivalent of.
        /// Re-walks the vessel's experiment/container modules
        /// independently rather than reusing <see cref="BuildScienceExperiments"/>'s
        /// output, mirroring this group's existing "one independent walk per
        /// sub-group" convention (<see cref="BuildScienceLab"/>/
        /// <see cref="BuildScienceSensors"/>/<see cref="BuildScienceInstruments"/>
        /// are likewise separate walks, not derived from each other).
        /// <c>biome</c>/<c>situation</c> come from
        /// <c>ScienceUtil.GetExperimentFieldsFromScienceID</c> (confirmed via
        /// decompile: public static, splits the subject id apart rather than
        /// re-deriving from the vessel's current position, so a subject
        /// collected earlier in the flight keeps its own original biome/
        /// situation). <c>remainingPotential</c> is the absolute science left
        /// in the subject (<c>ScienceSubject.scienceCap - science</c>, via
        /// <c>ResearchAndDevelopment.GetSubjectByID</c>): <c>0</c> outside
        /// Career/Science mode, where <c>ResearchAndDevelopment.Instance</c> is
        /// null. One entry per distinct subject id; multiple stored blobs for
        /// the same subject collapse into one entry with <c>dataMits</c>
        /// summed. Null when the vessel carries no stored science data at all,
        /// never an empty list (same convention <see cref="BuildScienceExperiments"/>
        /// uses).
        /// </summary>
        private static List<object?>? BuildScienceExperimentBreakdown(Vessel vessel)
        {
            var parts = vessel.parts;
            if (parts == null || parts.Count == 0)
            {
                return null;
            }

            var stored = new List<ScienceData>();

            foreach (var part in parts)
            {
                if (part == null || part.Modules == null)
                {
                    continue;
                }

                var experiments = part.Modules.GetModules<ModuleScienceExperiment>();
                if (experiments != null)
                {
                    foreach (var exp in experiments)
                    {
                        if (exp == null)
                        {
                            continue;
                        }

                        ScienceData[]? data;
                        try { data = exp.GetData(); } catch { data = null; }
                        if (data == null)
                        {
                            continue;
                        }

                        foreach (var d in data)
                        {
                            if (d != null)
                            {
                                stored.Add(d);
                            }
                        }
                    }
                }

                var containers = part.Modules.GetModules<ModuleScienceContainer>();
                if (containers != null)
                {
                    foreach (var container in containers)
                    {
                        if (container == null)
                        {
                            continue;
                        }

                        ScienceData[]? data;
                        try { data = container.GetData(); } catch { data = null; }
                        if (data == null)
                        {
                            continue;
                        }

                        foreach (var d in data)
                        {
                            if (d != null)
                            {
                                stored.Add(d);
                            }
                        }
                    }
                }
            }

            return BreakdownOf(stored);
        }

        /// <summary>One row for each subject among the results in <paramref name="stored"/>, their data added up. Null when there are none.</summary>
        private static List<object?>? BreakdownOf(IEnumerable<ScienceData> stored)
        {
            var bySubject = new Dictionary<string, (string title, double dataMits)>();
            var order = new List<string>();
            foreach (var data in stored)
            {
                var subjectId = data.subjectID;
                if (string.IsNullOrEmpty(subjectId))
                {
                    continue;
                }

                if (bySubject.TryGetValue(subjectId, out var running))
                {
                    bySubject[subjectId] = (running.title, running.dataMits + data.dataAmount);
                }
                else
                {
                    bySubject[subjectId] = (data.title, data.dataAmount);
                    order.Add(subjectId);
                }
            }

            if (order.Count == 0)
            {
                return null;
            }

            var list = new List<object?>();
            foreach (var subjectId in order)
            {
                var (title, dataMits) = bySubject[subjectId];
                ScienceUtil.GetExperimentFieldsFromScienceID(subjectId, out _, out string situation, out string biome);

                var remainingPotential = 0.0;
                if (ResearchAndDevelopment.Instance != null)
                {
                    var subject = ResearchAndDevelopment.GetSubjectByID(subjectId);
                    if (subject != null)
                    {
                        remainingPotential = (double)(subject.scienceCap - subject.science);
                    }
                }

                list.Add(new Dictionary<string, object?>
                {
                    ["subjectId"] = subjectId,
                    ["biome"] = biome,
                    ["situation"] = situation,
                    ["expTitle"] = title,
                    ["dataMits"] = dataMits,
                    ["remainingPotential"] = remainingPotential,
                });
            }

            return list;
        }

        /// <summary>
        /// One entry per <see cref="ScienceData"/> currently held by any
        /// <see cref="ModuleScienceExperiment"/> (data collected in the
        /// experiment itself, not yet transferred - <c>location:
        /// "experiment"</c>) or <see cref="ModuleScienceContainer"/> (data
        /// already collected into an onboard container - <c>location:
        /// "container"</c>) on the vessel. Both classes expose a public
        /// <c>GetData()</c> directly (confirmed via decompile) - called on
        /// the concrete type rather than through <c>IScienceDataContainer</c>
        /// (that interface decompiled with no visible members, so nothing is
        /// assumed about it). Null when the vessel carries no science data
        /// at all, never an empty list (same "omit entirely" convention
        /// <see cref="BuildManeuverNodes"/> uses).
        /// </summary>
        private static List<object?>? BuildScienceExperiments(Vessel vessel)
        {
            var parts = vessel.parts;
            if (parts == null || parts.Count == 0)
            {
                return null;
            }

            List<object?>? list = null;
            var situation = vessel.situation.ToString();

            foreach (var part in parts)
            {
                if (part == null || part.Modules == null)
                {
                    continue;
                }

                var partName = GameWords.PartTitle(part.partInfo) ?? part.name;
                var partId = part.flightID != 0 ? part.flightID.ToString() : null;

                var experiments = part.Modules.GetModules<ModuleScienceExperiment>();
                if (experiments != null)
                {
                    foreach (var exp in experiments)
                    {
                        if (exp == null)
                        {
                            continue;
                        }

                        ScienceData[]? data;
                        try { data = exp.GetData(); } catch { data = null; }
                        if (data == null)
                        {
                            continue;
                        }

                        foreach (var d in data)
                        {
                            if (d == null)
                            {
                                continue;
                            }
                            list ??= new List<object?>();
                            list.Add(BuildScienceDataEntry(d, partId, partName, situation, "experiment", exp.experimentID, exp.Deployed, exp.Inoperable));
                        }
                    }
                }

                var containers = part.Modules.GetModules<ModuleScienceContainer>();
                if (containers != null)
                {
                    foreach (var container in containers)
                    {
                        if (container == null)
                        {
                            continue;
                        }

                        ScienceData[]? data;
                        try { data = container.GetData(); } catch { data = null; }
                        if (data == null)
                        {
                            continue;
                        }

                        foreach (var d in data)
                        {
                            if (d == null)
                            {
                                continue;
                            }
                            list ??= new List<object?>();
                            list.Add(BuildScienceDataEntry(d, partId, partName, situation, "container", null, null, null));
                        }
                    }
                }
            }

            return list;
        }

        private static Dictionary<string, object?> BuildScienceDataEntry(ScienceData data, string? partId, string partName, string situation, string location, string? experimentId, bool? deployed, bool? inoperable)
        {
            return new Dictionary<string, object?>
            {
                /* Not sent: it tells this result from another part's when the craft goes on rails. */
                ["partId"] = partId,
                ["partName"] = partName,
                // "experiment" = still sitting in the experiment module,
                // uncollected; "container" = already collected into an
                // onboard ModuleScienceContainer. KSP doesn't track a
                // separate "already transmitted" flag on ScienceData itself
                // (transmission is a fire-and-forget action, not persisted
                // state) - the consumer reads location as the closest
                // available "stored vs not yet collected" signal.
                ["location"] = location,
                ["experimentId"] = experimentId,
                ["subjectId"] = data.subjectID,
                ["title"] = data.title,
                ["dataAmount"] = (double)data.dataAmount,
                ["scienceValueRatio"] = (double)data.scienceValueRatio,
                ["baseTransmitValue"] = (double)data.baseTransmitValue,
                ["transmitBonus"] = (double)data.transmitBonus,
                ["labValue"] = (double)data.labValue,
                ["deployed"] = deployed,
                ["inoperable"] = inoperable,
                ["situation"] = situation,
            };
        }

        /// <summary>
        /// One entry per <see cref="ModuleScienceExperiment"/> on the active
        /// vessel, captured as an inventory / operability list keyed by the
        /// part's <c>flightID</c> - distinct from
        /// <see cref="BuildScienceExperiments"/>, which walks the same modules
        /// but emits one row per stored <see cref="ScienceData"/> result (a
        /// module holding no data produces no row there). This list emits a row
        /// for every experiment module regardless of whether it currently holds
        /// data, so the operator can see what instruments are aboard and their
        /// deploy/inoperable/rerunnable/resettable/collectable state. All five
        /// booleans and <c>experimentID</c> are public fields on
        /// <see cref="ModuleScienceExperiment"/> (confirmed via decompile);
        /// <c>title</c> is the linked <c>ScienceExperiment.experimentTitle</c>,
        /// read defensively since the definition can be lazily unresolved.
        /// Null when the vessel carries no experiment modules at all, never an
        /// empty list (same "omit entirely" convention the sibling builders
        /// use).
        /// </summary>
        private static List<object?>? BuildScienceInstruments(Vessel vessel)
        {
            var parts = vessel.parts;
            if (parts == null || parts.Count == 0)
            {
                return null;
            }

            List<object?>? list = null;

            foreach (var part in parts)
            {
                if (part == null || part.Modules == null)
                {
                    continue;
                }

                var partName = GameWords.PartTitle(part.partInfo) ?? part.name;
                var partId = part.flightID != 0 ? part.flightID.ToString() : null;

                var experiments = part.Modules.GetModules<ModuleScienceExperiment>();
                if (experiments == null)
                {
                    continue;
                }

                foreach (var exp in experiments)
                {
                    if (exp == null)
                    {
                        continue;
                    }

                    bool? holdsData;
                    try
                    {
                        var stored = exp.GetData();
                        holdsData = stored != null && stored.Length > 0;
                    }
                    catch { holdsData = null; }

                    list ??= new List<object?>();
                    list.Add(BuildInstrumentRow(vessel, exp, partId, partName, exp.Deployed, exp.Inoperable, holdsData));
                }
            }

            return list;
        }

        /// <summary>One experiment module's row, with the settings its part was built with and the subject it would record now.</summary>
        private static Dictionary<string, object?> BuildInstrumentRow(
            Vessel vessel, ModuleScienceExperiment module, string? partId, string partName, bool deployed, bool inoperable, bool? holdsData)
        {
            string? title = null;
            try
            {
                var definition = module.experiment ?? ResearchAndDevelopment.GetExperiment(module.experimentID);
                title = definition != null && !string.IsNullOrEmpty(definition.experimentTitle)
                    ? definition.experimentTitle
                    : null;
            }
            catch { title = null; }

            var (subjectId, banked, cap) = CurrentExperimentSubject(vessel, module);
            return new Dictionary<string, object?>
            {
                ["partId"] = partId,
                ["partName"] = partName,
                ["experimentId"] = module.experimentID,
                ["title"] = title,
                ["subjectId"] = subjectId,
                ["science"] = banked,
                ["scienceCap"] = cap,
                ["deployed"] = deployed,
                ["inoperable"] = inoperable,
                ["rerunnable"] = module.rerunnable,
                ["resettable"] = module.resettable,
                ["dataIsCollectable"] = module.dataIsCollectable,
                ["holdsData"] = holdsData,
                // Every stock experiment is deployed once; none runs over time.
                ["continuous"] = false,
            };
        }

        /// <summary>
        /// The subject an experiment module would record against if run now,
        /// with the science banked for it and its cap. Mirrors how
        /// <see cref="ModuleScienceExperiment"/> picks its subject (situation
        /// from <c>ScienceUtil.GetExperimentSituation</c>; a biome only where
        /// <c>BiomeIsRelevantWhile</c>, landed-at name first, else the biome
        /// map). It builds a throwaway <see cref="ScienceSubject"/> instead of
        /// calling <c>ResearchAndDevelopment.GetExperimentSubject</c>, which
        /// registers any subject it has not seen in the career's archive.
        /// All null in Sandbox (no R&amp;D) and where the experiment cannot run
        /// in the current situation; banked is 0 for a subject not yet in the
        /// archive.
        /// </summary>
        private static (string? subjectId, double? science, double? scienceCap) CurrentExperimentSubject(
            Vessel vessel, ModuleScienceExperiment module)
        {
            try
            {
                if (ResearchAndDevelopment.Instance == null || vessel.mainBody == null)
                {
                    return (null, null, null);
                }

                var definition = module.experiment ?? ResearchAndDevelopment.GetExperiment(module.experimentID);
                if (definition == null)
                {
                    return (null, null, null);
                }

                var situation = ScienceUtil.GetExperimentSituation(vessel);
                if (!definition.IsAvailableWhile(situation, vessel.mainBody))
                {
                    return (null, null, null);
                }

                var biome = "";
                var displayBiome = "";
                if (definition.BiomeIsRelevantWhile(situation))
                {
                    if (!string.IsNullOrEmpty(vessel.landedAt))
                    {
                        biome = Vessel.GetLandedAtString(vessel.landedAt);
                        displayBiome = global::KSP.Localization.Localizer.Format(vessel.displaylandedAt);
                    }
                    else
                    {
                        biome = ScienceUtil.GetExperimentBiome(vessel.mainBody, vessel.latitude, vessel.longitude);
                        displayBiome = ScienceUtil.GetBiomedisplayName(vessel.mainBody, biome);
                    }

                    if (string.IsNullOrEmpty(displayBiome))
                    {
                        displayBiome = biome;
                    }
                }

                var candidate = new ScienceSubject(definition, situation, vessel.mainBody, biome, displayBiome);
                var archived = ResearchAndDevelopment.GetSubjectByID(candidate.id);
                var cap = archived != null ? archived.scienceCap : candidate.scienceCap;
                var banked = archived != null ? archived.science : 0f;
                return (candidate.id, (double)banked, (double)cap);
            }
            catch
            {
                return (null, null, null);
            }
        }

        /// <summary>
        /// One entry per <see cref="ModuleEnviroSensor"/> (thermometer,
        /// barometer, gravioli detector, accelerometer, and any modded sensor
        /// sharing the module) on the active vessel. A general sensor group -
        /// one entry per module, <c>type</c> carrying the raw
        /// <see cref="SensorType"/> enum name as a string - Not four fixed
        /// temp/pres/grav/acc keys, so modded sensor types and multiple
        /// instances of the same type both fall out naturally. Verified public
        /// members (via decompile): <c>sensorType</c> (SensorType enum),
        /// <c>readoutInfo</c> (string, the live readout, "Off" when inactive),
        /// <c>sensorActive</c> (bool). Null when the vessel carries no sensor
        /// module at all, never an empty list (same "omit entirely" convention
        /// <see cref="BuildScienceExperiments"/> uses).
        /// </summary>
        private static List<object?>? BuildScienceSensors(Vessel vessel)
        {
            var parts = vessel.parts;
            if (parts == null || parts.Count == 0)
            {
                return null;
            }

            List<object?>? list = null;

            foreach (var part in parts)
            {
                if (part == null || part.Modules == null)
                {
                    continue;
                }

                var partName = GameWords.PartTitle(part.partInfo) ?? part.name;
                // Same flightID join key as the power/robotics captures - see
                // BuildPartsPower's comment. 0 is the uninitialized sentinel.
                var partId = part.flightID != 0 ? part.flightID.ToString() : null;

                var sensors = part.Modules.GetModules<ModuleEnviroSensor>();
                if (sensors == null)
                {
                    continue;
                }

                foreach (var sensor in sensors)
                {
                    if (sensor == null)
                    {
                        continue;
                    }
                    list ??= new List<object?>();
                    list.Add(new Dictionary<string, object?>
                    {
                        ["partId"] = partId,
                        ["partName"] = partName,
                        ["type"] = sensor.sensorType.ToString(),
                        ["readout"] = sensor.readoutInfo,
                        ["active"] = sensor.sensorActive,
                    });
                }
            }

            return list;
        }

        /// <summary>
        /// One entry per <see cref="ModuleScienceLab"/> (MPL) on the vessel.
        /// <c>scienceRate</c> comes from <c>ModuleScienceConverter.
        /// CalculateScienceRate(dataStored)</c> via the lab's public
        /// <c>Converter</c> property (confirmed via decompile) - wrapped in
        /// its own try since a lab with no converter configured is a valid
        /// (if unusual) part config. <c>scientistCount</c> counts
        /// <c>part.protoModuleCrew</c> entries whose <c>trait == "Scientist"</c>
        /// (both confirmed via decompile - <c>Part.protoModuleCrew</c> is a
        /// public field, <c>ProtoCrewMember.trait</c> a public string).
        /// </summary>
        private static List<object?>? BuildScienceLab(Vessel vessel)
        {
            var parts = vessel.parts;
            if (parts == null || parts.Count == 0)
            {
                return null;
            }

            List<object?>? list = null;

            foreach (var part in parts)
            {
                if (part == null || part.Modules == null)
                {
                    continue;
                }

                var labs = part.Modules.GetModules<ModuleScienceLab>();
                if (labs == null)
                {
                    continue;
                }

                foreach (var lab in labs)
                {
                    if (lab == null)
                    {
                        continue;
                    }

                    var partName = GameWords.PartTitle(part.partInfo) ?? part.name;
                    var partId = part.flightID != 0 ? part.flightID.ToString() : null;

                    double? rate = null;
                    double? scienceCap = null;
                    double? scienceYield = null;
                    double? ratePerMit = null;
                    try
                    {
                        var converter = lab.Converter;
                        if (converter != null)
                        {
                            rate = converter.CalculateScienceRate(lab.dataStored);
                            scienceCap = converter.scienceCap;
                            scienceYield = converter.scienceMultiplier;
                            ratePerMit = converter.CalculateScienceRate(1f);
                        }
                    }
                    catch (Exception ex)
                    {
                        GonogoLog.WarnLimited("science.lab rate read failed on \"" + partName + "\", omitting", ex);
                    }

                    var scientistCount = 0;
                    var crew = part.protoModuleCrew;
                    if (crew != null)
                    {
                        foreach (var kerbal in crew)
                        {
                            if (kerbal != null && kerbal.trait == "Scientist")
                            {
                                scientistCount++;
                            }
                        }
                    }

                    bool? isOperational = null;
                    try { isOperational = lab.IsOperational(); } catch { isOperational = null; }

                    bool? running = null;
                    bool? producing = null;
                    string? runIssue = null;
                    try
                    {
                        var converter = lab.Converter;
                        if (converter != null)
                        {
                            running = converter.IsActivated;
                            producing = LabRunRule.Producing(
                                converter.IsActivated,
                                isOperational,
                                lab.dataStored,
                                lab.storedScience,
                                converter.scienceCap);
                            runIssue = LabRunRule.IssueFor(
                                converter.IsActivated, producing, converter.status);
                        }
                    }
                    catch (Exception ex)
                    {
                        GonogoLog.WarnLimited("science.lab run state read failed on \"" + partName + "\", omitting", ex);
                    }

                    list ??= new List<object?>();
                    list.Add(new Dictionary<string, object?>
                    {
                        ["partId"] = partId,
                        ["partName"] = partName,
                        ["dataStored"] = (double)lab.dataStored,
                        ["dataStorage"] = (double)lab.dataStorage,
                        ["storedScience"] = (double)lab.storedScience,
                        ["processingData"] = lab.processingData,
                        ["statusText"] = lab.statusText,
                        ["scientistCount"] = scientistCount,
                        ["scienceRate"] = rate,
                        ["scienceRatePerMit"] = ratePerMit,
                        ["scienceYield"] = scienceYield,
                        ["scienceCap"] = scienceCap,
                        ["isOperational"] = isOperational,
                        ["running"] = running,
                        ["producing"] = producing,
                        ["runIssue"] = runIssue,
                    });
                }
            }

            return list;
        }

        /// <summary>
        /// The Breaking Ground deployed experiments in the save, loaded or not, each
        /// carrying the facts of the station it reports through.
        ///
        /// <para>Once deployed, a cluster's parts are their own ground vessels, not
        /// part of the craft being flown, so this walks the game rather than the
        /// active vessel. A loaded experiment is read off its
        /// <c>ModuleGroundExperiment</c>. Breaking Ground keeps every cluster in
        /// <c>DeployedScience.Instance</c> whether its vessel is loaded or not, and
        /// goes on generating science for the unloaded ones, so an experiment whose
        /// vessel is not loaded is read from there. Both carry the same station
        /// facts through <see cref="AddStationFacts"/>.</para>
        ///
        /// <para>Null when Breaking Ground is not installed and nothing loaded
        /// carries one of its experiments: the whole group omitted. With it
        /// installed the list holds every loaded experiment and every unloaded one
        /// that belongs to a cluster; an unloaded experiment with no cluster is not
        /// in it, so an empty list does not rule one out.</para>
        ///
        /// <para><b>Reflection guard.</b> The loaded walk matches the module by
        /// <c>GetType().Name == "ModuleGroundExperiment"</c> and reads every
        /// field/property via <see cref="ReflectString"/>/
        /// <see cref="ReflectDouble"/>/<see cref="ReflectBool"/>.
        /// Decompile-confirmed members (<c>ModuleGroundExperiment :
        /// ModuleGroundSciencePart</c>): <c>experimentId</c> (string field),
        /// <c>ScienceCompletedPercentage</c>/<c>ScienceTransmittedPercentage</c>
        /// (float fields), <c>ScienceValue</c>/<c>ScienceLimit</c> (float
        /// get-properties); inherited from <c>ModuleGroundSciencePart</c>:
        /// <c>DeployedOnGround</c> (bool get-property). Off the cluster
        /// (<c>ScienceClusterData</c> -> <c>DeployedScienceCluster</c>):
        /// <c>PowerAvailable</c>/<c>PowerRequired</c> (int get-properties,
        /// Breaking Ground's own power units) alongside the booleans
        /// <see cref="DerivePowerState"/> reads.</para>
        /// </summary>
        private static List<object?>? BuildDeployedScience()
        {
            var registry = DeployedScienceRegistry.Instance;
            List<object?>? list = registry != null ? new List<object?>() : null;

            var vessels = FlightGlobals.fetch != null ? FlightGlobals.Vessels : null;
            foreach (var vessel in vessels ?? new List<Vessel>())
            {
                if (vessel == null || !vessel.loaded)
                {
                    continue;
                }

                var parts = vessel.parts;
                if (parts == null || parts.Count == 0)
                {
                    continue;
                }

                foreach (var part in parts)
                {
                    if (part == null || part.Modules == null)
                    {
                        continue;
                    }

                    var partName = GameWords.PartTitle(part.partInfo) ?? part.name;

                    foreach (var module in part.Modules)
                    {
                        if (module == null || module.GetType().Name != "ModuleGroundExperiment")
                        {
                            continue;
                        }

                        var type = module.GetType();
                        // Resolved once and shared: the derived power state, the
                        // controller-attachment fact and the power balance are all
                        // facts about the CLUSTER, not the module.
                        // Read through TryMember, not ReflectMemberValue: this
                        // is the one caller that has to tell "this experiment
                        // has no cluster" (read fine, came back null) from "we
                        // could not ask" (absent member, or the read threw).
                        var clusterRead = BreakingGroundReads.TryMember(
                            type, module, "ScienceClusterData", out var cluster, out var clusterFailure);
                        if (!clusterRead)
                        {
                            GonogoLog.WarnLimited(
                                "deployed-science cluster unread, reporting power and controllerConnected as null: "
                                + clusterFailure);
                        }
                        var clusterType = cluster?.GetType();
                        list ??= new List<object?>();
                        var loadedEntry = new Dictionary<string, object?>
                        {
                            ["partName"] = partName,
                            ["experimentId"] = ReflectString(type, module, "experimentId"),
                            ["scienceCompletedPercentage"] = ReflectDouble(type, module, "ScienceCompletedPercentage"),
                            ["scienceTransmittedPercentage"] = ReflectDouble(type, module, "ScienceTransmittedPercentage"),
                            ["scienceValue"] = ReflectDouble(type, module, "ScienceValue"),
                            ["scienceLimit"] = ReflectDouble(type, module, "ScienceLimit"),
                            // Null when the cluster read FAILED: a power state
                            // derived from a cluster we could not read is a
                            // guess, and DerivePowerState's first branch would
                            // otherwise call it NotConnected.
                            ["power"] = clusterRead
                                ? (int?)DerivePowerState(type, module, cluster)
                                : null,
                            // Breaking Ground's own integral power units, summed
                            // over the cluster's parts. Null with no cluster to
                            // read: a zero here is a dark cluster, not an absent one.
                            ["powerAvailable"] = clusterType != null && cluster != null
                                ? ReflectInt(clusterType, cluster, "PowerAvailable")
                                : null,
                            ["powerRequired"] = clusterType != null && cluster != null
                                ? ReflectInt(clusterType, cluster, "PowerRequired")
                                : null,
                            ["deployedOnGround"] = ReflectBool(type, module, "DeployedOnGround"),
                        };
                        AddEnabledFacts(loadedEntry, cluster as DeployedScienceCluster, part.persistentId, ReflectBool(type, module, "Enabled"));
                        AddStationFacts(loadedEntry, cluster as DeployedScienceCluster, part.persistentId);
                        list.Add(loadedEntry);
                    }
                }
            }

            if (registry != null)
            {
                AddUnloadedDeployedScience(registry, list!);
            }

            return list;
        }

        /// <summary>
        /// The experiments of every cluster whose vessel is not loaded, from Breaking
        /// Ground's own registry: the figures its <c>ModuleGroundExperiment</c> would
        /// show, computed the way that module computes them, and the cluster's power
        /// facts. The module's own power and connection sentences are absent.
        /// </summary>
        private static void AddUnloadedDeployedScience(DeployedScienceRegistry registry, List<object?> list)
        {
            var clusters = registry.DeployedScienceClusters;
            if (clusters == null)
            {
                return;
            }

            foreach (var cluster in clusters.Values)
            {
                if (cluster?.DeployedScienceParts == null)
                {
                    continue;
                }

                foreach (var sciencePart in cluster.DeployedScienceParts)
                {
                    var experiment = sciencePart?.Experiment;
                    if (sciencePart == null || experiment == null)
                    {
                        continue;
                    }

                    var vessel = experiment.ExperimentVessel;
                    if (vessel != null && vessel.loaded)
                    {
                        // Read off its module by the loaded walk.
                        continue;
                    }

                    try
                    {
                        list.Add(UnloadedDeployedEntry(cluster, sciencePart, experiment, vessel));
                    }
                    catch (Exception ex)
                    {
                        GonogoLog.WarnLimited("deployed-science read of an unloaded experiment failed, skipping", ex);
                    }
                }
            }
        }

        private static Dictionary<string, object?> UnloadedDeployedEntry(
            DeployedScienceCluster cluster,
            DeployedSciencePart sciencePart,
            DeployedScienceExperiment experiment,
            Vessel? vessel)
        {
            var limit = (double)experiment.ScienceLimit;
            var entry = new Dictionary<string, object?>
            {
                ["partName"] = vessel != null ? ProtoPartTitle(vessel, sciencePart.PartId) : null,
                ["experimentId"] = string.IsNullOrEmpty(experiment.ExperimentId) ? null : experiment.ExperimentId,
                // The same two ratios ModuleGroundExperiment shows, from the same figures.
                ["scienceCompletedPercentage"] = limit > 0 ? experiment.TotalScienceGenerated / limit * 100.0 : 0.0,
                ["scienceTransmittedPercentage"] = experiment.TransmittedScienceData > 0 && limit > 0
                    ? experiment.TransmittedScienceData / limit * 100.0
                    : 0.0,
                ["scienceValue"] = (double)experiment.ScienceValue,
                ["scienceLimit"] = limit,
                ["power"] = (int?)DerivePowerState(sciencePart.Enabled, sciencePart.DeployedOnGround, cluster.IsPowered, cluster.ControllerPartEnabled),
                ["powerAvailable"] = cluster.PowerAvailable,
                ["powerRequired"] = cluster.PowerRequired,
                ["deployedOnGround"] = sciencePart.DeployedOnGround,
            };
            AddEnabledFacts(entry, cluster, sciencePart.PartId, sciencePart.Enabled);
            AddStationFacts(entry, cluster, sciencePart.PartId);
            return entry;
        }

        /// <summary>
        /// Whether the experiment is switched on, and why not when it is off. Both
        /// are written for a loaded and an unloaded experiment alike; an
        /// <paramref name="enabled"/> that could not be read leaves both null.
        /// </summary>
        private static void AddEnabledFacts(Dictionary<string, object?> entry, DeployedScienceCluster? cluster, uint partPersistentId, bool? enabled)
        {
            entry["enabled"] = enabled;
            entry["offReason"] = (int?)DeployedStationLink.OffReason(cluster, partPersistentId, enabled);
        }

        /// <summary>
        /// The facts that belong to the station an experiment reports through
        /// rather than to the experiment: the controller vessel that keys it, that
        /// vessel's place, whether its science has a path home, whether the last
        /// send failed, and the data this one experiment is holding unsent.
        ///
        /// <para>The experiment's own vessel has no CommNet connection (its type,
        /// <c>DeployedSciencePart</c>, never gets one), so the link is the
        /// controller's. An experiment whose controller cannot be placed carries no
        /// <c>stationId</c> and belongs to no station.</para>
        /// </summary>
        private static void AddStationFacts(Dictionary<string, object?> entry, DeployedScienceCluster? cluster, uint partPersistentId)
        {
            var controller = DeployedStationLink.ControllerVessel(cluster);
            if (controller != null)
            {
                var orbit = controller.orbitDriver != null ? controller.orbitDriver.orbit : null;
                var body = cluster?.DeployedBody ?? orbit?.referenceBody;
                entry["stationId"] = controller.id.ToString();
                entry["stationName"] = GameWords.VesselName(controller);
                entry["stationBody"] = body != null ? body.bodyName : null;
                entry["stationSituation"] = controller.situation.ToString();
                entry["stationBiome"] = ResolveBiome(controller, body);
            }
            entry["sendPathHome"] = DeployedStationLink.SendPathHome(controller, CommsCoreUplink.SignalDelayConfig);
            entry["dataSendFailed"] = cluster?.DataSendFailed;
            entry["storedData"] = DeployedStationLink.StoredData(cluster, partPersistentId);
        }

        /// <summary>The display title of the vessel's part snapshot with <paramref name="persistentId"/>, or null when it has none.</summary>
        private static string? ProtoPartTitle(Vessel vessel, uint persistentId)
        {
            var snapshots = vessel.protoVessel?.protoPartSnapshots;
            if (snapshots == null)
            {
                return null;
            }
            foreach (var snapshot in snapshots)
            {
                if (snapshot != null && snapshot.persistentId == persistentId)
                {
                    return GameWords.PartTitle(snapshot.partInfo) ?? snapshot.partName;
                }
            }
            return null;
        }

        /// <summary>
        /// A deployed experiment's power state, derived from the same four facts
        /// <c>ModuleGroundSciencePart.UpdateModuleUI()</c> branches on rather
        /// than parsed back out of the sentence that method writes.
        ///
        /// <para>The reason this is not simply <c>PowerState</c> forwarded:
        /// <c>UpdateModuleUI</c> assigns that field from <c>Localizer</c>, so it
        /// is prose in the player's language, and it only assigns it when the
        /// part-action window refreshes, so it can be stale. A client that
        /// compared it against <c>"Powered"</c> read every not-powered state as
        /// powered. Reading the booleans removes both problems at once.</para>
        ///
        /// <para>The branch order mirrors stock's exactly - no cluster, then not
        /// deployed, then not enabled, then powered, then controller off, then
        /// unpowered - so this reports what the game's own readout would say,
        /// in a form that survives translation.</para>
        /// </summary>
        /// <summary>
        /// <see cref="DerivePowerState(Type, object, object?)"/> for an experiment in a
        /// cluster, from the four facts already read.
        /// </summary>
        private static DeployedPowerState DerivePowerState(bool enabled, bool deployed, bool isPowered, bool controllerEnabled)
        {
            if (!deployed)
            {
                return DeployedPowerState.NotDeployed;
            }
            if (!enabled)
            {
                return DeployedPowerState.Disabled;
            }
            if (isPowered)
            {
                return DeployedPowerState.Powered;
            }
            return controllerEnabled ? DeployedPowerState.Unpowered : DeployedPowerState.ControllerDisabled;
        }

        private static DeployedPowerState? DerivePowerState(Type type, object module, object? cluster)
        {
            if (cluster == null)
            {
                return DeployedPowerState.NotConnected;
            }

            var enabled = ReflectBool(type, module, "Enabled");
            var deployed = ReflectBool(type, module, "DeployedOnGround");
            if (deployed == false)
            {
                return DeployedPowerState.NotDeployed;
            }
            if (enabled == false)
            {
                return DeployedPowerState.Disabled;
            }

            var clusterType = cluster.GetType();
            var isPowered = ReflectBool(clusterType, cluster, "IsPowered");
            var controllerEnabled = ReflectBool(clusterType, cluster, "ControllerPartEnabled");
            if (isPowered == true)
            {
                return DeployedPowerState.Powered;
            }

            // Neither read answered: the cluster is there but says nothing, which
            // is not a claim that it is unpowered.
            if (isPowered == null && controllerEnabled == null)
            {
                return null;
            }

            return controllerEnabled == true
                ? DeployedPowerState.Unpowered
                : DeployedPowerState.ControllerDisabled;
        }

        /// <summary>
        /// Whole-career R&amp;D archive - a global walk of
        /// <c>ResearchAndDevelopment.GetSubjects()</c>, not tied to the
        /// active vessel like every other <c>science.*</c> sub-group above.
        /// A <see cref="ScienceSubject"/> is created the first time its id
        /// is ever collected or recovered anywhere, so this is every subject
        /// the career has ever touched, not just what a craft currently has
        /// stored. Returns null - no key at all, never an empty list - when
        /// <c>ResearchAndDevelopment.Instance</c> is null (Sandbox has no
        /// R&amp;D archive to walk).
        /// <c>situation</c>/<c>biome</c> come from the string-out overload of
        /// <c>ScienceUtil.GetExperimentFieldsFromScienceID</c> (BodyName,
        /// Situation, Biome order, confirmed via decompile), the same helper
        /// <see cref="BuildScienceExperimentBreakdown"/> uses.
        /// <c>experimentTitle</c> falls back to the raw experiment id when
        /// <c>GetExperiment</c> can't resolve it (a modded experiment no
        /// longer installed since the subject was first collected).
        /// </summary>
        private static List<object?>? BuildScienceArchive()
        {
            if (ResearchAndDevelopment.Instance == null)
            {
                return null;
            }

            // A live R&D instance with no subjects yet (a fresh career) must
            // emit an EMPTY list, not null: null is reserved for "no R&D
            // instance at all" (Sandbox, the guard above) so the client can
            // tell a not-yet-collected career apart from a non-career save.
            var subjects = ResearchAndDevelopment.GetSubjects() ?? new List<ScienceSubject>();

            var list = new List<object?>(subjects.Count);
            foreach (var subject in subjects)
            {
                if (subject == null || string.IsNullOrEmpty(subject.id))
                {
                    continue;
                }

                var fields = ArchiveSubjectFields(subject.id);

                list.Add(new Dictionary<string, object?>
                {
                    ["subjectId"] = subject.id,
                    ["experimentId"] = fields.ExperimentId,
                    ["experimentTitle"] = fields.ExperimentTitle,
                    ["body"] = fields.Body,
                    ["situation"] = fields.Situation,
                    ["biome"] = fields.Biome,
                    ["title"] = subject.title,
                    ["science"] = (double)subject.science,
                    ["scienceCap"] = (double)subject.scienceCap,
                    ["remainingPotential"] = (double)(subject.scienceCap - subject.science),
                    ["subjectValue"] = (double)subject.subjectValue,
                });
            }

            return list;
        }

        /// <summary>What a subject id names, parsed once per id.</summary>
        private sealed class SubjectFields
        {
            public SubjectFields(string experimentId, string experimentTitle, string? body, string? situation, string? biome)
            {
                ExperimentId = experimentId;
                ExperimentTitle = experimentTitle;
                Body = body;
                Situation = situation;
                Biome = biome;
            }

            public string ExperimentId { get; }
            public string ExperimentTitle { get; }
            public string? Body { get; }
            public string? Situation { get; }
            public string? Biome { get; }
        }

        private static readonly Dictionary<string, SubjectFields> ArchiveSubjectFieldsById =
            new Dictionary<string, SubjectFields>(StringComparer.Ordinal);

        /// <summary>
        /// The experiment, body, situation and biome a subject id names. A subject id
        /// never changes and neither do the installed experiment definitions, so each
        /// id is parsed once: <c>GetExperiment</c> logs a line for every subject whose
        /// experiment is no longer installed, every time it is asked. A part stock
        /// cannot parse comes back as an empty string, which is absence and is null
        /// here.
        /// </summary>
        private static SubjectFields ArchiveSubjectFields(string subjectId)
        {
            if (ArchiveSubjectFieldsById.TryGetValue(subjectId, out var cached))
            {
                return cached;
            }

            var experimentId = subjectId.Split('@')[0];
            var experiment = ResearchAndDevelopment.GetExperiment(experimentId);
            var experimentTitle = experiment != null && !string.IsNullOrEmpty(experiment.experimentTitle)
                ? experiment.experimentTitle
                : experimentId;
            var body = ScienceUtil.GetExperimentBodyName(subjectId);
            ScienceUtil.GetExperimentFieldsFromScienceID(subjectId, out _, out string situation, out string biome);

            var fields = new SubjectFields(
                experimentId,
                experimentTitle,
                string.IsNullOrEmpty(body) ? null : body,
                string.IsNullOrEmpty(situation) ? null : situation,
                string.IsNullOrEmpty(biome) ? null : biome);
            ArchiveSubjectFieldsById[subjectId] = fields;
            return fields;
        }

        /// <summary>
        /// Biome name at <paramref name="vessel"/>'s current lat/long on
        /// <paramref name="body"/>, or null when the body has no biome map.
        /// <c>CBAttributeMapSO.GetAtt</c> expects radians (confirmed via
        /// decompile - it divides lat by <c>Math.PI</c>, not 180), while
        /// <c>Vessel.latitude</c>/<c>longitude</c> are degrees.
        /// </summary>
        private static string? ResolveBiome(Vessel vessel, CelestialBody? body)
        {
            if (body == null || body.BiomeMap == null)
            {
                return null;
            }

            var latRad = vessel.latitude * Math.PI / 180.0;
            var lonRad = vessel.longitude * Math.PI / 180.0;
            var attribute = body.BiomeMap.GetAtt(latRad, lonRad);
            return attribute != null ? attribute.name : null;
        }

        /// <summary>
        /// Reads a public instance field or get-PROPERTY named
        /// <paramref name="name"/> off <paramref name="instance"/> via
        /// reflection, tolerating it being absent/renamed (returns
        /// <c>null</c>, never throws) - the guard
        /// <see cref="BuildDeployedScience"/>'s doc comment describes for the
        /// obfuscation-risky Breaking Ground type this class can't safely
        /// reference statically. Field takes precedence over property (some
        /// members surfaced as one or the other across KSP versions).
        /// </summary>
        /// <remarks>
        /// Delegates to <see cref="BreakingGroundReads.TryMember"/> and drops
        /// the success flag, which is right for every caller whose field is
        /// nullable anyway: absent, threw and read-as-null are all "no value to
        /// publish" for a string or a number. A caller that has to tell them
        /// apart calls <c>TryMember</c> itself, as the cluster read does.
        /// </remarks>
        private static object? ReflectMemberValue(Type type, object instance, string name)
        {
            if (BreakingGroundReads.TryMember(type, instance, name, out var value, out var failure))
            {
                return value;
            }

            // Once per member: a renamed member fails on every part, every sample.
            bool first;
            lock (ReportedReflectiveFailures)
            {
                first = ReportedReflectiveFailures.Add(type.FullName + "." + name);
            }
            if (first)
            {
                GonogoLog.Warn("host", "reflective read failed, omitting: " + failure);
            }
            return null;
        }

        private static readonly HashSet<string> ReportedReflectiveFailures = new HashSet<string>(StringComparer.Ordinal);

        private static string? ReflectString(Type type, object instance, string name) =>
            ReflectMemberValue(type, instance, name) as string;

        private static bool? ReflectBool(Type type, object instance, string name) =>
            ReflectMemberValue(type, instance, name) as bool?;

        /// <summary>
        /// Integral sibling of <see cref="ReflectDouble"/>. Only a reflected
        /// <c>int</c> satisfies it: a member that comes back as a float is not an
        /// integral tally, and truncating one here would publish a different
        /// quantity under the same name.
        /// </summary>
        private static int? ReflectInt(Type type, object instance, string name) =>
            ReflectMemberValue(type, instance, name) as int?;

        /// <summary>
        /// Numeric-aware sibling of <see cref="ReflectMemberValue"/> - widens
        /// a reflected <c>float</c>/<c>int</c>/<c>double</c> to <c>double?</c>
        /// (a boxed <c>float</c> won't satisfy a plain <c>is double</c>), or
        /// null when the member is absent or non-numeric.
        /// </summary>
        private static double? ReflectDouble(Type type, object instance, string name)
        {
            var value = ReflectMemberValue(type, instance, name);
            return value switch
            {
                float f => f,
                double d => d,
                int i => i,
                _ => (double?)null,
            };
        }


        /// <summary>
        /// Primitives-only snapshot of the active vessel's power production
        /// and robotics state. Same "own try per sub-group" discipline as
        /// <see cref="BuildScience"/>.
        /// </summary>
        private readonly ChargeRateEstimator _chargeRate = new ChargeRateEstimator();

        /// <summary>
        /// Adds the rate the stored electric charge is changing at to the <c>parts</c> group, null when the
        /// estimator cannot know it. A vessel with no electric charge storage resets the estimator.
        /// </summary>
        private void AttachChargeRate(Dictionary<string, object?> values, Dictionary<string, object?> vesselEntry, Vessel vessel, double ut) =>
            AttachChargeRate(values, ObserveCharge(_chargeRate, vesselEntry, vessel, ut));

        private static void AttachChargeRate(Dictionary<string, object?> values, double? rate)
        {
            if (values.TryGetValue("parts", out var rawParts) && rawParts is Dictionary<string, object?> parts)
            {
                parts["chargeRateEc"] = rate;
            }
        }

        private static double? ObserveCharge(ChargeRateEstimator estimator, Dictionary<string, object?> vesselEntry, Vessel vessel, double ut)
        {
            if (vesselEntry.TryGetValue("resources", out var rawResources)
                && rawResources is Dictionary<string, object?> resources
                && resources.TryGetValue("ElectricCharge", out var rawEc)
                && rawEc is Dictionary<string, object?> ec
                && ec["current"] is double current
                && ec["max"] is double max)
            {
                vesselEntry.TryGetValue("topology", out var topology);
                return estimator.Observe(vessel.id.ToString(), ut, current, max, PartsViewProvider.ChargeSourceRunning(topology));
            }
            return estimator.Observe(vessel.id.ToString(), ut, double.NaN, 0);
        }

        /// <summary>
        /// The snapshot groups read off the parts of a loaded craft that is not the flown one,
        /// in the flown craft's own shapes: its power and robotics, and its science when
        /// <paramref name="withScience"/>. Its stored charge is noted on
        /// <paramref name="charge"/> by every call, and the groups are read only when
        /// <paramref name="withParts"/>, null otherwise and for a craft with no parts to walk.
        /// </summary>
        internal static Dictionary<string, object?>? BuildLaneSystems(Vessel vessel, Dictionary<string, object?> vesselEntry, ChargeRateEstimator charge, double ut, bool withParts, bool withScience)
        {
            var rate = ObserveCharge(charge, vesselEntry, vessel, ut);
            if (!withParts || vessel.parts == null || vessel.parts.Count == 0)
            {
                return null;
            }
            var groups = new Dictionary<string, object?>();
            TryBuildGroup(groups, "parts", () => BuildParts(vessel));
            AttachChargeRate(groups, rate);
            if (withScience)
            {
                TryBuildGroup(groups, "science", () => BuildScience(vessel));
            }
            return groups;
        }

        /// <summary>
        /// The snapshot groups read off the saved parts of a craft on rails, in the flown craft's
        /// own shapes: its robotics and, with <paramref name="withScience"/>, its science. Null
        /// for a craft with no saved parts to walk. Its power, its sensors' readouts and its lab
        /// are left out, since a save has no running figure.
        /// </summary>
        internal static Dictionary<string, object?>? BuildSavedLaneSystems(Vessel vessel, bool withScience)
        {
            var saved = vessel.protoVessel?.protoPartSnapshots;
            if (saved == null || saved.Count == 0)
            {
                return null;
            }
            var groups = new Dictionary<string, object?>();
            TryBuildGroup(groups, "parts", () => BuildSavedRobotics(saved));
            if (withScience)
            {
                TryBuildGroup(groups, "science", () => BuildSavedScience(vessel, saved));
            }
            return groups;
        }

        private static Dictionary<string, object?> BuildSavedScience(Vessel vessel, List<ProtoPartSnapshot> saved)
        {
            List<object?>? experiments = null;
            List<object?>? instruments = null;
            var stored = new List<ScienceData>();
            var anyPartUnreadable = false;
            var situation = vessel.situation.ToString();
            foreach (var part in saved)
            {
                if (part?.partInfo?.partPrefab == null)
                {
                    anyPartUnreadable = true;
                    continue;
                }
                try
                {
                    var partName = SavedPartName(part);
                    var partId = SavedPartId(part);
                    foreach (var (module, built) in ProtoVesselTopology.ModulesOf(part))
                    {
                        var instrument = built as ModuleScienceExperiment;
                        if (instrument == null && !(built is ModuleScienceContainer))
                        {
                            continue;
                        }
                        var results = SavedScienceReads.StoredResults(module.moduleValues).Select(node => new ScienceData(node)).ToList();
                        bool? deployed = null;
                        bool? inoperable = null;
                        if (instrument != null)
                        {
                            deployed = SavedScienceReads.Flag(module.moduleValues, "Deployed", instrument.Deployed);
                            inoperable = SavedScienceReads.Flag(module.moduleValues, "Inoperable", instrument.Inoperable);
                            instruments ??= new List<object?>();
                            instruments.Add(BuildInstrumentRow(vessel, instrument, partId, partName, deployed.Value, inoperable.Value, results.Count > 0));
                        }
                        stored.AddRange(results);
                        foreach (var data in results)
                        {
                            var row = BuildScienceDataEntry(
                                data, partId, partName, situation, instrument != null ? "experiment" : "container", instrument?.experimentID, deployed, inoperable);
                            /* The game does not save it, so the loaded result would read 0 here. */
                            row["labValue"] = null;
                            experiments ??= new List<object?>();
                            experiments.Add(row);
                        }
                    }
                }
                catch (Exception ex)
                {
                    anyPartUnreadable = true;
                    GonogoLog.WarnLimited("saved science read failed on \"" + part.partName + "\", skipping", ex);
                }
            }

            var science = new Dictionary<string, object?> { [LoadedRowsHold.FromSaveKey] = true };
            AddUnlessUnread(science, "experiments", experiments, anyPartUnreadable);
            AddUnlessUnread(science, "instruments", instruments, anyPartUnreadable);
            AddUnlessUnread(science, "experimentBreakdown", BreakdownOf(stored), anyPartUnreadable);
            return science;
        }

        /* A list found empty says the craft has none, which a part that could not be read leaves unknown. */
        private static void AddUnlessUnread(Dictionary<string, object?> group, string key, List<object?>? found, bool anyPartUnreadable)
        {
            if (found != null || !anyPartUnreadable)
            {
                group[key] = found;
            }
        }

        private static Dictionary<string, object?> BuildSavedRobotics(List<ProtoPartSnapshot> saved)
        {
            List<object?>? servos = null;
            var anyPartUnreadable = false;
            foreach (var part in saved)
            {
                if (part?.partInfo?.partPrefab == null)
                {
                    anyPartUnreadable = true;
                    continue;
                }
                try
                {
                    foreach (var (module, built) in ProtoVesselTopology.ModulesOf(part))
                    {
                        if (built is BaseServo servo)
                        {
                            servos ??= new List<object?>();
                            servos.Add(ServoCapture.BuildSavedEntry(servo, module.moduleValues, SavedPartName(part), SavedPartId(part)));
                        }
                    }
                }
                catch (Exception ex)
                {
                    anyPartUnreadable = true;
                    GonogoLog.WarnLimited("saved parts.robotics read failed on \"" + part.partName + "\", skipping", ex);
                }
            }
            return new Dictionary<string, object?>
            {
                [LoadedRowsHold.FromSaveKey] = true,
                ["robotics"] = servos,
                ["roboticsAvailable"] = BreakingGroundReads.RoboticsAvailable(
                    partListRead: true, anyServoFound: servos != null, anyPartUnreadable: anyPartUnreadable),
            };
        }

        private static string SavedPartName(ProtoPartSnapshot part) => GameWords.PartTitle(part.partInfo) ?? part.partName;

        private static string? SavedPartId(ProtoPartSnapshot part) => part.flightID != 0 ? part.flightID.ToString() : null;

        private static Dictionary<string, object?> BuildParts(Vessel vessel)
        {
            var entry = new Dictionary<string, object?>();
            TryBuildGroup(entry, "power", () => BuildPartsPower(vessel));
            TryBuildGroup(entry, "robotics", () => BuildPartsRobotics(vessel));
            // Always-PRESENT availability flag (NOT a TryBuildGroup group), so
            // robotics.available can tell "no active vessel" (parts key
            // omitted) apart from an answer about a vessel. The answer itself
            // is three-state: false for a craft that genuinely carries no
            // robotic part, and null when a part could not be read, because
            // "none" is a claim about every part. See BuildRoboticsAvailable.
            entry["roboticsAvailable"] = BuildRoboticsAvailable(vessel);
            return entry;
        }

        /// <summary>
        /// True when the active vessel carries any Breaking Ground robotic
        /// servo (rotor / hinge / piston) - all of which subclass the shared
        /// <see cref="BaseServo"/> (<c>Expansions.Serenity</c>), so a single
        /// <c>GetModules&lt;BaseServo&gt;()</c> per part covers all three
        /// without enumerating the concrete subtypes. Powers the
        /// <c>robotics.available</c> Topic. An absent Serenity install just
        /// means no part reports a BaseServo, which reads as false without any
        /// special-casing.
        ///
        /// <para>Each part's read is individually try/caught so one bad part
        /// cannot blank the flag, but a part that could not be read no longer
        /// counts as a part carrying nothing: the verdict goes to
        /// <see cref="BreakingGroundReads.RoboticsAvailable"/>, which answers
        /// null in that case. A skipped part used to fall through to a definite
        /// false, so a craft whose parts threw was reported as having no
        /// robotic parts, and both robotics widgets said so.</para>
        /// </summary>
        private static bool? BuildRoboticsAvailable(Vessel vessel)
        {
            var parts = vessel.parts;
            if (parts == null)
            {
                // Not the same as an empty list: an unread part list supports
                // no claim about what is on the craft.
                return BreakingGroundReads.RoboticsAvailable(
                    partListRead: false, anyServoFound: false, anyPartUnreadable: false);
            }

            var anyPartUnreadable = false;
            foreach (var part in parts)
            {
                if (part == null || part.Modules == null)
                {
                    // A part with no module collection is a part whose servos
                    // cannot be enumerated, which is an unknown rather than a
                    // no.
                    anyPartUnreadable = true;
                    continue;
                }

                try
                {
                    var servos = part.Modules.GetModules<BaseServo>();
                    if (servos != null && servos.Count > 0)
                    {
                        return true;
                    }
                }
                catch (Exception ex)
                {
                    anyPartUnreadable = true;
                    GonogoLog.WarnLimited("robotics.available read failed on a part, skipping", ex);
                }
            }

            return BreakingGroundReads.RoboticsAvailable(
                partListRead: true, anyServoFound: false, anyPartUnreadable: anyPartUnreadable);
        }

        /// <summary>
        /// Electric-charge production: <c>totalProductionEc</c> sums each solar
        /// panel's live <c>flowRate</c> and each alternator's output while
        /// its engine or rotor has one. Fuel-cell output and consumption are not cheaply
        /// derivable here and are left to the consumer. Each part's read is
        /// individually try/caught so one bad part can't blank the whole group,
        /// and a producer whose read threw leaves the total null rather than
        /// short. Null when the vessel carries no solar panel, battery,
        /// electric-charge converter or alternator at all, and every part was
        /// read.
        /// </summary>
        private static Dictionary<string, object?>? BuildPartsPower(Vessel vessel)
        {
            var parts = vessel.parts;
            if (parts == null || parts.Count == 0)
            {
                return null;
            }

            var anyPowerPart = false;
            // A part whose read threw may or may not carry power, and when it is
            // a producer the total is short by an unknown amount.
            var anyPartUnreadable = false;
            var productionUnreadable = false;
            double totalProduction = 0;

            foreach (var part in parts)
            {
                if (part == null)
                {
                    continue;
                }

                var partName = GameWords.PartTitle(part.partInfo) ?? part.name;

                try
                {
                    var panels = part.Modules != null ? part.Modules.GetModules<ModuleDeployableSolarPanel>() : null;
                    if (panels != null)
                    {
                        var own = 0.0;
                        var anyPanel = false;
                        foreach (var panel in panels)
                        {
                            if (panel == null)
                            {
                                continue;
                            }
                            anyPanel = true;
                            own += SolarFlowNow(panel);
                        }

                        if (anyPanel)
                        {
                            anyPowerPart = true;
                            totalProduction += SolarPanelOutputs.Choose(SolarPanelOutputs.Of(part), "ElectricCharge", own, null).Rate;
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("parts.power solar read failed on \"" + partName + "\", skipping", ex);
                    anyPartUnreadable = true;
                    productionUnreadable = true;
                }

                try
                {
                    var resources = part.Resources;
                    if (resources != null && resources.Contains("ElectricCharge"))
                    {
                        var ec = resources["ElectricCharge"];
                        if (ec != null && ec.maxAmount > 0)
                        {
                            anyPowerPart = true;
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("parts.power battery read failed on \"" + partName + "\", skipping", ex);
                    anyPartUnreadable = true;
                }

                try
                {
                    var converters = part.Modules != null ? part.Modules.GetModules<ModuleResourceConverter>() : null;
                    if (converters != null)
                    {
                        foreach (var converter in converters)
                        {
                            if (converter == null)
                            {
                                continue;
                            }

                            var outputs = converter.outputList;
                            if (outputs != null)
                            {
                                foreach (var output in outputs)
                                {
                                    if (output.ResourceName == "ElectricCharge")
                                    {
                                        anyPowerPart = true;
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("parts.power fuel cell read failed on \"" + partName + "\", skipping", ex);
                    anyPartUnreadable = true;
                }

                try
                {
                    var alts = part.Modules != null ? part.Modules.GetModules<ModuleAlternator>() : null;
                    if (alts != null)
                    {
                        foreach (var alt in alts)
                        {
                            if (alt == null)
                            {
                                continue;
                            }
                            anyPowerPart = true;
                            totalProduction += AlternatorOutputNow(alt);
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("parts.power alternator read failed on \"" + partName + "\", skipping", ex);
                    anyPartUnreadable = true;
                    productionUnreadable = true;
                }
            }

            if (!anyPowerPart && !anyPartUnreadable)
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["totalProductionEc"] = productionUnreadable ? null : (double?)totalProduction,
            };
        }

        /// <summary>
        /// Breaking Ground robotics. Discovery goes through the shared
        /// <see cref="BaseServo"/> (<c>Expansions.Serenity</c>) rather than a
        /// list of concrete subclasses: <c>BaseServo</c> is what "a robotic
        /// servo" means, and asking the game for it cannot fall behind the
        /// game the way a written-down list of kinds does. It already had:
        /// <see cref="ModuleRoboticRotationServo"/> is a sibling of
        /// <see cref="ModuleRoboticServoHinge"/>, not a subclass, so a
        /// per-kind scan for hinges never saw one and every rotation servo on
        /// the vessel was dropped before it reached the wire - while
        /// <see cref="BuildRoboticsAvailable"/> and
        /// <c>KspRoboticsActuator</c>, which both already asked for
        /// <c>BaseServo</c>, reported the craft as having robotics and would
        /// lock or unlock a servo this list never showed.
        ///
        /// <para>Per-kind detail still varies by kind (a rotor has RPM, a
        /// hinge an angle, a piston an extension), and that mapping lives in
        /// <see cref="ServoCapture"/>. This method's job is only to find every
        /// servo and stamp the part identity on it.</para>
        ///
        /// <para>The <c>Expansions.Serenity</c> types are baked into the same
        /// Assembly-CSharp.dll this project already references, so the direct
        /// static reference is safe without <see cref="BuildDeployedScience"/>'s
        /// reflection guard - "DLC absent" here just means no part on the
        /// vessel reports a <c>BaseServo</c>, which the empty-list -&gt; null
        /// fallback already covers. Null when the vessel has no robotic parts
        /// at all.</para>
        /// </summary>
        private static List<object?>? BuildPartsRobotics(Vessel vessel)
        {
            var parts = vessel.parts;
            if (parts == null || parts.Count == 0)
            {
                return null;
            }

            List<object?>? list = null;

            foreach (var part in parts)
            {
                if (part == null || part.Modules == null)
                {
                    continue;
                }

                var partName = GameWords.PartTitle(part.partInfo) ?? part.name;
                // Same flightID join key as BuildPartsPower - see comment
                // there. Same-named symmetric servos (e.g. a multirotor's N
                // identical arms) are otherwise indistinguishable on the wire.
                var partId = part.flightID != 0 ? part.flightID.ToString() : null;

                try
                {
                    var entries = ServoCapture.BuildEntries(
                        part.Modules.GetModules<BaseServo>(), partName, partId);
                    if (entries.Count > 0)
                    {
                        list ??= new List<object?>();
                        list.AddRange(entries);
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("parts.robotics read failed on \"" + partName + "\", skipping", ex);
                }
            }

            return list;
        }

        // Part-tree topology capture (vessel.parts)

        /// <summary>
        /// One pass over <c>vessel.parts</c> producing the raw part-tree the
        /// <c>vessel.parts</c> channel maps (VesselPartsViewProvider). Each
        /// part carries its stable flightID join key (same string form as the
        /// parts.power/robotics captures), parent link, name/title/category,
        /// vessel-local position + up axis + bounds, dry mass, staging, the
        /// four per-part temperatures thermal folds in on, its PartModule class
        /// names (what VesselSchematic's classifier matches), and the robotics /
        /// power-related / fuel-line-target flags. Null when the vessel has no
        /// parts at all. Every part's read is individually try/caught so one
        /// bad part can't blank the whole list, matching the part-walk
        /// discipline in <see cref="BuildPartsPower"/>/<see cref="BuildPartsRobotics"/>.
        /// </summary>
        internal static List<object?>? BuildTopology(Vessel vessel)
        {
            var parts = vessel.parts;
            if (parts == null || parts.Count == 0)
            {
                return null;
            }

            var list = new List<object?>();
            var boundsPaths = new BoundsPathReport();
            foreach (var part in parts)
            {
                if (part == null)
                {
                    continue;
                }

                try
                {
                    list.Add(BuildTopologyPart(part, boundsPaths));
                }
                catch (Exception ex)
                {
                    var name = part.partInfo != null ? part.partInfo.name : part.name;
                    GonogoLog.WarnLimited("vessel.parts topology read failed on \"" + name + "\", skipping", ex);
                }
            }

            if (boundsPathLogGate.ShouldLog(vessel.id.ToString(), list.Count))
            {
                GonogoLog.Info("parts", boundsPaths.Line(GameWords.VesselName(vessel)));
            }

            return list;
        }

        /// <summary>
        /// The part rows of the craft on the editor floor, in the row shape
        /// <see cref="BuildTopology"/> writes for a flying vessel. An editor part has
        /// no flight id, so a row's id is the part's persistent id; its position and
        /// axes are read against the root part's transform because the saved original
        /// position is only brought up to date when the craft is saved. Nothing runs
        /// in the editor, so the temperatures are absent.
        /// </summary>
        internal static List<object?> BuildEditorTopology(ShipConstruct ship, Part root)
        {
            var list = new List<object?>();
            var boundsPaths = new BoundsPathReport();
            var rootTransform = root.transform;
            var inverseRoot = Quaternion.Inverse(rootTransform.rotation);
            foreach (var part in ship.parts)
            {
                if (part == null)
                {
                    continue;
                }

                try
                {
                    var row = BuildTopologyPart(part, boundsPaths);
                    row["id"] = part.persistentId.ToString(System.Globalization.CultureInfo.InvariantCulture);
                    row["parentId"] = part.parent != null ? part.parent.persistentId.ToString(System.Globalization.CultureInfo.InvariantCulture) : null;
                    row["position"] = Vec3Array(rootTransform.InverseTransformPoint(part.transform.position));
                    row["up"] = Vec3Array(inverseRoot * part.transform.rotation * Vector3.up);
                    row["forward"] = Vec3Array(inverseRoot * part.transform.rotation * Vector3.forward);
                    row["currentTemp"] = null;
                    row["skinTemp"] = null;
                    row["fuelLineTargetId"] = FuelLineTargetId(part, editor: true);
                    list.Add(row);
                }
                catch (Exception ex)
                {
                    var name = part.partInfo != null ? part.partInfo.name : part.name;
                    GonogoLog.WarnLimited("editor.parts read failed on \"" + name + "\", skipping", ex);
                }
            }

            return list;
        }

        // One bounds-path line per craft: the scan runs every few seconds
        private static readonly BoundsPathLogGate boundsPathLogGate = new BoundsPathLogGate();

        private static Dictionary<string, object?> BuildTopologyPart(Part part, BoundsPathReport boundsPaths)
        {
            // Same flightID string join key the power/robotics captures use,
            // see BuildPartsPower's comment. 0 is the uninitialized sentinel.
            var id = part.flightID != 0 ? part.flightID.ToString() : null;
            var parentId = part.parent != null && part.parent.flightID != 0
                ? part.parent.flightID.ToString()
                : null;

            var modulesStarted = System.Diagnostics.Stopwatch.GetTimestamp();
            var modules = new List<object?>();
            if (part.Modules != null)
            {
                foreach (var module in part.Modules)
                {
                    if (module != null)
                    {
                        // GetType().Name is the CLR class name (e.g.
                        // "ModuleEngines", "CModuleFuelLine"): exactly what
                        // VesselSchematic's classifyPart matches on, and guaranteed the
                        // class-name form (unlike PartModule.moduleName).
                        modules.Add(module.GetType().Name);
                    }
                }
            }

            var up = part.orgRot * Vector3.up;
            var forward = part.orgRot * Vector3.forward;
            SampleTiming.Add("topo.modules", System.Diagnostics.Stopwatch.GetTimestamp() - modulesStarted);
            var meshStarted = System.Diagnostics.Stopwatch.GetTimestamp();
            var variant = part.variants?.SelectedVariant?.Name;
            var partMeshes = new List<PartMesh>();
            var hasMesh = PartMeshBounds.TryMeasure(part, variant, out var meshCenter, out var meshSize, out var boundsPath, partMeshes);
            var shape = PartShapePoses.KeyOf(part, variant);
            var shapePoses = shape != null ? PartShapePoses.Of(part, shape, variant, partMeshes) : null;
            SampleTiming.Add("topo.mesh", System.Diagnostics.Stopwatch.GetTimestamp() - meshStarted);
            boundsPaths.Add(part.partInfo != null ? part.partInfo.name : part.name, boundsPath);

            var restStarted = System.Diagnostics.Stopwatch.GetTimestamp();
            var resources = BuildPartResources(part);
            SampleTiming.Add("topo.resources", System.Diagnostics.Stopwatch.GetTimestamp() - restStarted);
            restStarted = System.Diagnostics.Stopwatch.GetTimestamp();
            var moduleStates = BuildPartModuleStates(part);
            SampleTiming.Add("topo.moduleStates", System.Diagnostics.Stopwatch.GetTimestamp() - restStarted);
            restStarted = System.Diagnostics.Stopwatch.GetTimestamp();
            var actionBindings = BuildActionBindings(part);
            SampleTiming.Add("topo.actions", System.Diagnostics.Stopwatch.GetTimestamp() - restStarted);

            return new Dictionary<string, object?>
            {
                ["id"] = id,
                ["parentId"] = parentId,
                ["name"] = part.partInfo != null ? part.partInfo.name : part.name,
                ["title"] = GameWords.PartTitle(part.partInfo),
                ["position"] = Vec3Array(part.orgPos),
                ["up"] = Vec3Array(up),
                ["forward"] = Vec3Array(forward),
                ["bounds"] = new Dictionary<string, object?>
                {
                    ["size"] = Vec3Array(meshSize),
                    ["center"] = hasMesh ? Vec3Array(meshCenter) : null,
                },
                ["shape"] = shape,
                ["shapePoses"] = shapePoses,
                ["fairing"] = FairingShellRead.Live(part),
                ["dryMass"] = (double)part.mass,
                ["inverseStage"] = part.inverseStage,
                ["maxTemp"] = part.maxTemp,
                // -1 is the "no skin-thermal model" / "not yet simulated"
                // sentinel for both skinMaxTemp and temperature: carry it as
                // null, never a fabricated sub-zero-Kelvin reading.
                ["skinMaxTemp"] = part.skinMaxTemp > 0 ? part.skinMaxTemp : (double?)null,
                ["currentTemp"] = part.temperature >= 0 ? part.temperature : (double?)null,
                // Part leaves skinTemperature at 0 rather than -1 until physics
                // runs, and no real part sits at absolute zero, so 0 K is the
                // unsimulated reading here.
                ["skinTemp"] = part.skinTemperature > 0 ? part.skinTemperature : (double?)null,
                ["category"] = part.partInfo != null ? part.partInfo.category.ToString() : null,
                // The ordinal is what the client branches on; the name is its
                // display label. `PartCategories.none` is -1, a real value.
                ["categoryOrdinal"] = part.partInfo != null ? (int)part.partInfo.category : (int?)null,
                ["modules"] = modules,
                ["isRobotics"] = part.isRobotic(),
                ["isPowerRelated"] = IsPowerRelated(part),
                ["fuelLineTargetId"] = FuelLineTargetId(part),
                ["resources"] = resources,
                ["moduleStates"] = moduleStates,
                ["actionBindings"] = actionBindings,
                ["seats"] = KspCrewTransfer.SeatsWire(part),
            };
        }

        /// <summary>
        /// Per-action action-group bindings for the parts tree, one entry per
        /// action bound to at least one action group: the part's own actions,
        /// then each module's, in module order, each named by its module's class.
        /// <c>BaseAction.actionGroup</c> is a <see cref="KSPActionGroup"/> Flags
        /// bitmask; decode it to the named groups (Custom01..., SAS, Brakes, ...)
        /// + the action's <c>guiName</c>. Actions bound to no group are omitted.
        /// </summary>
        private static List<object?> BuildActionBindings(Part part)
        {
            var result = new List<object?>();
            AddActionBindings(result, part.Actions, null);
            if (part.Modules == null)
            {
                return result;
            }

            /* Nearly every action a player binds is a module's (a panel's extend, a light's toggle, a scanner's start), and none of them is in part.Actions. */
            foreach (PartModule module in part.Modules)
            {
                if (module == null)
                {
                    continue;
                }

                try
                {
                    AddActionBindings(result, module.Actions, module.moduleName);
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("action bindings of a part module unreadable, omitting them", ex);
                }
            }

            return result;
        }

        private static void AddActionBindings(List<object?> result, BaseActionList? actions, string? module)
        {
            if (actions == null)
            {
                return;
            }

            foreach (var action in actions)
            {
                if (action == null)
                {
                    continue;
                }

                if (SavedPartReads.BindingRow(action.guiName, module, action.actionGroup) is { } row)
                {
                    result.Add(row);
                }
            }
        }

        /// <summary>
        /// Per-part live resource storage + flow: the <c>vessel.parts</c>
        /// replacement for the legacy <c>r.resourceFor[flightId]</c> key.
        /// Every resource the part carries gets an amount/maxAmount row
        /// (storage, always present); a row with zero storage is still added
        /// when a module contributes flow for a resource the part doesn't
        /// itself store (e.g. an engine's own part rarely carries its own
        /// propellant): same "flow without storage" contract
        /// <c>PartResources</c>' SDK doc comment documents.
        ///
        /// <para><b>Production flow ("if cheap" only, matching
        /// <see cref="BuildPartsPower"/>'s own precedent):</b> solar panels
        /// (<c>ModuleDeployableSolarPanel.flowRate</c>/<c>chargeRate</c> →
        /// nominal), alternators (<c>ModuleAlternator.outputRate</c> while
        /// the engine or rotor has an output, no nominal), and engine
        /// propellant consumption (<c>Propellant.currentRequirement</c> over
        /// the physics step while the engine makes thrust, signed negative,
        /// no nominal).</para>
        ///
        /// <para><b>EC consumption</b>, which is what feeds PowerSystems'
        /// "Consumers" list: without it that list has only production rows to
        /// filter negatives out of, and finds none. Every
        /// <c>PartModule</c> carries a <c>resHandler</c>
        /// (<c>ModuleResourceHandler</c>) field: decompile of
        /// <c>UpdateModuleResourceInputs</c> shows
        /// <c>ModuleResource.currentRequest = rate * rateMultiplier *
        /// TimeWarp.fixedDeltaTime</c>, i.e. the live per-tick amount the
        /// module is currently drawing, in the same <c>resHandler</c> shape
        /// across every module that uses it, <see cref="EcInputRatePerSecond"/>
        /// is the one shared reader for that shape (prefer-the-generic-path
        /// over re-deriving the rate math per module type). It is deliberately
        /// not walked blindly across every module on the part though:
        /// <c>currentRequest</c> is a snapshot only refreshed by the owning
        /// module's own update call, and several of them skip that call
        /// entirely while inactive (e.g. <c>ModuleLight.FixedUpdate</c> jumps
        /// straight past <c>resHandler.UpdateModuleResourceInputs</c> when
        /// <c>isOn</c> is false), reading it unconditionally would report a
        /// switched-off light's last active draw forever. So each consumer
        /// below is still gated on its own "is this actually consuming right
        /// now" signal: a reaction wheel's own steering input (see
        /// <see cref="RunningFlow.ReactionWheel"/>), <c>ModuleLight.useResources &amp;&amp;
        /// isOn</c>, <c>ModuleDataTransmitter.IsBusy()</c>.
        /// <c>ModuleCommand.UpdateControlState()</c> is the one exception,
        /// decompile shows it runs unconditionally every flight FixedUpdate
        /// (hibernation only scales <c>rateMultiplier</c> down, never skips
        /// the call), so it needs no extra active-gate.
        /// <c>ModuleResourceConverter</c>/<c>ModuleResourceHarvester</c>
        /// (ISRU/drills) share a common ancestor, <c>BaseConverter</c>, whose
        /// EC entry (if any) lives in the public <c>inputList</c>, walked
        /// generically across every <c>BaseConverter</c> subclass rather than
        /// enumerating the concrete converter/harvester types by hand. Their
        /// live draw is approximated as <c>Ratio * EfficiencyBonus *
        /// lastTimeFactor</c> (all public fields on <c>BaseConverter</c>):
        /// this revises the "not cheaply derivable" call in
        /// <see cref="BuildPartsPower"/>'s doc comment for the EC-INPUT side
        /// specifically (production/output recipe simulation there is
        /// unaffected and still unwalked); <c>lastTimeFactor</c> is a
        /// decompile-inferred proxy for "fraction of the nominal rate the
        /// broker actually granted last tick" rather than a value KSP labels
        /// as such, so treat it as best-effort pending a live Deck
        /// cross-check against an active ISRU rig. Inactive converters still
        /// get a negative <c>nominalFlow</c> (from the config <c>Ratio</c>)
        /// so a stowed/idle drill shows up in PowerSystems' Idle section,
        /// same as an unfolded-but-shaded solar panel does today.</para>
        /// </summary>
        private static Dictionary<string, object?> BuildPartResources(Part part)
        {
            var result = new Dictionary<string, object?>();

            var resources = part.Resources;
            if (resources != null)
            {
                foreach (PartResource res in resources)
                {
                    if (res == null || string.IsNullOrEmpty(res.resourceName))
                    {
                        continue;
                    }

                    result[res.resourceName] = new Dictionary<string, object?>
                    {
                        ["amount"] = (double)res.amount,
                        ["maxAmount"] = (double)res.maxAmount,
                        ["flow"] = null,
                        ["nominalFlow"] = null,
                        ["transferable"] = KspResourceTransfers.IsTransferable(res),
                        ["flowMode"] = (int)res.flowMode,
                        ["locked"] = !res.flowState,
                    };
                }
            }

            if (part.Modules != null)
            {
                try
                {
                    var panels = part.Modules.GetModules<ModuleDeployableSolarPanel>();
                    if (panels != null && panels.Count > 0)
                    {
                        var source = SolarPanelOutputs.Of(part);
                        if (source != null)
                        {
                            ApplyResourceFlow(result, source.Resource, source.Rate, source.Nominal.HasValue ? (float?)source.Nominal.Value : null);
                        }
                        else
                        {
                            foreach (var panel in panels)
                            {
                                if (panel == null)
                                {
                                    continue;
                                }
                                var name = string.IsNullOrEmpty(panel.resourceName) ? "ElectricCharge" : panel.resourceName;
                                ApplyResourceFlow(result, name, SolarFlowNow(panel), panel.chargeRate);
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("vessel.parts resources solar read failed, skipping", ex);
                }

                try
                {
                    var alts = part.Modules.GetModules<ModuleAlternator>();
                    if (alts != null)
                    {
                        foreach (var alt in alts)
                        {
                            if (alt == null)
                            {
                                continue;
                            }
                            ApplyResourceFlow(result, "ElectricCharge", AlternatorOutputNow(alt), null);
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("vessel.parts resources alternator read failed, skipping", ex);
                }

                try
                {
                    var engines = part.Modules.GetModules<ModuleEngines>();
                    if (engines != null)
                    {
                        foreach (var engine in engines)
                        {
                            if (engine == null || engine.propellants == null)
                            {
                                continue;
                            }
                            foreach (var propellant in engine.propellants)
                            {
                                if (propellant == null || string.IsNullOrEmpty(propellant.name))
                                {
                                    continue;
                                }
                                var use = RunningFlow.Propellant(
                                    propellant.currentRequirement,
                                    engine.EngineIgnited,
                                    engine.flameout,
                                    engine.finalThrust,
                                    TimeWarp.fixedDeltaTime);
                                ApplyResourceFlow(result, propellant.name, -use, null);
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("vessel.parts resources engine read failed, skipping", ex);
                }

                try
                {
                    var wheels = part.Modules.GetModules<ModuleReactionWheel>();
                    if (wheels != null)
                    {
                        foreach (var wheel in wheels)
                        {
                            if (wheel == null)
                            {
                                continue;
                            }
                            var draw = RunningFlow.ReactionWheel(
                                EcInputRatePerSecond(wheel.resHandler),
                                wheel.moduleIsEnabled && wheel.State == ModuleReactionWheel.WheelState.Active,
                                wheel.actuatorModeCycle == (int)VesselActuatorMode.SAS,
                                part.vessel != null && part.vessel.Autopilot != null && part.vessel.Autopilot.Enabled,
                                wheel.inputSum);
                            if (draw > 0)
                            {
                                ApplyResourceFlow(result, "ElectricCharge", -draw, null);
                                NoteTurningDraw(result, draw);
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("vessel.parts resources reaction wheel read failed, skipping", ex);
                }

                try
                {
                    var lights = part.Modules.GetModules<ModuleLight>();
                    if (lights != null)
                    {
                        foreach (var light in lights)
                        {
                            // useResources && isOn mirrors the exact gate
                            // ModuleLight.FixedUpdate uses before it touches
                            // resHandler - see BuildPartResources' doc comment.
                            if (light == null || !light.useResources || !light.isOn)
                            {
                                continue;
                            }
                            var draw = EcInputRatePerSecond(light.resHandler);
                            if (draw > 0)
                            {
                                ApplyResourceFlow(result, "ElectricCharge", -draw, null);
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("vessel.parts resources light read failed, skipping", ex);
                }

                try
                {
                    var commands = part.Modules.GetModules<ModuleCommand>();
                    if (commands != null)
                    {
                        foreach (var command in commands)
                        {
                            // No extra active-gate: UpdateControlState() runs
                            // unconditionally every flight FixedUpdate -
                            // hibernation only scales the rate down via
                            // hibernationMultiplier, it never skips the
                            // resHandler update.
                            if (command == null)
                            {
                                continue;
                            }
                            var draw = EcInputRatePerSecond(command.resHandler);
                            if (draw > 0)
                            {
                                ApplyResourceFlow(result, "ElectricCharge", -draw, null);
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("vessel.parts resources command read failed, skipping", ex);
                }

                try
                {
                    var transmitters = part.Modules.GetModules<ModuleDataTransmitter>();
                    if (transmitters != null)
                    {
                        foreach (var transmitter in transmitters)
                        {
                            // IsBusy() is the public equivalent of the
                            // protected "busy" flag the transmit coroutine
                            // sets while it's actually charging its
                            // capacitor off resHandler each tick - see
                            // BuildPartResources' doc comment.
                            if (transmitter == null || !transmitter.IsBusy())
                            {
                                continue;
                            }
                            var draw = EcInputRatePerSecond(transmitter.resHandler);
                            if (draw > 0)
                            {
                                ApplyResourceFlow(result, "ElectricCharge", -draw, null);
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("vessel.parts resources transmitter read failed, skipping", ex);
                }

                try
                {
                    // BaseConverter is the shared ancestor of
                    // ModuleResourceConverter AND ModuleResourceHarvester
                    // (BaseDrill -> BaseConverter) - walked generically here
                    // rather than enumerating both concrete types, and picks
                    // up any other BaseConverter subclass with an EC input
                    // for free.
                    var converters = part.Modules.GetModules<BaseConverter>();
                    if (converters != null)
                    {
                        foreach (var converter in converters)
                        {
                            if (converter == null || converter.inputList == null)
                            {
                                continue;
                            }
                            if (converter.IsActivated)
                            {
                                MarkUnratedProcess(result, converter);
                            }
                            foreach (var input in converter.inputList)
                            {
                                if (input.ResourceName != "ElectricCharge")
                                {
                                    continue;
                                }
                                var nominal = (float)input.Ratio;
                                // See BuildPartResources' doc comment: this
                                // revises the "not cheaply derivable" call for
                                // the EC-INPUT side specifically.
                                var live = converter.IsActivated
                                    ? input.Ratio * converter.EfficiencyBonus * converter.lastTimeFactor
                                    : 0.0;
                                ApplyResourceFlow(result, "ElectricCharge", -live, -nominal);
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("vessel.parts resources converter read failed, skipping", ex);
                }

                try
                {
                    var generators = part.Modules.GetModules<ModuleGenerator>();
                    if (generators != null)
                    {
                        foreach (var generator in generators)
                        {
                            if (generator == null || !(generator.generatorIsActive || generator.isAlwaysActive) || generator.resHandler == null)
                            {
                                continue;
                            }
                            foreach (var input in generator.resHandler.inputResources)
                            {
                                MarkUnratedProcess(result, input?.name);
                            }
                            foreach (var output in generator.resHandler.outputResources)
                            {
                                MarkUnratedProcess(result, output?.name);
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("vessel.parts resources generator read failed, skipping", ex);
                }
            }

            // nominalFlow is only meaningful when it disagrees with the live
            // flow (PartResources' SDK doc contract: "Omitted ... when
            // nominal equals flow").
            foreach (var row in result.Values)
            {
                if (row is not Dictionary<string, object?> dict)
                {
                    continue;
                }
                if (dict["flow"] is double flow && dict["nominalFlow"] is double nominal && Math.Abs(flow - nominal) < 1e-9)
                {
                    dict["nominalFlow"] = null;
                }
                // A row a module did give a rate for is not unrated, whatever else on the part runs.
                var rated = (dict["flow"] is double flowRate && flowRate != 0)
                    || (dict["nominalFlow"] is double nominalRate && nominalRate != 0);
                if (rated)
                {
                    dict.Remove("unratedProcess");
                }
            }

            return result;
        }

        /// <summary>
        /// Marks every resource a running converter draws or yields, other than the
        /// electric charge input it is given a rate for, and a drill's harvest.
        /// </summary>
        private static void MarkUnratedProcess(Dictionary<string, object?> result, BaseConverter converter)
        {
            foreach (var input in converter.inputList)
            {
                if (input.ResourceName != "ElectricCharge")
                {
                    MarkUnratedProcess(result, input.ResourceName);
                }
            }
            if (converter.outputList != null)
            {
                foreach (var output in converter.outputList)
                {
                    MarkUnratedProcess(result, output.ResourceName);
                }
            }
            if (converter is ModuleResourceHarvester harvester)
            {
                MarkUnratedProcess(result, harvester.ResourceName);
            }
        }

        /// <summary>Marks <paramref name="resourceName"/>'s row as moved by a process with no readable rate.</summary>
        private static void MarkUnratedProcess(Dictionary<string, object?> result, string? resourceName)
        {
            if (string.IsNullOrEmpty(resourceName))
            {
                return;
            }
            if (!result.TryGetValue(resourceName!, out var existing) || existing is not Dictionary<string, object?> row)
            {
                row = new Dictionary<string, object?>
                {
                    ["amount"] = 0.0,
                    ["maxAmount"] = 0.0,
                    ["flow"] = null,
                    ["nominalFlow"] = null,
                };
                result[resourceName!] = row;
            }
            row["unratedProcess"] = true;
        }

        /// <summary>Adds a wheel's draw to the share of the part's charge row that is only for turning the craft.</summary>
        private static void NoteTurningDraw(Dictionary<string, object?> result, double draw)
        {
            if (result.TryGetValue("ElectricCharge", out var existing) && existing is Dictionary<string, object?> row)
            {
                row.TryGetValue(VesselPartsHold.TurningDrawKey, out var before);
                row[VesselPartsHold.TurningDrawKey] = (before as double? ?? 0.0) + draw;
            }
        }

        private static void ApplyResourceFlow(Dictionary<string, object?> result, string resourceName, double flow, float? nominalFlow)
        {
            if (!result.TryGetValue(resourceName, out var existing) || existing is not Dictionary<string, object?> row)
            {
                row = new Dictionary<string, object?>
                {
                    ["amount"] = 0.0,
                    ["maxAmount"] = 0.0,
                    ["flow"] = null,
                    ["nominalFlow"] = null,
                };
                result[resourceName] = row;
            }

            var priorFlow = row["flow"] as double? ?? 0.0;
            row["flow"] = priorFlow + flow;

            if (nominalFlow.HasValue)
            {
                var priorNominal = row["nominalFlow"] as double? ?? 0.0;
                row["nominalFlow"] = priorNominal + nominalFlow.Value;
            }
        }

        /// <summary>
        /// An alternator's output now, in units a second: the game's own output figure while the
        /// engine or rotor it rides on has an output above zero, and zero otherwise.
        /// </summary>
        private static double AlternatorOutputNow(ModuleAlternator alt)
        {
            /* The game writes outputRate only on a step where the output is above zero, so after a burn it still holds that burn's figure. It takes the output from the part's rotor in rotor mode and from its engine otherwise, and keeps both to itself, so they are found here the way it finds them. */
            var part = alt.part;
            if (part == null)
            {
                return 0.0;
            }

            if (alt.roboticRotorMode)
            {
                var rotor = part.FindModuleImplementing<Expansions.Serenity.ModuleRoboticServoRotor>();
                return RunningFlow.Alternator(alt.outputRate, rotor != null ? rotor.normalizedOutput : 0f);
            }

            var engine = part.Modules.FindEngineNearby(alt.engineName, alt.engineIndex, alt.preferMultiMode);
            return RunningFlow.Alternator(alt.outputRate, engine != null ? engine.normalizedOutput : 0f);
        }

        /// <summary>
        /// Sums the ElectricCharge row(s) of a <c>PartModule.resHandler</c>'s
        /// <c>inputResources</c> and converts KSP's per-FixedUpdate-tick
        /// amount into a per-second rate. Decompile of
        /// <c>ModuleResourceHandler.UpdateModuleResourceInputs</c> shows
        /// <c>ModuleResource.currentRequest = rate * rateMultiplier *
        /// TimeWarp.fixedDeltaTime</c> (an amount for that tick, not a rate)
        /// so dividing back out by <c>fixedDeltaTime</c> is what makes this
        /// comparable to every other flow row <see cref="BuildPartResources"/>
        /// emits. Every <c>PartModule</c> has a <c>resHandler</c> (it's a base
        /// -class field, default-empty), so this one reader is shared by
        /// every resHandler-driven consumer in <see cref="BuildPartResources"/>
        /// instead of re-deriving the same division per module type; see
        /// that method's doc comment for why callers must still gate on the
        /// owning module's own "active right now" signal before calling this
        /// (the field is a stale snapshot when the module skipped its own
        /// update this tick, e.g. an <c>isOn == false</c> light).
        /// </summary>
        /// <summary>Each solar panel's output over the physics ticks since the last sample, fed by <see cref="NotePhysicsTick"/>.</summary>
        private static readonly TickMean<ModuleDeployableSolarPanel> SolarFlow = new TickMean<ModuleDeployableSolarPanel>();

        /// <summary>
        /// A solar panel's output in units a second, as the mean over the physics ticks since the
        /// last sample, or its last tick's figure where no tick was noted.
        /// </summary>
        private static double SolarFlowNow(ModuleDeployableSolarPanel panel)
        {
            /* The game's flowRate is one tick's figure, and it is zero on any tick the panel's sun line raycast fails, which the craft's own parts can cause on one tick in four while the panel charges on the rest. */
            return SolarFlow.MeanOr(panel, panel.flowRate);
        }

        /* The panels of each loaded craft that is not the flown one, as its parts were last read: finding them again every physics tick would walk every part of every craft. */
        private static readonly Dictionary<Guid, List<ModuleDeployableSolarPanel>> OtherCraftPanels = new Dictionary<Guid, List<ModuleDeployableSolarPanel>>();

        /// <summary>Has every physics tick note the output of the solar panels now on <paramref name="vessel"/>, a loaded craft that is not the flown one.</summary>
        internal static void WatchPanels(Vessel vessel) =>
            OtherCraftPanels[vessel.id] = vessel.FindPartModulesImplementing<ModuleDeployableSolarPanel>();

        /// <summary>Stops noting the solar panels of the craft <paramref name="vesselId"/>.</summary>
        internal static void ForgetPanels(Guid vesselId) => OtherCraftPanels.Remove(vesselId);

        private static void NoteOtherCraftPanels(Vessel? flown, float step)
        {
            foreach (var craft in OtherCraftPanels)
            {
                foreach (var panel in craft.Value)
                {
                    // The flown craft's own walk notes its panels, and one that docked with it is part of it now.
                    if (panel != null && panel.vessel != flown)
                    {
                        SolarFlow.Note(panel, panel.flowRate, step);
                    }
                }
            }
        }

        /// <summary>Notes this physics tick's output of every solar panel on the active vessel and on each craft of <see cref="WatchPanels"/>. Called once per FixedUpdate.</summary>
        public void NotePhysicsTick()
        {
            if (!HighLogic.LoadedSceneIsFlight)
            {
                return;
            }

            var vessel = ActiveVesselScope.Current;
            try
            {
                NoteOtherCraftPanels(vessel, TimeWarp.fixedDeltaTime);
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("solar output tick read of another craft failed, skipping", ex);
            }
            if (vessel == null || vessel.parts == null)
            {
                return;
            }

            try
            {
                var step = TimeWarp.fixedDeltaTime;
                foreach (var part in vessel.parts)
                {
                    var panels = part != null && part.Modules != null ? part.Modules.GetModules<ModuleDeployableSolarPanel>() : null;
                    if (panels == null)
                    {
                        continue;
                    }

                    foreach (var panel in panels)
                    {
                        if (panel != null)
                        {
                            SolarFlow.Note(panel, panel.flowRate, step);
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("solar output tick read failed, skipping", ex);
            }
        }

        private static double EcInputRatePerSecond(ModuleResourceHandler? handler)
        {
            if (handler?.inputResources == null)
            {
                return 0.0;
            }

            var total = 0.0;
            foreach (var res in handler.inputResources)
            {
                if (res != null && res.name == "ElectricCharge")
                {
                    total += res.currentRequest;
                }
            }

            var dt = TimeWarp.fixedDeltaTime;
            return dt > 0 ? total / dt : 0.0;
        }

        /// <summary>
        /// Per-part module behavioural state: the <c>vessel.parts</c>
        /// replacement for the legacy <c>v.partState[flightId]</c> key.
        /// Covers the module types whose deploy/activation state is a
        /// single decompile-verified public field: solar panels / radiators
        /// / antennas (shared <see cref="ModuleDeployablePart.DeployState"/>),
        /// parachutes (stock <see cref="ModuleParachute.deploymentStates"/> plus
        /// RO's <c>RealChuteModule</c> per-canopy <c>depState</c>, read
        /// reflectively since that mod subclasses <c>PartModule</c> not
        /// <c>ModuleParachute</c>),
        /// engines (<see cref="ModuleEngines.EngineIgnited"/>/<c>flameout</c>),
        /// drills (<see cref="ModuleResourceHarvester"/>'s inherited
        /// <c>BaseConverter.IsActivated</c>), and landing gear
        /// (<c>ModuleWheels.ModuleWheelDeployment.stateString</c>, the wheel
        /// FSM's own state name), and cargo bays (<see cref="MapCargoBayState"/>:
        /// <c>ModuleCargoBay</c> has no state field of its own, it points at
        /// the <c>IScalarModule</c> that animates its doors, so the state is
        /// that module's position against the bay's <c>closedPosition</c>).
        /// </summary>
        private static List<object?> BuildPartModuleStates(Part part)
        {
            var result = new List<object?>();
            if (part.Modules == null)
            {
                return result;
            }

            try
            {
                var panels = part.Modules.GetModules<ModuleDeployableSolarPanel>();
                if (panels != null)
                {
                    foreach (var panel in panels)
                    {
                        if (panel == null)
                        {
                            continue;
                        }
                        var tracking = panel.isTracking && panel.deployState == ModuleDeployablePart.DeployState.EXTENDED;
                        result.Add(PartModuleStates.Row("solarPanel", PartModuleStates.Deploy(panel.deployState), tracking: tracking));
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("vessel.parts moduleStates solar read failed, skipping", ex);
            }

            try
            {
                var radiators = part.Modules.GetModules<ModuleDeployableRadiator>();
                if (radiators != null)
                {
                    foreach (var radiator in radiators)
                    {
                        if (radiator == null)
                        {
                            continue;
                        }
                        result.Add(PartModuleStates.Row("radiator", PartModuleStates.Deploy(radiator.deployState)));
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("vessel.parts moduleStates radiator read failed, skipping", ex);
            }

            try
            {
                var antennas = part.Modules.GetModules<ModuleDeployableAntenna>();
                if (antennas != null)
                {
                    foreach (var antenna in antennas)
                    {
                        if (antenna == null)
                        {
                            continue;
                        }
                        result.Add(PartModuleStates.Row("antenna", PartModuleStates.Deploy(antenna.deployState)));
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("vessel.parts moduleStates antenna read failed, skipping", ex);
            }

            try
            {
                var chutes = part.Modules.GetModules<ModuleParachute>();
                if (chutes != null)
                {
                    foreach (var chute in chutes)
                    {
                        if (chute == null)
                        {
                            continue;
                        }
                        result.Add(PartModuleStates.Row("parachute", PartModuleStates.Parachute(chute.deploymentState)));
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("vessel.parts moduleStates parachute read failed, skipping", ex);
            }

            try
            {
                // RealChute (the parachute mod every RO capsule/booster recovery
                // chute uses) subclasses PartModule, NOT ModuleParachute, so the
                // stock reader above misses it entirely: under RO the parachute
                // state would always be empty. Read RealChuteModule's per-canopy
                // deploy state reflectively; RealChute.dll ships only in an RO
                // install so it is never referenced at compile time (same
                // by-name reflection pattern as ModuleGroundExperiment above).
                // Verified public surface (RealChute 1.4): RealChuteModule.armed
                // (bool field), RealChuteModule.parachutes (List<Parachute>);
                // Parachute.depState (string field = DeploymentStates enum name:
                // NONE / STOWED / LOWDEPLOYED / PREDEPLOYED / DEPLOYED / CUT).
                // Emitted through the same "parachute" ModuleStateEntry shape as
                // the stock reader so the client widget consumes both uniformly.
                foreach (var module in part.Modules)
                {
                    if (module == null || module.GetType().Name != "RealChuteModule")
                    {
                        continue;
                    }

                    var rcType = module.GetType();
                    var armed = ReflectBool(rcType, module, "armed");
                    if (ReflectMemberValue(rcType, module, "parachutes") is System.Collections.IEnumerable canopies)
                    {
                        foreach (var canopy in canopies)
                        {
                            if (canopy == null)
                            {
                                continue;
                            }
                            var depState = ReflectString(canopy.GetType(), canopy, "depState");
                            result.Add(PartModuleStates.Row("parachute", MapRealChuteState(depState, armed)));
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("vessel.parts moduleStates RealChute read failed, skipping", ex);
            }

            try
            {
                var engines = part.Modules.GetModules<ModuleEngines>();
                if (engines != null)
                {
                    foreach (var engine in engines)
                    {
                        if (engine == null)
                        {
                            continue;
                        }
                        result.Add(PartModuleStates.Row(
                            "engine",
                            engine.EngineIgnited ? "active" : "inactive",
                            flameout: engine.flameout ? (bool?)true : null));
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("vessel.parts moduleStates engine read failed, skipping", ex);
            }

            try
            {
                var harvesters = part.Modules.GetModules<ModuleResourceHarvester>();
                if (harvesters != null)
                {
                    foreach (var harvester in harvesters)
                    {
                        if (harvester == null)
                        {
                            continue;
                        }
                        result.Add(PartModuleStates.Row("drill", harvester.IsActivated ? "active" : "inactive"));
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("vessel.parts moduleStates drill read failed, skipping", ex);
            }

            try
            {
                var gear = part.Modules.GetModules<ModuleWheelDeployment>();
                if (gear != null)
                {
                    foreach (var g in gear)
                    {
                        if (g == null)
                        {
                            continue;
                        }
                        result.Add(PartModuleStates.Row("landingGear", PartModuleStates.LandingGear(g.stateString)));
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("vessel.parts moduleStates landing gear read failed, skipping", ex);
            }

            List<ModuleCargoBay>? bays = null;
            try
            {
                bays = part.Modules.GetModules<ModuleCargoBay>();
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("vessel.parts moduleStates cargo bay lookup failed, skipping", ex);
            }

            if (bays != null)
            {
                foreach (var bay in bays)
                {
                    if (bay == null)
                    {
                        continue;
                    }

                    // One bay that throws must not drop the states of the part's other bays.
                    try
                    {
                        var bayState = MapCargoBayState(part, bay);
                        if (bayState != null)
                        {
                            result.Add(PartModuleStates.Row("cargoBay", bayState));
                        }
                    }
                    catch (Exception ex)
                    {
                        GonogoLog.WarnLimited("vessel.parts moduleStates cargo bay read failed, skipping", ex);
                    }
                }
            }

            return result;
        }

        /// <summary>
        /// A cargo bay's doors from the position of the <c>IScalarModule</c> its
        /// <c>DeployModuleIndex</c> names, against <c>closedPosition</c>: at it the
        /// bay is "retracted" (closed), at the opposite end "extended" (open). While
        /// the doors move, a <c>ModuleAnimateGeneric</c> says which way: its
        /// <c>animSwitch</c> is true when the toggle last sent it back to its start
        /// pose, which is the closed pose when <c>closedPosition</c> is 0. A module
        /// that is not a <c>ModuleAnimateGeneric</c> gives no direction, and a
        /// position between the two ends with nothing moving is "unknown". Null when
        /// the deploy index names no <c>IScalarModule</c>. A procedural fairing's
        /// bay names its fairing module, which reads 0 while the shell stands in
        /// flight and 1 once it is jettisoned, so its bay is "retracted" until the
        /// shell goes and "extended" after.
        /// </summary>
        private static string? MapCargoBayState(Part part, ModuleCargoBay bay)
        {
            var scalar = part.Modules.GetModule(bay.DeployModuleIndex) as IScalarModule;
            if (scalar == null)
            {
                return null;
            }

            return PartModuleStates.CargoBay(scalar.IsMoving(), (scalar as ModuleAnimateGeneric)?.animSwitch, scalar.GetScalar, bay.closedPosition);
        }

        /// <summary>
        /// Maps a RealChute per-canopy <c>Parachute.depState</c> (the
        /// <c>DeploymentStates</c> enum name, read reflectively as a string)
        /// onto the same vocabulary <see cref="PartModuleStates.Parachute"/> uses for the
        /// stock <c>ModuleParachute</c>, so the client widget treats RO
        /// RealChute canopies and stock chutes identically. RealChute's enum:
        /// none / stowed / lowdeployed / predeployed / deployed / cut. A stowed
        /// canopy whose module is <paramref name="armed"/> is reported "armed"
        /// (deploy triggered, waiting on the pressure/altitude condition),
        /// mirroring stock active -> "armed"; the pre/low/full deployed stages
        /// all collapse to "extended" like stock SEMIDEPLOYED/DEPLOYED.
        /// </summary>
        private static string MapRealChuteState(string? depState, bool? armed)
        {
            switch (depState)
            {
                case "STOWED":
                    return armed == null ? "unknown" : armed.Value ? "armed" : "stowed";
                case "LOWDEPLOYED":
                case "PREDEPLOYED":
                case "DEPLOYED":
                    return "extended";
                case "CUT":
                    return "broken";
                default:
                    // NONE (uninitialised) or an unrecognised/renamed value.
                    return "unknown";
            }
        }

        /// <summary>
        /// The stage-ΔV capture: reads KSP's stock
        /// <c>VesselDeltaV</c> stage simulation (the same numbers the in-game
        /// ΔV app shows; atmosphere/ISP/crossfeed/staging all handled by the
        /// game, so this never hand-rolls the rocket equation) into the raw
        /// <c>deltaV</c> group <see cref="Sitrep.Host.StageDeltaVViewProvider"/>
        /// maps to the <c>dv.stages</c>/<c>dv.summary</c> channels.
        ///
        /// <para>Uses <c>OperatingStageInfo</c>, the stages that actually have
        /// ΔV: not the raw stage list, matching what the in-game app shows.
        /// The per-stage dv/twr/thrust/mass fields are <c>float</c> on
        /// <c>DeltaVStageInfo</c> and are widened to <c>double</c> here (no
        /// precision concern); the <c>Total*</c> rollups are already
        /// <c>double</c>.</para>
        ///
        /// <para><b>Readiness.</b> When the stock sim is not yet ready it is
        /// asked to calculate once per craft (<c>SetCalcsDirty</c>) so a later
        /// sample reads a clean result, and the group is omitted this tick
        /// (return null) rather than block <c>Sample()</c> on it, the
        /// <c>TryBuildGroup</c> + null-return pattern carries "not ready yet"
        /// straight through to the provider as a null payload. A sim that is
        /// switched off is left off and the group omitted: the switch is the
        /// player's ΔV setting or a mod that replaces the calculation, and
        /// turning it back on overrides either.</para>
        ///
        /// <para>Only the flown vessel is simulated: see
        /// <see cref="Sitrep.Host.FlownStageFigures"/> for what any other craft
        /// reads.</para>
        /// </summary>
        /// <summary>The craft whose stock ΔV sim was last asked to calculate and has not answered yet.</summary>
        private static Guid _deltaVAskedFor;

        private static readonly PausedStageWatch PausedStages = new PausedStageWatch();

        private static readonly FlownStageFigures FlownFigures = new FlownStageFigures();

        /// <summary>Drops the stage figures of every craft read later than <paramref name="ut"/>. Callable from any thread.</summary>
        internal static void DropStageFiguresReadAfter(double ut) => FlownFigures.DropReadAfter(ut);

        private static Dictionary<string, object?>? StageFigures(Vessel vessel, double ut) =>
            FlownFigures.Read(vessel.id.ToString(), vessel == ActiveVesselScope.Focused, ut, () => StagingFactsReader.Of(vessel), () => SimulatedStages(vessel), () => StagingFactsReader.Proof(vessel));

        /// <summary>The first stage figures of a craft, for each earlier reading they were already true at, handed over once.</summary>
        internal static IReadOnlyList<ProvedFigures> TakeProvedStageFigures() => FlownFigures.TakeProved();

        /// <summary>The stage figures <paramref name="vessel"/> was last flown with, while they still hold, without reading its simulation.</summary>
        internal static Dictionary<string, object?>? LastFlownStageFigures(Vessel vessel, double ut) =>
            FlownFigures.Read(vessel.id.ToString(), false, ut, () => StagingFactsReader.Of(vessel), () => null);

        private static StageSimulation? SimulatedStages(Vessel vessel)
        {
            var figures = BuildDeltaV(vessel);
            return figures == null
                ? null
                : new StageSimulation(figures, StagingFactsReader.Propellants(vessel), StageResources.PartsByStage(vessel.VesselDeltaV.OperatingStageInfo));
        }

        private static Dictionary<string, object?>? BuildDeltaV(Vessel vessel)
        {
            var dv = vessel.VesselDeltaV;
            if (dv == null)
            {
                return null;
            }

            if (PausedStages.ShouldRecalculate(vessel.id.ToString(), vessel.currentStage, FlightDriver.Pause) && dv.DoStockSimulation)
            {
                dv.SetCalcsDirty(true);
            }

            if (!dv.IsReady)
            {
                if (dv.DoStockSimulation && vessel.id != _deltaVAskedFor)
                {
                    dv.SetCalcsDirty(false);
                    _deltaVAskedFor = vessel.id;
                }
                return null;
            }
            _deltaVAskedFor = Guid.Empty;

            return StageFigureRows.Group(dv);
        }

        private static double[] Vec3Array(Vector3 v) => new double[] { v.x, v.y, v.z };

        /// <summary>
        /// True when the part carries a solar panel, an engine alternator, an
        /// EC-producing resource converter, or its own ElectricCharge storage,
        /// the same producers <see cref="BuildPartsPower"/> enumerates, folded
        /// into a single per-part flag so the topology channel can flag power
        /// nodes without a cross-channel join.
        /// </summary>
        private static bool IsPowerRelated(Part part)
        {
            if (MakesPower(part))
            {
                return true;
            }

            var resources = part.Resources;
            if (resources != null && resources.Contains("ElectricCharge"))
            {
                var ec = resources["ElectricCharge"];
                if (ec != null && ec.maxAmount > 0)
                {
                    return true;
                }
            }

            return false;
        }

        /// <summary>Whether a module of the part makes ElectricCharge. A prefab answers for every copy of it.</summary>
        internal static bool MakesPower(Part part)
        {
            if (part.Modules != null)
            {
                var panels = part.Modules.GetModules<ModuleDeployableSolarPanel>();
                if (panels != null && panels.Count > 0)
                {
                    return true;
                }

                var alts = part.Modules.GetModules<ModuleAlternator>();
                if (alts != null && alts.Count > 0)
                {
                    return true;
                }

                var converters = part.Modules.GetModules<ModuleResourceConverter>();
                if (converters != null)
                {
                    foreach (var converter in converters)
                    {
                        var outputs = converter != null ? converter.outputList : null;
                        if (outputs != null)
                        {
                            foreach (var output in outputs)
                            {
                                if (output.ResourceName == "ElectricCharge")
                                {
                                    return true;
                                }
                            }
                        }
                    }
                }
            }

            return false;
        }

        /// <summary>
        /// The stringified flightID of the part a fuel line feeds, or null when
        /// this isn't a fuel-line part. A fuel line is a <see cref="CompoundPart"/>
        /// (its <c>target</c> is the fed part) carrying a
        /// <c>CModuleFuelLine</c> module: gate on the module so struts (also
        /// CompoundParts) don't report a fuel-flow target.
        /// </summary>
        private static string? FuelLineTargetId(Part part, bool editor = false)
        {
            if (!(part is CompoundPart compound) || compound.target == null)
            {
                return null;
            }

            if (part.Modules == null)
            {
                return null;
            }

            var fuelLines = part.Modules.GetModules<CompoundParts.CModuleFuelLine>();
            if (fuelLines == null || fuelLines.Count == 0)
            {
                return null;
            }

            if (editor)
            {
                return compound.target.persistentId.ToString(System.Globalization.CultureInfo.InvariantCulture);
            }

            return compound.target.flightID != 0 ? compound.target.flightID.ToString() : null;
        }


        private void OnGameSceneLoadRequested(GameScenes scene)
        {
            VesselListWatch.Shared.SceneLoadRequested();
            KspLinkSettle.Mark();
            Emit("scene-load", new Dictionary<string, object?> { ["scene"] = scene.ToString() });
        }

        private void OnFlightReady()
        {
            KspLinkSettle.Mark();
            Emit("flight-ready", new Dictionary<string, object?>());
        }

        private readonly Breakaways _breakaways = new Breakaways();

        private void OnCameApart(Vessel from, Vessel craft)
        {
            if (from != null && craft != null)
            {
                _breakaways.CameApart(from.id.ToString(), craft.id.ToString(), Time.frameCount);
            }
        }

        private void OnVesselChange(Vessel vessel)
        {
            if (vessel != null)
            {
                _breakaways.MovedTo(vessel.id.ToString(), Time.frameCount);
            }

            Emit("vessel-change", new Dictionary<string, object?>
            {
                ["vesselId"] = vessel != null ? vessel.id.ToString() : null,
                ["vesselName"] = vessel != null ? GameWords.VesselName(vessel) : null,
            });
        }

        private void OnGameStateLoad(ConfigNode node)
        {
            // Fired for both a fresh load and a quickload (F9) - the recorder
            // doesn't need to (and can't cheaply) distinguish the two; the
            // replay side treats every "game-state-load" as a timeline
            // rewind point.
            Emit("game-state-load", new Dictionary<string, object?>());
        }

        private void Emit(string kind, Dictionary<string, object?> args)
        {
            try
            {
                Lifecycle.Invoke(new KspLifecycleEvent { Ut = NowUt(), Kind = kind, Args = args });
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("Lifecycle handler for \"" + kind + "\" threw", ex);
            }
        }
    }
}
