using System;
using System.IO;
using Gonogo.KSP.CommandCentres;
using Gonogo.KSP.SilenceTracking;
using Sitrep.Host;
using Sitrep.Host.Comms;
using Sitrep.Host.Crew;
using Sitrep.Host.Maneuver;
using Sitrep.Host.ActionGroups;
using Sitrep.Host.Propagation;
using Sitrep.Host.Settings;
using UnityEngine;
using Sitrep.Contract;

namespace Gonogo.KSP
{
    /// <summary>
    /// The mod's entry point. <c>KSPAddon.Startup.Instantly</c> +
    /// <c>once: true</c> loads this exactly once, at the earliest possible
    /// point (before the main menu), and it survives every subsequent scene
    /// change via <see cref="DontDestroyOnLoad"/> - so the WS server and the
    /// recorder run continuously across main-menu -&gt; load save -&gt;
    /// flight -&gt; scene-flips -&gt; quickload -&gt; quit, exactly the
    /// session run.md asks the user to capture.
    ///
    /// Threading: KSP is touched only from here and from
    /// <see cref="KspHost"/>'s GameEvents callbacks - both main-thread. Once
    /// <see cref="FixedUpdate"/> samples the game, it hands the raw
    /// <see cref="KspSnapshot"/> straight to <see cref="ChannelEngine.Tick"/>,
    /// which only touches primitives/registered mapper delegates and an
    /// explicit job queue on its side too - the per-channel mapping/Courier/
    /// serialization/socket work all happens off the main thread, per
    /// <see cref="ChannelEngine"/>'s doc comment.
    /// </summary>
    [KSPAddon(KSPAddon.Startup.Instantly, once: true)]
    public sealed class GonogoAddon : MonoBehaviour
    {
        // The bind host and port are hard-coded; a settings surface (in-game GUI
        // or a PluginData config file) would let the user change them without
        // a rebuild.
        //
        // Binds all interfaces (0.0.0.0) so a client on another LAN device can
        // reach it at ws://<this-machine-LAN-IP>:8090, which is the primary
        // topology: the browser runs on a different machine from KSP.
        //
        // This socket is NOT read-only. The
        // stream that carries telemetry also accepts every declared command,
        // and there is no TLS and no authentication. A web page from outside the
        // player's network is refused (see HandshakeRules), but any program that
        // can reach this port can fly the player's ship, so it belongs on a
        // network the player trusts or behind a tunnel they control, and must
        // never be forwarded to the internet. docs/KSP-SETUP.md says the same to players; a remote pilot
        // joins through the host's share code instead of this port.
        private const string BindUri = "ws://0.0.0.0:8090";

        // How often, in real (wall-clock) seconds, the recording's progress is
        // logged. The file itself is appended to by the recorder's writer thread
        // about once a second, so a crash loses only that last second, and a
        // serialization fault shows in KSP.log within a minute rather than at quit.
        private const double FlushIntervalSeconds = 60.0;

        /// <summary>The dev-capture recorder's opt-in row in the settings document.</summary>
        private const string RecordingEnabledRow = "RECORDING/enabled";
        private const string SampleTimingRow = "SAMPLE_TIMING/enabled";

        /// <summary>
        /// M3 R3's shared id registry, hoisted to a mod-wide static so the
        /// discovery-required parameterless <c>VesselUplink()</c> constructor
        /// (see its own doc comment) can build a <see cref="KspVesselActuator"/>
        /// against the same instance <see cref="KspHost"/> stamps
        /// <c>vessel.maneuver</c> node ids from, without <see cref="UplinkDiscovery"/>
        /// needing any KSP-specific constructor-argument-resolution mechanism.
        /// Set once, here, before discovery runs; never reassigned afterward.
        /// </summary>
        internal static ReferenceIdRegistry<ManeuverNode> SharedManeuverNodeIdRegistry { get; } = new ReferenceIdRegistry<ManeuverNode>();

        private KspHost? _host;
        private Recorder? _recorder;

        // Dev-capture recorder gate. OFF by default: the recorder writes a
        // growing session-*.json every flush and spams the log heartbeat, which
        // is pure overhead for a normal launch, it's only wanted when actively
        // capturing a reference fixture. Opt in via PluginData/gonogo.cfg's
        // RECORDING node (`enabled = true`). The recorder object is still
        // CONSTRUCTED unconditionally (the FixedUpdate sample/Tick path that
        // drives the live stream is guarded on `_recorder != null`); this flag
        // gates only the Record + flush calls, never the live emit.
        private bool _recordingEnabled;
        private bool _recordingStreaming;

        // The settings document, read once at startup and the authority for the
        // rest of the process. Held so a later surface can stage and commit
        // against the same store every consumer is subscribed to.
        private SettingsStore? _settings;
        private ChannelEngine? _engine;
        private BodyTextureChannels? _bodyTextures;
        private BodyBiomeChannels? _bodyBiomes;
        private GameLoadReporter? _loadReporter;

        /// <summary>The running engine, for the scenario that saves what store-and-forward holds; null before it starts.</summary>
        internal static ChannelEngine? SharedEngine { get; private set; }

        /// <summary>The running addon, for work that needs a coroutine, or null before the first scene.</summary>
        internal static GonogoAddon? Instance { get; private set; }
        private bool _shutDown;
        private SampleGate? _sampleGate;
        private string? _sessionPath;
        private float _lastFlushRealtime;

        private void Awake()
        {
            DontDestroyOnLoad(gameObject);
            GonogoLog.BindMainThread();
            PathRedactor.AddRoot(KSPUtil.ApplicationRootPath, "<KSP>");
            PathRedactor.AddRoot(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "<home>");
            Application.logMessageReceivedThreaded += (condition, stackTrace, type) => LogTail.Shared.Add(condition);
            LogBanner();
            FleckLogBridge.Install();

            try
            {
                _host = new KspHost(SharedManeuverNodeIdRegistry);
                _recorder = new Recorder(_host);
                // executeCommandsOnMainThread: true. The engine marshals every
                // command handler onto its main-thread queue, drained by
                // _engine.RunPendingCommands() in FixedUpdate below, so live
                // KSP/Unity actuation (KspVesselActuator) runs on the Unity
                // main thread, never the Courier thread: touching a KSP/Unity
                // API from Courier is the crash class KspVesselActuator's doc
                // comment describes.
                _engine = new ChannelEngine(BindUri, executeCommandsOnMainThread: true);
                SharedEngine = _engine;
                Instance = this;
                _engine.SetAfterCaptures(_host.RefreshTime);
                _engine.ConfigureSkippableGroups(SnapshotGroups.Readers, typeof(GonogoAddon).Assembly);
                KspHost.GroupGate = _engine.SamplesGroup;
                KspHost.FullSampleGate = () => _engine?.IsFullSample ?? true;
                KspHost.GroupReused = _engine.NoteGroupReused;
                FleetCommsReader.ProviderFault = (provider, error) => _engine?.QuarantineProviderOwner(provider, error);
                _loadReporter = new GameLoadReporter(_engine);
                _sampleGate = new SampleGate(_loadReporter.State, _engine.Cadence);

                // Route the engine's fail-soft diagnostics to the KSP log.
                // Sitrep.Host otherwise logs only to Console.Error, which KSP does
                // NOT capture: so a disabled/unavailable uplink or a retrying
                // capture-throw would be invisible in the live log; this sink
                // makes the whole fail-soft class visible at [WRN] level, while the
                // host's connection and load lines go out at info level.
                _engine.SetDiagnosticLog(GonogoLog.Sink, GonogoLog.SinkInfo);
                _engine.SetUplinkLog(GonogoLog.Uplink);
                _engine.SetSpaceCentre(SpaceCentreSite.Current);
                _engine.SetHomeReadable(() => !VesselListWatch.Shared.Settling);

                // The same sink for the command-delay catalog's assembly scan,
                // for the same reason. Its failure is the quietest one in this
                // class: an assembly it could not read yields no tag, an
                // untagged command falls back to delayed, and a delayed command
                // is indistinguishable from one that was meant to be. Without
                // this the only symptom is a countdown nobody ordered.
                CommandDelayCatalog.SetDiagnosticLog(GonogoLog.Sink);

                // [SitrepUplink] assembly-scan discovery is what registers
                // Uplinks: see Sitrep.Host.UplinkDiscovery's doc comment. The bundled
                // core uplinks (System/Vessel/Career/Science/Parts) carry
                // the attribute identically to any future third-party
                // Uplink: nothing about this loop is special-cased to them.
                // Two-pass registration (RegisterDiscoveredUplinks): every
                // capability is declared BEFORE any provider registers, so the
                // comms election is correct regardless of the order the
                // assembly scan happens to return uplinks in; see
                // ChannelEngine.RegisterDiscoveredUplinks / the two-pass fix.
                // The settings document is read here, BEFORE any uplink
                // registers, so a declarer can seed a default into a row
                // gonogo.cfg did not carry and read its effective value while
                // it registers. Nothing re-reads the file afterwards: the
                // document is the authority for the rest of the process.
                var settings = new SettingsStore(
                    new Settings.ConfigNodeSettingsStore(
                        Settings.ConfigNodeSettingsStore.LivePath,
                        GonogoLog.Sink))
                {
                    DiagnosticLog = GonogoLog.Sink,
                };
                _settings = settings;
                _engine.Settings = settings;

                // The signal delay choice lives in the save, not in the file; a
                // block left over from the file is named once so nobody hunts for it.
                CommsCoreUplink.NoteLegacySettings(settings, GonogoLog.Sink);

                // The dev-capture recorder's own row. Off unless the file says
                // otherwise, unlike signal delay: recording costs disk and log
                // on every launch and is wanted only while capturing a fixture.
                settings.Declare(SettingsRow.Bool(RecordingEnabledRow, false, "Record a development capture of this session, which costs disk and log"));
                SilenceTrace.Diagnostics = settings.Bool(RecordingEnabledRow);
                settings.OnChanged(
                    RecordingEnabledRow,
                    _ =>
                    {
                        _recordingEnabled = settings.Bool(RecordingEnabledRow);
                        SilenceTrace.Diagnostics = _recordingEnabled;
                    });
                GonogoLog.Info("addon", "Recording enabled=" + _recordingEnabled);
                settings.Declare(SettingsRow.Bool(SampleTimingRow, false, "Log how long each part of the game sample takes, one line per sample"));
                SampleTiming.Enabled = settings.Bool(SampleTimingRow);
                settings.OnChanged(SampleTimingRow, _ => SampleTiming.Enabled = settings.Bool(SampleTimingRow));
                Sitrep.Host.Settings.ConsoleSettings.Declare(settings);
                // The trackingStation.vessel.<guid>.* namespace: core vessel-network-presence
                // facts, unconditional and independent of whether any comms
                // backend is ever elected (see FleetChannels's own doc
                // comment). Registered directly, not via [SitrepUplink]
                // discovery: it is a scope, not a separately-installable
                // capability, the same reasoning CommandCentreDelayUplink
                // below is registered directly for.
                RegisterCoreUplink(_engine, new FleetChannels());
                // The spaceCenter.craft.<facility>.<file>.parts namespace and the record of when each craft file was last launched.
                RegisterCoreUplink(_engine, new CraftFileChannels());
                // The parts.shape.<key> namespace: each kind of part's reduced meshes.
                RegisterCoreUplink(_engine, new PartShapeChannels());
                // The bodies.texture.<body> namespace: each body's surface map, read from the game.
                _bodyTextures = RegisterCoreUplink(_engine, new BodyTextureChannels());
                // The bodies.biomes.<body> namespace: each body's biome map, read from the game.
                _bodyBiomes = RegisterCoreUplink(_engine, new BodyBiomeChannels());
                // Command centres: the stock home-node + crewed-
                // vessel sources feed BOTH set-vantage validation (the engine's own
                // registry) AND the per-(authority, subject) delay pass + roster
                // (the uplink's registry). The sources are stateless enumerators, so
                // both registries enumerate identically. Registered before
                // discovery, so a discovered Uplink claiming one of their ids or
                // topics is the one refused, and before ResolveCapabilities: the
                // delay uplink declares one channel (commandCentre.roster) and no
                // capability provider.
                var ccSources = new Sitrep.Contract.ICommandCentreSource[]
                {
                    new CommandCentres.StockHomeNodeSource(),
                    new CommandCentres.CrewedVesselSource(),
                };
                // Only this registry announces an id collision. The engine's own copy
                // enumerates the same sources, so a second sink would log each one twice.
                var ccRegistry = new Sitrep.Host.CommandCentres.CommandCentreRegistry(
                    GonogoLog.Sink);
                foreach (var src in ccSources)
                {
                    _engine.RegisterCommandCentreSource(src);
                    ccRegistry.RegisterSource(src);
                }
                // The active craft is a place to stand even when it is no command centre,
                // so a session that follows it reads it live whatever the craft carries.
                var seatSource = new CommandCentres.ActiveCraftSeatSource();
                _engine.RegisterCommandCentreSeatSource(seatSource);
                ccRegistry.RegisterSeatSource(seatSource);
                // Every craft with a kerbal aboard can be sent a message, whatever it carries.
                var listenerSource = new CommandCentres.CrewedCraftListenerSource();
                _engine.RegisterCommandCentreListenerSource(listenerSource);
                ccRegistry.RegisterListenerSource(listenerSource);
                var homeEngine = _engine;
                RegisterCoreUplink(_engine, new CommandCentres.CommandCentreDelayUplink(ccRegistry, () => homeEngine.CurrentHomeCommand, homeEngine, line => GonogoLog.Info("lens-sites", line)));
                // One shared hand-off: the planner and the link capture write it,
                // store-and-forward delivery reads it.
                var deliveryInputs = new Sitrep.Host.Comms.DeliveryInputs();
                _engine.SetDeliveryInputs(deliveryInputs);
                var contactPlans = RegisterCoreUplink(_engine, new ContactPlanUplink(ccRegistry, deliveryInputs, () => homeEngine.CurrentHomeCommand));
                _engine.Census.Add(string.Empty, contactPlans.CensusDescribe);
                // Messages and radio between centres, timed by the centre-to-centre
                // rows the pass above writes.
                RegisterCoreUplink(_engine, new Sitrep.Host.Commcast.CommcastUplink());
                // Same sink as SetDiagnosticLog above, for the same reason: the
                // scan's three rejection paths (unscannable assembly, no public
                // parameterless constructor, a throwing constructor) went only to
                // Console.Error, so a third-party Uplink the scan refused looked
                // exactly like one that loaded and had not published yet.
                _engine.RegisterDiscoveredUplinks(
                    UplinkDiscovery.Discover(GonogoLog.Sink));
                GonogoGameParameters.UseLocks(_engine.SettingLock);

                // comms.commandCentre: give
                // CommsCoreUplink the SAME registry instance so it resolves the
                // active vessel's terminal node against the live centres the
                // roster above already enumerates, instead of re-scanning its
                // own throwaway sources every comms capture tick.
                CommsCoreUplink.ConfigureCommandCentreRegistry(ccRegistry);
                // Drive the capability Kernel once every uplink has registered
                // its providers (the comms backend election, CommNet vanilla vs
                // RealAntennas when present, see Sitrep.Host.Comms.CommsElection)
                // and BEFORE Start(), so the shared comms.* channel closures that
                // Query the elected backend at Tick time see a resolved kernel.
                _engine.ResolveCapabilities();
                LogDerivedCurrencyArms();

                // Install the READ-side elected-action-groups-backend resolver
                // now the Kernel has resolved (VesselUplink declared the
                // capability in the pre-Register pass and installed the
                // WRITE-side resolver on its actuator). KspHost samples the
                // backend on the main thread inside BuildControl, the same
                // main-thread seam the comms uplink reads ICommsBackend from.
                // Late-bound because the engine, and therefore the Kernel, does
                // not exist when KspHost is constructed above.
                var engine = _engine;

                // What a command centre has been told, for the alarm arm's
                // audience rosters. Late-bound and static for the same pair of
                // reasons the sources below are late-bound: the engine does not
                // exist when the uplink is constructed, and this uplink comes
                // out of assembly-scan discovery so nothing here holds its
                // instance. The closure is asked only from the Courier thread,
                // which is where ReadTopicAtVantage must be asked from.
                ScetAlarmUplink.ConfigureRevealedRead(
                    (topic, vantage, nowUt) => engine.ReadTopicAtVantage(topic, vantage, nowUt));

                // And the craft's own alarms on any delayed channel no snapshot
                // builder makes, such as one an Uplink publishes.
                ScetAlarmUplink.ConfigureAboardReads(
                    topic => engine.IsJudgeableAboard(topic),
                    (topic, nowUt) => engine.ReadTopicTrueNow(topic, nowUt));

                // And what keeps there being something to read: the archive holds
                // only what something is subscribed to, so without these an
                // audience threshold answers off whichever Topics a widget
                // happens to be showing.
                ScetAlarmUplink.ConfigureStandingSubscriptions(
                    (topic, holder) => engine.OpenStandingSubscription(topic, holder),
                    (topic, holder) => engine.CloseStandingSubscription(topic, holder));

                // And whether the place an arm names is one at all. The engine's
                // own predicate is private to it, so this is the same late-bound
                // install for the same reason.
                ScetAlarmUplink.ConfigureSelectableVantage(
                    vantage => engine.IsVantageSelectable(vantage));

                // And how the handle reaches the main thread to stop the warp
                // for an alarm it decided itself. Waited on rather than queued:
                // see ScetAlarmUplink.StopWarpFromHandle.
                ScetAlarmUplink.ConfigureMainThreadRunner(
                    action => engine.RunOnMainThreadAndWait(action));

                _host.SetActionGroupsBackendSource(
                    () => ActionGroupsElection.Elected(engine.Kernel));

                SolarPanelOutputs.Install(() =>
                {
                    try
                    {
                        return engine.Kernel.Query<ISolarPanelOutputSource>(SolarPanelOutputCapability.Id);
                    }
                    catch (Exception)
                    {
                        return null;
                    }
                });

                EngineThrottleResponses.Install(() =>
                {
                    try
                    {
                        return engine.Kernel.Query<IEngineThrottleResponseSource>(EngineThrottleResponseCapability.Id);
                    }
                    catch (Exception)
                    {
                        return null;
                    }
                });

                _host.SetSavedShipsDemandSource(
                    () => engine.IsAnyTopicSubscribed(SpaceCenterViewProvider.SavedShipsTopic));
                _host.SetLaunchHandlersSource(
                    () => engine.Kernel.Active(LaunchHandlerCapability.Id));
                _host.SetLaunchSiteVehiclesSource(
                    () => engine.Kernel.Active(LaunchSiteVehiclesCapability.Id));
                _host.SetLaunchSiteLimitsSource(
                    () => engine.Kernel.Active(LaunchSiteLimitCapability.Id));

                // Same late-bound install for the maneuver plan: whatever wins
                // the election answers vessel.maneuver, and the capture never
                // touches patchedConicSolver itself.
                _host.SetManeuverPlanSource(
                    () => ManeuverPlanElection.Elected(engine.Kernel));

                // Same late-bound install for the propagation provider (the
                // Kepler vanilla, or an n-body provider when elected) -- KspHost
                // samples it on the main thread and stamps vessel.target's
                // closestApproach. One election answers both the trajectory and the
                // encounter on it, which is what stops the two disagreeing.
                _host.SetPropagationSource(
                    () => PropagationElection.Elected(engine.Kernel));

                // Same late-bound install for the craft's drag and lift: where the elected
                // aerodynamics model measures them, vessel.landing takes its descent
                // speeds from those and not from the figures the game keeps per part.
                _host.SetAirForcesSource(
                    () => CraftAirForces.Measuring(engine.Kernel));

                // Same late-bound install for the crew standing: whatever crew
                // model won the election decides each kerbal's standing, and the
                // capture stamps that answer onto the roster entries rather than
                // deriving it from KSP's roster status alone.
                _host.SetCrewStandingBackendSource(
                    () => CrewStandingElection.Elected(engine.Kernel));

                // The signal quantity of the elected comms backend, so
                // vessel.comms says which quantity its strength is.
                _host.SetSignalQuantitySource(
                    () => CommsElection.Elected(engine.Kernel)?.Signal().Quantity);

                // The command gates' evaluators, each wrapping one authority KSP
                // publishes (game mode, loaded scene, the GameVariables facility
                // surface, ClearToSaveStatus, the PreFlightTests set). Registered
                // HERE rather than inside an Uplink because none of them belongs
                // to a domain: career and flight-ops both declare requirements
                // that these answer, and a kind may only be claimed once. Before
                // Start(), which is where ValidateGateDeclarations checks that
                // every declared kind has one: a gate nobody can evaluate is a
                // gate that silently does not exist.
                foreach (var evaluator in Gates.KspGateEvaluators.All(new KspCareerActuator(), new KspFlightOpsActuator().ReachOf, new KspInstrumentJudge(), () => ActiveVesselScope.CraftIsKerbal))
                {
                    _engine.AddGateEvaluator(evaluator);
                }

                _engine.Start();

                // Session file path is established ONCE here, at startup, and
                // reused for every periodic flush AND the final save. Computed
                // fresh at quit instead, a crash would leave no file at all.
                // Directory creation belongs here for the same reason.
                var dir = Path.Combine(KSPUtil.ApplicationRootPath, "GameData", "Gonogo", "PluginData", "recordings");
                Directory.CreateDirectory(dir);
                _sessionPath = Path.Combine(dir, "session-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss") + ".json");
                _lastFlushRealtime = Time.realtimeSinceStartup;

                GonogoLog.Info("addon", "Started - serving " + SystemViewProvider.Topic + " + " +
                    VesselViewProvider.Topics.Count + " vessel.* channels on port " + _engine.BoundPort);
                LogBuildIdentity();
            }
            catch (Exception ex)
            {
                GonogoLog.Error("Failed to start", ex);
            }
        }

        /// <summary>
        /// Registers an Uplink the plugin ships inside itself and says in
        /// KSP.log that it loaded, as the discovery pass does for the rest.
        /// </summary>
        private static T RegisterCoreUplink<T>(ChannelEngine engine, T uplink)
            where T : ISitrepUplink
        {
            engine.RegisterBundledUplink(uplink);
            var manifest = uplink.Manifest;
            if (engine.IsUplinkRunning(manifest.Id))
            {
                GonogoLog.Info("addon", "uplink \"" + manifest.Id + "\" " + manifest.Version + " loaded");
            }
            return uplink;
        }

        /// <summary>
        /// The release, the wire contract and the game it runs on, in one line
        /// at startup, so a pasted KSP.log says which release it came from.
        /// </summary>
        private static void LogBanner()
        {
            try
            {
                GonogoLog.Info("addon", "Gonogo " + (CoreBuildInfo.Version ?? "unreleased build")
                    + " (contract " + ContractVersion.Major + "." + ContractVersion.Minor
                    + ") on KSP " + Versioning.GetVersionString()
                    + ", " + Application.platform);
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("addon", "could not read the version banner: " + ex.Message);
            }
        }

        /// <summary>
        /// Which binary is actually running, logged at startup.
        ///
        /// <para>Verifying a live fix means knowing the game loaded the DLL you
        /// just built, and that is not safe to assume: a stale RealAntennas
        /// uplink silently broke the whole comms capability for hours, and file
        /// size is no identity check - two different builds collided on the same
        /// byte count twice in one day. The MVID is a fresh GUID per
        /// compilation, so two builds cannot agree by accident.</para>
        ///
        /// <para>Cheap insurance against the most expensive kind of wasted
        /// cycle: a conclusion drawn from a binary that was never deployed.</para>
        /// </summary>
        private static void LogBuildIdentity()
        {
            try
            {
                var assembly = typeof(GonogoAddon).Assembly;
                var built = File.Exists(assembly.Location)
                    ? File.GetLastWriteTimeUtc(assembly.Location).ToString("yyyy-MM-dd HH:mm:ss") + "Z"
                    : "unknown";
                GonogoLog.Info("addon", "build: mvid=" + assembly.ManifestModule.ModuleVersionId
                    + " written=" + built);
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("addon", "could not read build identity: " + ex.Message);
            }
        }

        /// <summary>
        /// Names, in <c>KSP.log</c>, which mods have an arm keeping a quantity they
        /// derive from a currency change withheld for as long as the change is.
        ///
        /// <para>Here because this is the only place that can say it: an arm lives in
        /// its own Uplink assembly, which references no game assembly and so has no
        /// log to write to, and the outcome is otherwise carried only as a health
        /// fact on <c>system.uplinks</c>. A rig operator cannot read that, so
        /// "registered" and "never registered" would be the same silence, and a rig run
        /// with the leak still wide open could not be told from a deployment
        /// problem.</para>
        ///
        /// <para>After <c>ResolveCapabilities</c> and not before: a provider is
        /// registered during an uplink's <c>Register</c> and only becomes active when
        /// the kernel resolves, so asked any earlier this would truthfully report
        /// nothing on a perfectly working install.</para>
        /// </summary>
        private static void LogDerivedCurrencyArms()
        {
            try
            {
                var arms = CurrencyDelay.DerivedCurrencyWithholding.ActiveArmIds();
                GonogoLog.Info("addon", "derived-currency arms: "
                    + (arms.Count == 0
                        ? "none. No installed mod registered one, or its Uplink refused to; nothing "
                          + "derived from a delayed currency change will be withheld"
                        : string.Join(", ", arms)));
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("addon", "could not read the derived-currency arms: " + ex.Message);
            }
        }

        /// <summary>
        /// F2-fix (critical): the command-queue drain runs from Update(), not
        /// FixedUpdate(). KSP pause (<c>Time.timeScale = 0</c>, the Esc menu /
        /// <c>FlightDriver.SetPause</c>) stops FixedUpdate but Update() keeps
        /// running every frame regardless of timeScale: so an instant command
        /// dispatched while paused (time.warp / time.pause / vessel.target, and
        /// critically the unpause command itself) now executes on the main
        /// thread instead of parking the single-drain Courier thread on
        /// <c>Done.Wait()</c> until the player unpauses in-game (which, for the
        /// unpause command, could never happen, a self-wedge). These are the
        /// same actuator calls FixedUpdate would have made; KSP applies or
        /// queues them fine off Update. Telemetry sampling stays in FixedUpdate
        /// (physics cadence): only the command drain moved here.
        /// </summary>
        private void Update()
        {
            GonogoLog.DrainOnMain();
            // Drain any command handler marshaled onto the engine's main-thread
            // queue (see ChannelEngine.RunPendingCommands). The Courier thread
            // blocks (bounded) waiting on exactly this drain. Never throws.
            _engine?.RunPendingCommands();
            _loadReporter?.Update();
            try
            {
                _bodyTextures?.UpdateOnMain();
                _bodyBiomes?.UpdateOnMain();
            }
            catch (Exception ex)
            {
                GonogoLog.ErrorLimited("body maps failed to advance", ex);
            }
            try
            {
                SilenceTracking.SilenceForecasts.AdvanceOnMain();
            }
            catch (Exception ex)
            {
                GonogoLog.ErrorLimited("silence forecasts failed to advance", ex);
            }
            try
            {
                KspHost.ReadLandingSkylineOn();
            }
            catch (Exception ex)
            {
                GonogoLog.ErrorLimited("landing skyline failed to advance", ex);
            }
            try
            {
                KspHost.ReadLandingGroundOn();
            }
            catch (Exception ex)
            {
                GonogoLog.ErrorLimited("landing ground grids failed to advance", ex);
            }
            // The save's signal delay choice, taken into force within a frame
            // of an edit in the difficulty settings or from the app.
            CommsCoreUplink.SyncSignalDelayFromSave();
            // Re-read every gated command's requirements and publish them to
            // system.uplink.gates, so a control can be drawn dark before it is
            // pressed. HERE rather than in a channel mapper because a gate
            // evaluator reads live KSP state and mappers run on the Courier
            // thread; see ChannelEngine.SampleCommandGates. Self-throttling
            // (GateSampleIntervalSec), so calling it per frame is not a per-frame
            // cost, and never throws.
            //
            // Update() rather than FixedUpdate() for the same reason the command
            // drain is here: FixedUpdate stops while the game is paused, and a
            // paused game is exactly when an operator has time to read which
            // controls are live.
            _engine?.SampleCommandGates();

            // A paused game (Time.timeScale == 0) runs no FixedUpdate, so with
            // no frame-driven sample nothing is published and the Courier clock,
            // the only thing that fires a delayed order's delivery, never moves.
            // The frame drives the same sample FixedUpdate would, on the
            // stopped-clock rule.
            if (Time.timeScale <= 0f)
            {
                SampleAndTick(paused: true);
            }

            if (_engine != null)
            {
                KspQuicksaves.SayIfNoGameLoaded(_engine);
            }

            // An Uplink reads its host mod's settings off live game state, so
            // only in a game scene, where the save they belong to exists.
            if (_engine != null && HighLogic.LoadedSceneIsGame)
            {
                _engine.SampleModSettings(SaveKey());
            }
        }

        /// <summary>
        /// Changes whenever a save is loaded or the scene changes, which is when
        /// a save's own mod settings are read again.
        /// </summary>
        private static string SaveKey()
        {
            // Asked every frame, and it changes only on a load or a scene change, so
            // the string is built only then.
            var scene = HighLogic.LoadedScene;
            var game = HighLogic.CurrentGame;
            if (_saveKey == null || scene != _saveKeyScene || !ReferenceEquals(game, _saveKeyGame))
            {
                _saveKeyScene = scene;
                _saveKeyGame = game;
                _saveKey = scene + "/" + (game == null ? 0 : System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(game));
            }
            return _saveKey;
        }

        private static string? _saveKey;
        private static GameScenes _saveKeyScene;
        private static Game? _saveKeyGame;

        private void FixedUpdate()
        {
            _host?.NotePhysicsTick();
            SampleAndTick(paused: false);
        }

        private void SampleAndTick(bool paused)
        {
            if (_host == null || _recorder == null || _engine == null)
            {
                return;
            }

            // Only capture in a loaded GAME scene (FLIGHT/SPACECENTER/EDITOR/
            // TRACKSTATION). At MAINMENU (and LOADING/SETTINGS/CREDITS) there is
            // no game to sample: `Sample()` would walk uninitialised KSP/Unity
            // state, and a producer that doesn't guard the no-vessel/no-game case
            // can hang the main thread there (an infinite loop, which Sample()'s
            // catch-and-degrade discipline can't rescue). That hang starves every
            // other MAINMENU coroutine: notably GonogoDevAutoLoad's save load.
            // The WS server (background thread) stays up regardless; a client that
            // connects at the menu simply sees no telemetry, which is correct.
            if (!HighLogic.LoadedSceneIsGame)
            {
                return;
            }

            // Periodic flush check, independent of the sampling cadence
            // below: FlushRecording catches its own exceptions and logs
            // them, so a bad flush can never crash this callback or stop
            // sampling - the next flush 60s later simply retries.
            var nowRealtime = Time.realtimeSinceStartup;
            if (FlushCadence.ShouldFlush(nowRealtime - _lastFlushRealtime, FlushIntervalSeconds))
            {
                _lastFlushRealtime = nowRealtime;
                FlushRecording();
            }

            try
            {
                // NowUt() is cheap (wraps Planetarium.GetUniversalTime()) so
                // it's fine to call every physics tick just to check the
                // cadence gate; Sample() is the comparatively expensive call
                // (walks live KSP/Unity state), so it's only made once the
                // interval at the current warp rate has elapsed in UT since
                // the last sample: one UT second up to 10x, a tenth of a real
                // second of game time above it. See SampleCadence.IntervalUtAt.
                //
                // SampleCadence.ShouldSample also forces an immediate
                // resample on a BACKWARD UT jump (F9 quickload): a
                // forward-only `<` comparison goes strongly negative and
                // never trips, stalling the recorder AND the live stream
                // (GonogoBodiesServer's rewind-detection can't fire because
                // Tick is never reached) across exactly the event most worth
                // capturing. See SampleCadence's doc comment.
                //
                // The editors stop the game clock, so the UT gate alone would
                // never sample them again: SampleCadence.ShouldSampleStoppedClock
                // samples a clock that did not move since the last physics tick
                // on real time instead. SampleGate holds both.
                if (_sampleGate == null)
                {
                    return;
                }

                var ut = _host.NowUt();
                _engine.NoteGameUt(ut);
                _engine.AdvanceDue(ut);
                var admitted = paused
                    ? _sampleGate.AdmitFrame(ut, TimeWarp.CurrentRate, nowRealtime, Time.timeScale)
                    : _sampleGate.Admit(ut, TimeWarp.CurrentRate, nowRealtime);
                var requested = _engine.TakeSampleRequest();
                if (!admitted && !(requested && _sampleGate.TryForce(ut, nowRealtime)))
                {
                    if (requested)
                    {
                        _engine.RequestSample();
                    }
                    return;
                }

                /*
                 * This callback runs on the game's clock, and under high warp
                 * it can offer ticks faster than the engine finishes them, so
                 * the engine may decline one. It decides before the game is
                 * sampled: a declined tick is then a frame nothing looked at,
                 * the same as one the gate above did not admit.
                 *
                 * ONE Sample() call per tick taken feeds both the recorder and
                 * the engine. The recorder is a dev-capture tool: it records
                 * that snapshot whether or not any client is subscribed to the
                 * live stream, which gates only the engine's emit path, so a
                 * recording session samples every group on every tick, as a
                 * requested sample does for the subscriber that asked for it.
                 */
                _engine.NoteSave(HighLogic.SaveFolder);
                var taken = _engine.TryTick(
                    () =>
                    {
                        var snapshot = _host.Sample();
                        if (_recordingEnabled)
                        {
                            using (SampleTiming.Part("recorder"))
                            {
                                EnsureRecordingStream();
                                _recorder.Record(snapshot.Ut, snapshot);
                            }
                        }
                        return snapshot;
                    },
                    full: requested || _recordingEnabled);
                if (!taken)
                {
                    _sampleGate.Decline();
                    if (requested)
                    {
                        _engine.RequestSample();
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.ErrorLimited("FixedUpdate sampling failed", ex);
            }
        }

        private void OnDestroy() => Shutdown();

        private void OnApplicationQuit() => Shutdown();

        private void Shutdown()
        {
            if (_shutDown)
            {
                return;
            }
            _shutDown = true;

            // Dropped before the engine goes, because it is a static closure
            // over that engine: left in place it would outlive the archive it
            // reads and hand the next scene's alarm arm a dead one.
            ScetAlarmUplink.ConfigureRevealedRead(null);
            ScetAlarmUplink.ConfigureAboardReads(null, null);
            KspHost.GroupGate = null;
            KspHost.FullSampleGate = null;
            KspHost.GroupReused = null;
            ScetAlarmUplink.ConfigureStandingSubscriptions(null, null);
            ScetAlarmUplink.ConfigureSelectableVantage(null);
            ScetAlarmUplink.ConfigureMainThreadRunner(null);
            SharedEngine = null;
            FleetCommsReader.ProviderFault = null;
            _loadReporter?.Dispose();

            try
            {
                _engine?.Stop();
            }
            catch (Exception ex)
            {
                GonogoLog.Error("Error stopping server", ex);
            }

            // Disposing the recorder drains what its writer still holds.
            FlushRecording(final: true);

            try
            {
                _host?.Unhook();
            }
            catch (Exception ex)
            {
                GonogoLog.Error("Error unhooking GameEvents", ex);
            }

            GonogoLog.DrainOnMain();
        }

        /// <summary>
        /// Logs how much the recorder has appended to <see cref="_sessionPath"/> so far. The
        /// recorder's own writer thread does the appending, so nothing here touches the disk
        /// and the cost does not grow with the session. In KSP.log, growing counts and size
        /// prove recording is alive.
        /// </summary>
        private void EnsureRecordingStream()
        {
            if (_recordingStreaming || _recorder == null || _sessionPath == null)
            {
                return;
            }

            try
            {
                _recorder.StartStreaming(_sessionPath, TimeSpan.FromSeconds(1));
                _recordingStreaming = true;
            }
            catch (Exception ex)
            {
                _recordingEnabled = false;
                GonogoLog.Error("recording could not start", ex);
            }
        }

        private void FlushRecording(bool final = false)
        {
            if (!_recordingStreaming || _recorder == null || _sessionPath == null)
            {
                return;
            }

            try
            {
                if (final)
                {
                    _recorder.Dispose();
                }
                GonogoLog.Info("recording", string.Format(
                    "{0} snapshots, {1} events → {2} ({3:F1} KB)",
                    _recorder.SnapshotCount,
                    _recorder.EventCount,
                    Path.GetFileName(_sessionPath),
                    _recorder.StreamedBytes / 1024.0));
            }
            catch (Exception ex)
            {
                GonogoLog.Error("recording FLUSH FAILED", ex);
            }
        }
    }
}
