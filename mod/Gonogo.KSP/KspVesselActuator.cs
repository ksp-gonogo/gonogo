using System;
using Gonogo.KSP.Gates;
using KSP.UI.Screens;
using Sitrep.Contract;
using Sitrep.Host;
using Sitrep.Host.Maneuver;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// The real <see cref="IVesselActuator"/>: M1 Task 3's KSP-actuation
    /// seam, wired to <c>Vessel.ActionGroups</c>/<c>VesselAutopilot</c>/
    /// <c>FlightInputHandler</c>/<c>StageManager</c>/
    /// <c>Vessel.patchedConicSolver</c>/<c>FlightGlobals</c>/<c>TimeWarp</c>/
    /// <c>FlightDriver</c>: confirmed against this KSP version's actual API
    /// shapes via decompile (see each method's own comment for the specific
    /// call). Every method operates on <see cref="ActiveVesselScope.Current"/>:
    /// there is no per-call vessel selector, matching every M1 read channel's
    /// "the vessel" scoping.
    ///
    /// <para><b>This is now the second class in the mod that touches KSP/
    /// Unity APIs directly</b>: see <see cref="KspHost"/>'s doc comment,
    /// written before this class existed, for the READ-side half of that
    /// invariant ("the only class that touches KSP" was true for sampling;
    /// this is its actuation counterpart, deliberately separated by
    /// direction of data flow rather than folded into <see cref="KspHost"/>
    /// itself).</para>
    ///
    /// <para><b>Main-thread marshaling:</b> every method here runs on the Unity
    /// main thread. <see cref="ChannelEngine"/> is constructed with
    /// <c>executeCommandsOnMainThread: true</c> (see <c>GonogoAddon.Awake</c>),
    /// so it marshals each command handler onto its main-thread queue and
    /// blocks the Courier thread until <c>GonogoAddon.FixedUpdate</c> drains it
    /// via <c>ChannelEngine.RunPendingCommands</c>. That is what closes the
    /// whole deferred-crash class: no KSP/Unity API here is ever touched from
    /// the Courier thread, which is fatal.</para>
    /// </summary>
    public sealed class KspVesselActuator : IVesselActuator
    {
        // This is the SAME ReferenceIdRegistry<ManeuverNode>
        // instance KspHost's read-side BuildManeuverNodes assigns ids from
        // (GonogoAddon.Awake constructs one and hands it to both); see
        // that class's doc comment. A private, throwaway
        // Dictionary<string, ManeuverNode> here instead would only work for
        // a node created THROUGH AddManeuverNode; a node the player placed
        // by hand in the map view would have no id at all and could never
        // be referenced. Sharing the registry closes that gap: GetOrAssign
        // returns the SAME id regardless of which side (read sampling or
        // this AddManeuverNode call) sees a given node object first.
        private readonly ReferenceIdRegistry<ManeuverNode> _maneuverNodeIdRegistry;

        /// <summary>
        /// Resolves the elected <see cref="IActionGroupsBackend"/> for
        /// <see cref="SetActionGroup"/>: the WRITE-side counterpart to the
        /// resolver <see cref="KspHost"/> holds for the read side, and
        /// deliberately the same elected instance, so a group's index means the
        /// same thing whether it arrived in a sample or is being commanded.
        /// Late-bound for the same reason (see
        /// <c>KspHost.SetActionGroupsBackendSource</c>): the capability Kernel
        /// isn't resolved until every uplink has registered its providers, well
        /// after <see cref="GonogoAddon"/> constructs this actuator.
        /// </summary>
        private Func<IActionGroupsBackend?>? _actionGroupsBackend;

        /// <summary>Installs the elected-backend resolver, called by <see cref="GonogoAddon"/> once the capability Kernel has resolved.</summary>
        public void SetActionGroupsBackendSource(Func<IActionGroupsBackend?> resolver)
        {
            _actionGroupsBackend = resolver;
        }

        /// <summary>
        /// Resolves the elected <see cref="IManeuverPlanSource"/> so the three
        /// maneuver write commands respect the same election the read side
        /// already does. Late-bound for the same reason as
        /// <see cref="_actionGroupsBackend"/> above.
        ///
        /// <para>The read path has known this since it was written
        /// (<c>KspHost.BuildManeuverNodes</c>: "Whatever the elected provider
        /// answered, never <c>patchedConicSolver</c> directly"). The write path
        /// did not check at all, which is the asymmetry this resolver closes.</para>
        /// </summary>
        private Func<PlanOwner>? _planOwner;

        /// <summary>Installs the plan-ownership resolver; see <see cref="_planOwner"/>.</summary>
        public void SetPlanOwnerSource(Func<PlanOwner> resolver)
        {
            _planOwner = resolver;
        }

        /// <summary>
        /// The refusal for a write into stock's solver, or <c>null</c> when the
        /// write may proceed.
        ///
        /// <para>Checked before the vessel/solver guards on purpose. Not owning
        /// the plan is a fact about authority that holds whether or not there is
        /// an active vessel, so it is the more fundamental answer; ordering it
        /// first also makes it reachable without live KSP state, which is what
        /// lets <c>ManeuverPlanOwnershipTests</c> exercise it.</para>
        ///
        /// <para>A null elected source means there is no planner at all (an
        /// un-upgraded Tracking Station leaves <c>patchedConicSolver</c> null),
        /// which is a different fact with its own existing answer: it falls
        /// through to the solver-null guard rather than being reported as a
        /// foreign plan.</para>
        ///
        /// <para>LIVE-INERT today: the maneuver-plan election has exactly one
        /// member, so this never refuses on a stock install. It is tested rather
        /// than merely commented, because a branch nothing has executed is a
        /// claim with no evidence: see
        /// <c>Gonogo.KSP.Tests/ManeuverPlanOwnershipTests.cs</c>, which elects a
        /// second provider and asserts all three commands refuse, and asserts
        /// they do not refuse with only the stock backend elected.</para>
        /// </summary>
        private RefusalCode? PlanWriteRefusal() =>
            ManeuverPlanWriteRule.RefusalFor(_planOwner?.Invoke() ?? PlanOwner.None);

        /// <summary>
        /// Reads the facts <see cref="ManeuverWriteAuthority"/> decides on off
        /// the live game: whether there is a vessel, whether the Tracking
        /// Station's tier attached a solver to it, whether Mission Control has
        /// unlocked flight planning, and whether the node editor is locked right
        /// now. The rule itself carries no KSP type and is exercised directly by
        /// <c>ManeuverWriteAuthorityTests</c>.
        ///
        /// <para><paramref name="plans"/> false is a delete, which needs no
        /// flight-planning unlock and asks <c>MANNODE_DELETE</c> instead of
        /// <c>MANNODE_ADDEDIT</c>: the two locks are separate members of
        /// <c>ControlTypes</c> and stock's own delete path checks the second
        /// one.</para>
        /// </summary>
        private static Refusal? ManeuverWriteRefusal(bool plans)
        {
            EnsurePatchedConicsSolver();
            var vessel = ActiveVesselScope.Current;

            // WHICH saves have no facility tiers is decided in one place, shared
            // with the gates (FacilityGateHelp.ReadFacilityTiers), so the two
            // cannot come to disagree about what a missing scenario means. In a
            // save that has none, Mission Control is at its ceiling and flight
            // planning is unlocked.
            var flightPlanningUnlocked = true;
            var missionControlName = "";
            var tiers = FacilityGateHelp.ReadFacilityTiers(
                FacilityGateHelp.FacilitiesScenarioLoaded(), FacilityGateHelp.CurrentGameMode());
            var gameVariables = GameVariables.Instance;
            if (tiers == FacilityTierRead.Live && gameVariables != null)
            {
                var norm = ScenarioUpgradeableFacilities.GetFacilityLevel(SpaceCenterFacility.MissionControl);
                flightPlanningUnlocked = gameVariables.UnlockedFlightPlanning(norm);
                missionControlName = FacilityName(SpaceCenterFacility.MissionControl);
            }
            // Unreadable stays OPEN here, unlike the gate, and deliberately.
            // A gate answers before anyone acts, so Unknown costs a moment; this
            // runs on a dispatch in FLIGHT, where the scenario has long since
            // loaded, so the only thing a refusal could be is a false one.

            return ManeuverWriteAuthority.RefusalFor(
                hasVessel: vessel != null,
                reportingTheCraftAKerbalLeft: ActiveVesselScope.SubstitutedForEva,
                solverAttached: vessel?.patchedConicSolver != null,
                flightPlanningUnlocked: flightPlanningUnlocked,
                nodeEditingUnlocked: InputLockManager.IsUnlocked(
                    plans ? ControlTypes.MANNODE_ADDEDIT : ControlTypes.MANNODE_DELETE),
                plans: plans,
                trackingStationName: FacilityName(SpaceCenterFacility.TrackingStation),
                missionControlName: missionControlName);
        }

        /// <summary>
        /// Attaches the active vessel's patched-conics solver when the Tracking
        /// Station's tier allows one and the vessel has none, which is what an
        /// upgrade made in flight leaves behind. The game's own
        /// <c>AttachPatchedConicsSolver</c> checks the tier, so below it this does
        /// nothing. Called on the main thread.
        /// </summary>
        internal static void EnsurePatchedConicsSolver()
        {
            try
            {
                var vessel = ActiveVesselScope.Current;
                if (PatchedConicsAttachRule.ShouldAttach(
                    vessel != null,
                    ActiveVesselScope.SubstitutedForEva,
                    vessel?.patchedConicSolver != null))
                {
                    vessel!.AttachPatchedConicsSolver();
                }
            }
            catch (Exception)
            {
                // The refusal that follows reads the solver as it stands.
            }
        }

        /// <summary>The facility as the game names it, through <c>Localizer</c>.</summary>
        private static string FacilityName(SpaceCenterFacility facility)
        {
            try
            {
                return ScenarioUpgradeableFacilities.GetFacilityName(facility) ?? "";
            }
            catch (Exception)
            {
                return "";
            }
        }

        // The persistent fly-by-wire override, main-thread-only and so lock-free.
        // Command handlers and Vessel.OnFlyByWire both run on the Unity main
        // thread (see the class doc comment's F2 marshaling note), so this
        // mutable state needs no synchronization. The callback delegate is
        // created once so Delegate.Remove/Combine target the SAME reference; the
        // struct holds every axis/trim value the callback writes each frame.
        private struct FbwOverride
        {
            public bool Enabled;
            public float Pitch;
            public float Yaw;
            public float Roll;
            public float X;
            public float Y;
            public float Z;
            public float PitchTrim;
            public float YawTrim;
            public float RollTrim;
        }

        private FbwOverride _fbw;
        private readonly FlyByWireLease _fbwLease = new FlyByWireLease();

        private static double Now => UnityEngine.Time.realtimeSinceStartup;

        /// <summary>A commanded throttle still to be asserted inside the next control pass, once.</summary>
        private float? _throttlePending;

        private Vessel? _attachedVessel;
        private readonly FlightInputCallback _flyByWireCallback;
        private readonly FlightInputCallback _beforeSasCallback;

        /// <summary>The SAS whose decay is off for the control pass under way, or null.</summary>
        private VesselAutopilot.VesselSAS? _sasDecayOff;

        /// <summary>
        /// T-POI-4's <see cref="TargetKind.Position"/> branch: the one
        /// <c>PositionTarget</c> this actuator ever constructs. The stock
        /// type (global namespace, not <c>FinePrint.PositionTarget</c>: the
        /// plan's naming guess was wrong; confirmed via decompile against
        /// Assembly-CSharp.dll) allocates its own <c>GameObject</c> in its
        /// constructor and destroys it in a finalizer, so a fresh instance
        /// per click would leak an orphaned GameObject every time the player
        /// re-picks a surface fix. Lazily constructed once, then reused via
        /// <c>Update(body, lat, lon)</c> on every subsequent Position target,
        /// never reconstructed.
        /// </summary>
        private PositionTarget? _poiTarget;

        public KspVesselActuator(ReferenceIdRegistry<ManeuverNode> maneuverNodeIdRegistry)
        {
            _maneuverNodeIdRegistry = maneuverNodeIdRegistry;
            _flyByWireCallback = ApplyFlyByWireOverride;
            _beforeSasCallback = ClearStickBeforeSas;
        }

        public CommandResult SetSas(bool enabled)
        {
            var vessel = ActiveVesselScope.Current;
            if (vessel == null || vessel.ActionGroups == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }

            // Stock clears a SAS flag that no pilot or probe core backs, so the
            // write alone reports nothing: ask first, then read back.
            var refusal = ActionGroupWrite.SasRefusal(
                enabled, vessel.Autopilot?.SAS != null && vessel.Autopilot.SAS.CanEngageSAS());
            if (refusal != null)
            {
                return refusal;
            }
            return SetVerified(vessel.ActionGroups, KSPActionGroup.SAS, "SAS", enabled);
        }

        private static CommandResult SetVerified(ActionGroupList groups, KSPActionGroup group, string name, bool enabled)
        {
            groups.SetGroup(group, enabled);
            return ActionGroupWrite.Verify(name, enabled, groups[group]);
        }

        /// <summary>
        /// Puts the reported craft's autopilot into a hold, through
        /// <c>VesselAutopilot.SetMode</c>, which answers false when
        /// <c>CanSetMode</c> says this craft cannot hold it.
        ///
        /// <para><b>Two of CanSetMode's arms judge KSP's active vessel rather
        /// than this one, and that is left alone deliberately.</b> Three arms are
        /// correctly scoped: <c>AvailableAtLevel(vessel)</c> for the pilot's skill
        /// or the probe's SAS tier, <c>TargetLockInvalid(v) =&gt;
        /// v.targetObject == null</c>, and
        /// <c>ManeuverLockInvalid(vessel.patchedConicSolver)</c>. The other two
        /// are not. <c>VectorLockInvalid(Vessel v, float)</c> ignores its vessel
        /// argument entirely and returns
        /// <c>FlightGlobals.GetDisplayVelocity().sqrMagnitude &lt; threshold</c>,
        /// which reads whatever KSP is flying; and the Normal / Antinormal /
        /// RadialIn / RadialOut arm tests <c>FlightGlobals.speedDisplayMode</c>,
        /// a single global with no per-vessel form at all. Six of the ten modes
        /// are decided in part by those.</para>
        ///
        /// <para>It is a small divergence and a wrong-refusal-shaped one. An EVA
        /// kerbal is created co-moving with and co-located to the craft, so both
        /// globals answer for a body whose velocity and altitude match it to
        /// within the push-off impulse and the two verdicts agree. They part only
        /// when the craft is moving relative to the ground and its kerbal is not,
        /// or the reverse, and the operator clears that by boarding. Refusing the
        /// command outright to cover it would take SAS away from every ordinary
        /// EVA; answering it ourselves would mean reimplementing a stock gate
        /// whose other arms we do not model.</para>
        /// </summary>
        public CommandResult SetSasMode(SasMode mode)
        {
            var vessel = ActiveVesselScope.Current;
            if (vessel == null || vessel.Autopilot == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }

            // SasMode.Unknown (the contract's own parse-fallback for an
            // unrecognized READ value -- see SasMode's doc comment) has no
            // matching real KSP AutopilotMode member; guard it explicitly
            // rather than casting an out-of-range int into a native enum.
            if (mode == SasMode.Unknown)
            {
                // Range rather than a capability arm: nothing about the craft is
                // wrong, the client named a mode this contract cannot spell.
                return CommandResult.Fail(
                    CommandErrorCode.Range, "no such autopilot mode");
            }

            // The write is on this craft's own autopilot and lands correctly
            // during an EVA; two of CanSetMode's arms judge KSP's active vessel
            // instead, which this method's doc comment sets out.
            return vessel.Autopilot.SetMode((VesselAutopilot.AutopilotMode)(int)mode)
                ? CommandResult.Ok()
                : CommandResult.Fail(
                    CommandErrorCode.CapabilityMismatch,
                    // The contract's own name for the mode, NOT through GameWords:
                    // that reads attributes, and a contract enum carries
                    // Reinforced.Typings' [TsEnum] on the netstandard build. See
                    // GameWords' own doc comment. This name is ours anyway.
                    $"this craft cannot hold {mode}");
        }

        public CommandResult SetRcs(bool enabled) => WithActionGroups(actionGroups =>
            SetVerified(actionGroups, KSPActionGroup.RCS, "RCS", enabled));

        /// <summary>
        /// Sets KSP's precision (fine) control flag, the global
        /// <c>FlightInputHandler.fetch.precisionMode</c> the caps-lock key toggles.
        /// It scales the player's stick input only, so it is not gated on the craft
        /// accepting control input.
        /// </summary>
        public CommandResult SetPrecisionControl(bool enabled)
        {
            if (ActiveVesselScope.Current == null || FlightInputHandler.fetch == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }
            FlightInputHandler.fetch.precisionMode = enabled;
            return CommandResult.Ok();
        }

        public CommandResult SetGear(bool enabled) => WithActionGroups(actionGroups =>
            SetVerified(actionGroups, KSPActionGroup.Gear, "Gear", enabled));

        public CommandResult SetBrakes(bool enabled) => WithActionGroups(actionGroups =>
            SetVerified(actionGroups, KSPActionGroup.Brakes, "Brakes", enabled));

        public CommandResult SetLights(bool enabled) => WithActionGroups(actionGroups =>
            SetVerified(actionGroups, KSPActionGroup.Light, "Lights", enabled));

        public CommandResult SetAbort(bool enabled) => WithActionGroups(actionGroups =>
            SetVerified(actionGroups, KSPActionGroup.Abort, "Abort", enabled));

        /// <summary>
        /// Writes the active vessel's commanded throttle via
        /// <c>FlightInputHandler.state.mainThrottle</c> -- the same static
        /// accessor KSP's own input pipeline reads/writes every frame (and
        /// clamps -- see <c>KspHost.BuildControl</c>'s doc comment on why
        /// <c>vessel.ctrlState.mainThrottle</c> itself is read-only ground
        /// truth downstream of this, not the write target).
        ///
        /// <para><b>active means KSP's, and that is why the EVA arm is here.</b>
        /// <c>FlightInputHandler.Update</c> ends in a walk of
        /// <c>FlightGlobals.VesselsLoaded</c> that calls
        /// <c>vessel.SetControlState(state)</c> for the one vessel that is
        /// <c>== FlightGlobals.ActiveVessel</c> and, for every other, zeroes the
        /// stick axes while leaving <c>mainThrottle</c> exactly where it was. So
        /// during an EVA this global lands on the kerbal and the craft's engines
        /// hold whatever they were last commanded. See
        /// <see cref="EvaCommandRule"/>; <see cref="ApplyFlyByWireOverride"/> is
        /// not a way round it, it writes every axis except this one.</para>
        /// </summary>
        public CommandResult SetThrottle(double value)
        {
            var vessel = ActiveVesselScope.Current;
            if (vessel == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }
            var refusal = EvaCommandRule.RefusalFor(
                ActiveVesselScope.SubstitutedForEva, EvaCommandRule.Throttle);
            if (refusal != null)
            {
                return CommandResult.Fail(refusal.Value.Code, refusal.Value.Detail);
            }
            // A throttle reaches the engines through the same
            // propagateControlUpdate the axes do, so an uncontrollable craft
            // takes this value and lights nothing: see ControlInputAuthority.
            refusal = ControlInputAuthority.RefusalFor(vessel.IsControllable);
            if (refusal != null)
            {
                return CommandResult.Fail(refusal.Value.Code, refusal.Value.Detail);
            }
            var requested = (float)value;
            FlightInputHandler.state.mainThrottle = requested;
            // The control state the engines read, written here as well and then read back: KSP's own input pass can leave the static above at the player's value, which the engines never see.
            vessel.ctrlState.mainThrottle = requested;
            // And once more inside the next control pass, where the value is part of the state the craft is handed.
            _throttlePending = requested;
            AttachFlyByWire(vessel);
            return ThrottleWrite.Verify(value, vessel.ctrlState.mainThrottle);
        }

        /// <summary>
        /// Arms/disarms the persistent fly-by-wire override. Arming attaches
        /// <see cref="_flyByWireCallback"/> to <see cref="ActiveVesselScope.Current"/>'s
        /// <c>OnFlyByWire</c> (idempotent remove-then-combine) and sets the armed
        /// flag; the axes resume from their last-set values (or 0 on first arm).
        /// Disarming clears the flag, detaches the callback, and neutralizes the
        /// stored axes and trims so control is fully handed back to the player/SAS
        /// with no residual override: a later re-arm starts from a clean stick.
        /// The override belongs to the craft it was armed on: once
        /// <see cref="ActiveVesselScope.Current"/> reports another, it disarms
        /// (<see cref="DisarmIfArmedOnAnotherCraft"/>).
        ///
        /// <para><b>Arming is gated on the craft accepting control input at all</b>
        /// (<see cref="ControlInputAuthority"/>), because an armed override on a
        /// craft KSP will not propagate to is a stick that moves nothing and
        /// reports success. Disarming is deliberately not gated: it neutralises
        /// the held axes and detaches the callback, which is the one useful thing
        /// left to do on such a craft.</para>
        /// </summary>
        public CommandResult SetFlyByWire(bool enabled)
        {
            var vessel = ActiveVesselScope.Current;
            if (vessel == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }

            if (enabled)
            {
                var refusal = ControlInputAuthority.RefusalFor(vessel.IsControllable);
                if (refusal != null)
                {
                    return CommandResult.Fail(refusal.Value.Code, refusal.Value.Detail);
                }

                AttachFlyByWire(vessel);
                _fbw.Enabled = true;
                _fbwLease.Renew(Now);
                FlyByWireReadback.Set(vessel);
            }
            else
            {
                DisarmFlyByWire();
            }
            return CommandResult.Ok();
        }

        /// <summary>
        /// Renews the lease of an armed override. A renewal that lands with nothing
        /// armed is accepted and ignored: it was sent by a console that has not yet
        /// heard the override lapse.
        /// </summary>
        public CommandResult HoldFlyByWire()
        {
            if (_fbw.Enabled)
            {
                _fbwLease.Renew(Now);
            }
            return CommandResult.Ok();
        }

        private void DisarmFlyByWire()
        {
            _fbwLease.Release();
            _fbw.Enabled = false;
            FlyByWireReadback.Set(null);
            DetachFlyByWire();
            _fbw.Pitch = _fbw.Yaw = _fbw.Roll = 0f;
            _fbw.X = _fbw.Y = _fbw.Z = 0f;
            _fbw.PitchTrim = _fbw.YawTrim = _fbw.RollTrim = 0f;
        }

        /// <summary>
        /// Disarms an override armed on a craft other than
        /// <paramref name="reported"/>, so a vessel switch never leaves the craft
        /// switched away from flying held axes, and never carries an arm onto the
        /// craft switched to.
        /// </summary>
        private void DisarmIfArmedOnAnotherCraft(Vessel? reported)
        {
            if (!_fbw.Enabled || ReferenceEquals(_attachedVessel, reported))
            {
                return;
            }
            DisarmFlyByWire();
        }

        /// <summary>
        /// Partially updates the held override: only the non-null fields of
        /// <paramref name="axes"/> overwrite their stored value (single-axis
        /// commands never clobber the others). Values arrive already clamped to
        /// −1..1 by <see cref="VesselCommandProvider.HandleSetControlAxes"/>. An
        /// override armed on another craft is disarmed first, so these axes are
        /// held for the next arm rather than flown.
        ///
        /// <para>Refuses on a craft KSP will not pass control input to
        /// (<see cref="ControlInputAuthority"/>). The override does still run
        /// there - <c>OnFlyByWire</c> fires before the propagation gate - so
        /// every axis was written, dropped, and reported as a success.</para>
        /// </summary>
        public CommandResult SetControlAxes(SetControlAxesArgs axes)
        {
            var vessel = ActiveVesselScope.Current;
            if (vessel == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }

            var refusal = ControlInputAuthority.RefusalFor(vessel.IsControllable);
            if (refusal != null)
            {
                return CommandResult.Fail(refusal.Value.Code, refusal.Value.Detail);
            }

            DisarmIfArmedOnAnotherCraft(vessel);

            if (axes.Pitch.HasValue)
            {
                _fbw.Pitch = (float)axes.Pitch.Value;
            }
            if (axes.Yaw.HasValue)
            {
                _fbw.Yaw = (float)axes.Yaw.Value;
            }
            if (axes.Roll.HasValue)
            {
                _fbw.Roll = (float)axes.Roll.Value;
            }
            if (axes.X.HasValue)
            {
                _fbw.X = (float)axes.X.Value;
            }
            if (axes.Y.HasValue)
            {
                _fbw.Y = (float)axes.Y.Value;
            }
            if (axes.Z.HasValue)
            {
                _fbw.Z = (float)axes.Z.Value;
            }
            if (axes.PitchTrim.HasValue)
            {
                _fbw.PitchTrim = (float)axes.PitchTrim.Value;
            }
            if (axes.YawTrim.HasValue)
            {
                _fbw.YawTrim = (float)axes.YawTrim.Value;
            }
            if (axes.RollTrim.HasValue)
            {
                _fbw.RollTrim = (float)axes.RollTrim.Value;
            }
            return CommandResult.Ok();
        }

        /// <summary>
        /// The <c>OnPreAutopilotUpdate</c> half of the override, run before SAS. It
        /// empties the turning axes so that SAS never finds the player's own stick
        /// in them: SAS passes on a stick it sees moved on the player's devices,
        /// and an axis the override then leaves to SAS would carry it to the craft.
        ///
        /// <para>With an axis held it also turns SAS's decay off for this one pass.
        /// Decay ends by stopping the craft's rotation dead, which the game never
        /// does under a moved stick, and SAS cannot see that this one is moved.</para>
        /// </summary>
        private void ClearStickBeforeSas(FlightCtrlState st)
        {
            if (!_fbw.Enabled || _attachedVessel == null)
            {
                return;
            }
            st.pitch = 0f;
            st.yaw = 0f;
            st.roll = 0f;
            var sas = _attachedVessel.Autopilot?.SAS;
            if (sas != null && sas.useDecay && StickOn(_attachedVessel).TakesAny)
            {
                sas.useDecay = false;
                _sasDecayOff = sas;
            }
        }

        private void RestoreSasDecay()
        {
            if (_sasDecayOff != null)
            {
                _sasDecayOff.useDecay = true;
                _sasDecayOff = null;
            }
        }

        private FlyByWireStick StickOn(Vessel vessel)
        {
            var autopilot = vessel.Autopilot;
            return new FlyByWireStick(
                autopilot != null && autopilot.Enabled,
                _fbw.Pitch,
                _fbw.Yaw,
                _fbw.Roll,
                autopilot?.SAS?.controlDetectionThreshold ?? 0f);
        }

        /// <summary>
        /// Gives SAS what it does for itself when it sees the player's stick moved:
        /// the attitude it holds becomes the one the craft has now, and a held
        /// axis's controller starts afresh. SAS therefore holds the craft where the
        /// axis is released. In a pointing mode only roll is held that way, and
        /// pitch and yaw return to the target.
        /// </summary>
        private static void TellSasOfStick(Vessel vessel, FlyByWireStick stick)
        {
            var sas = vessel.Autopilot?.SAS;
            if (sas == null || !stick.TakesAny)
            {
                return;
            }
            sas.LockRotation(vessel.ReferenceTransform.rotation);
            if (stick.TakesPitch)
            {
                sas.pidLockedPitch.Reset();
            }
            if (stick.TakesYaw)
            {
                sas.pidLockedYaw.Reset();
            }
            if (stick.TakesRoll)
            {
                sas.pidLockedRoll.Reset();
            }
            sas.SetDampingMode(true);
        }

        /// <summary>
        /// The <c>OnFlyByWire</c> half of the override, and the last writer of the
        /// control state each physics frame: <c>Vessel.FeedInputFeed</c> runs
        /// <c>OnPreAutopilotUpdate</c>, <c>OnAutopilotUpdate</c> (where SAS writes
        /// pitch, yaw and roll), <c>OnPostAutopilotUpdate</c> and then this, so an
        /// axis written here replaces SAS's. <see cref="FlyByWireStick"/> decides
        /// which are. Translation and trims are always the override's.
        ///
        /// <para>A no-op while disarmed, so SAS and manual input resume with no
        /// residual override. Trims are written here each frame rather than once,
        /// because the game copies the player's own over them.</para>
        /// </summary>
        private void ApplyFlyByWireOverride(FlightCtrlState st)
        {
            RestoreSasDecay();
            DisarmIfArmedOnAnotherCraft(ActiveVesselScope.Current);
            if (_fbw.Enabled && _fbwLease.HasLapsed(Now))
            {
                DisarmFlyByWire();
            }
            if (_throttlePending is float throttle)
            {
                _throttlePending = null;
                st.mainThrottle = throttle;
                FlightInputHandler.state.mainThrottle = throttle;
            }
            if (!_fbw.Enabled)
            {
                // Nothing else holds the callback on: a throttle command alone must not leave the player's axes overridden.
                DetachFlyByWire();
                return;
            }
            if (_attachedVessel == null)
            {
                return;
            }
            var stick = StickOn(_attachedVessel);
            st.pitch = stick.Pitch(st.pitch);
            st.yaw = stick.Yaw(st.yaw);
            st.roll = stick.Roll(st.roll);
            TellSasOfStick(_attachedVessel, stick);
            st.X = _fbw.X;
            st.Y = _fbw.Y;
            st.Z = _fbw.Z;
            st.pitchTrim = _fbw.PitchTrim;
            st.yawTrim = _fbw.YawTrim;
            st.rollTrim = _fbw.RollTrim;
        }

        /// <summary>
        /// Binds <see cref="_flyByWireCallback"/> to <paramref name="vessel"/>'s
        /// <c>OnFlyByWire</c> and <see cref="_beforeSasCallback"/> to its
        /// <c>OnPreAutopilotUpdate</c>, each via the idempotent
        /// remove-then-combine pattern (a double-arm never double-registers). If
        /// a different vessel was previously attached, detach it first so only
        /// one vessel ever carries the override.
        /// </summary>
        private void AttachFlyByWire(Vessel vessel)
        {
            if (!ReferenceEquals(_attachedVessel, vessel))
            {
                DetachFlyByWire();
            }
            vessel.OnFlyByWire = (FlightInputCallback)Delegate.Remove(vessel.OnFlyByWire, _flyByWireCallback);
            vessel.OnFlyByWire = (FlightInputCallback)Delegate.Combine(vessel.OnFlyByWire, _flyByWireCallback);
            vessel.OnPreAutopilotUpdate = (FlightInputCallback)Delegate.Remove(vessel.OnPreAutopilotUpdate, _beforeSasCallback);
            vessel.OnPreAutopilotUpdate = (FlightInputCallback)Delegate.Combine(vessel.OnPreAutopilotUpdate, _beforeSasCallback);
            _attachedVessel = vessel;
        }

        private void DetachFlyByWire()
        {
            RestoreSasDecay();
            if (_attachedVessel != null)
            {
                _attachedVessel.OnFlyByWire = (FlightInputCallback)Delegate.Remove(_attachedVessel.OnFlyByWire, _flyByWireCallback);
                _attachedVessel.OnPreAutopilotUpdate = (FlightInputCallback)Delegate.Remove(_attachedVessel.OnPreAutopilotUpdate, _beforeSasCallback);
                _attachedVessel = null;
            }
        }

        /// <summary>
        /// The same event pressing the space bar is. See <see cref="StageRule"/>
        /// for stock's own three lines and what each of them is for.
        ///
        /// <para>The Stage action group fires whether or not the stack advances
        /// and only inside the staging lock, which is exactly where
        /// <c>FlightInputHandler</c> puts it. Without it, part actions the
        /// player assigned to Stage did not run on a console-issued stage: a
        /// silent behavioural difference from the key, not a missing
        /// refusal.</para>
        ///
        /// <para><b>And why an EVA refuses outright.</b>
        /// <c>StageManager.ActivateStage</c> reads
        /// <c>FlightGlobals.ActiveVessel</c> and the stage stack the UI built
        /// for it, so with a kerbal outside nothing separates. The
        /// <c>ToggleGroup</c> below is on the craft, though, so without this arm
        /// a stage command fired whatever the player had bound to Stage, staged
        /// nothing, and returned the craft's unchanged stage number as a
        /// success. The refusal has to come before the toggle for that reason:
        /// the side effect is the only part that was working.</para>
        /// </summary>
        public CommandResult<int> Stage()
        {
            var vessel = ActiveVesselScope.Current;
            var refusal = StageRule.RefusalFor(
                hasVessel: vessel != null,
                stagingUnlocked: InputLockManager.IsUnlocked(ControlTypes.STAGING))
                ?? EvaCommandRule.RefusalFor(
                    ActiveVesselScope.SubstitutedForEva, EvaCommandRule.Stage);
            if (refusal != null)
            {
                return CommandResult<int>.Fail(refusal.Value.Code, refusal.Value.Detail);
            }

            try
            {
                if (StageRule.AdvancesTheStack(vessel!.ActionControlBlocked(KSPActionGroup.Stage)))
                {
                    StageManager.ActivateNextStage();
                }
                vessel.ActionGroups?.ToggleGroup(KSPActionGroup.Stage);
            }
            catch (Exception ex)
            {
                return CommandResult<int>.Fail(
                    CommandErrorCode.CapabilityMismatch,
                    ThirdPartyFault.Describe("staging", ex));
            }
            return CommandResult<int>.Ok(vessel.currentStage);
        }

        /// <summary>
        /// Delegates to the elected action-groups backend rather than a magic
        /// <c>1 => Custom01 ... 10 => Custom10</c> switch. The
        /// backend owns both the mapping and the range, stock stops at 10, AGX
        /// goes to 250: so an index it doesn't know comes back <c>false</c>
        /// and becomes <c>CommandErrorCode.Range</c> here.
        /// <see cref="VesselCommandProvider.HandleSetActionGroup"/> has already
        /// rejected the non-positive case; this is the live bound it can't see.
        ///
        /// <para>Runs on the main thread: the engine is constructed with
        /// <c>executeCommandsOnMainThread: true</c> and
        /// <see cref="GonogoAddon"/> drains the command queue from
        /// <c>FixedUpdate</c>, so the backend's live-KSP read is safe here,
        /// see <see cref="IActionGroupsBackend"/>'s threading note.</para>
        /// </summary>
        public CommandResult SetActionGroup(int group, bool state)
        {
            var backend = _actionGroupsBackend?.Invoke();
            if (backend == null)
            {
                // No elected backend => nothing can actuate. NoVessel would be
                // wrong (a vessel may well be there) and Range would lie about
                // the group. This is the one capability question the KERNEL
                // answers rather than KSP, and it is still a capability
                // question. Only reachable if the election never resolved: a
                // correctly bootstrapped engine always has the stock backend.
                return CommandResult.Fail(
                    CommandErrorCode.CapabilityMismatch,
                    "no action-group provider is elected");
            }
            try
            {
                return backend.SetGroup(group, state)
                    ? CommandResult.Ok()
                    : CommandResult.Fail(CommandErrorCode.Range);
            }
            catch (Exception ex)
            {
                return CommandResult.Fail(
                    CommandErrorCode.CapabilityMismatch,
                    ThirdPartyFault.Describe("the action-group provider", ex));
            }
        }

        /// <summary>
        /// <c>ManeuverNode.DeltaV</c> is in the node's own radial/normal/
        /// prograde frame -- x=radialOut, y=normal, z=prograde (re-confirmed by
        /// <c>KspHost.BuildManeuverNodes</c>' identical doc comment). This
        /// assignment must not be reordered.
        /// </summary>
        public CommandResult<string> AddManeuverNode(double ut, double prograde, double normal, double radialOut)
        {
            var refusal = PlanWriteRefusal();
            if (refusal != null)
            {
                return CommandResult<string>.Fail(refusal);
            }

            var gate = ManeuverWriteRefusal(plans: true);
            if (gate != null)
            {
                return CommandResult<string>.Fail(gate.Value.Code, gate.Value.Detail);
            }

            var solver = ActiveVesselScope.Current!.patchedConicSolver;
            var node = solver.AddManeuverNode(ut);
            node.DeltaV = new Vector3d(radialOut, normal, prograde);
            solver.UpdateFlightPlan();

            var nodeId = _maneuverNodeIdRegistry.GetOrAssign(node);
            return CommandResult<string>.Ok(nodeId);
        }

        public CommandResult UpdateManeuverNode(string nodeId, double ut, double prograde, double normal, double radialOut)
        {
            var refusal = PlanWriteRefusal();
            if (refusal != null)
            {
                return CommandResult.Fail(refusal);
            }

            var gate = ManeuverWriteRefusal(plans: true);
            if (gate != null)
            {
                return CommandResult.Fail(gate.Value.Code, gate.Value.Detail);
            }

            if (!TryResolveNode(nodeId, out var node) || node?.solver == null)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound);
            }

            node.UT = ut;
            node.DeltaV = new Vector3d(radialOut, normal, prograde);
            node.solver.UpdateFlightPlan();
            return CommandResult.Ok();
        }

        public CommandResult RemoveManeuverNode(string nodeId)
        {
            var refusal = PlanWriteRefusal();
            if (refusal != null)
            {
                return CommandResult.Fail(refusal);
            }

            var gate = ManeuverWriteRefusal(plans: false);
            if (gate != null)
            {
                return CommandResult.Fail(gate.Value.Code, gate.Value.Detail);
            }

            if (!TryResolveNode(nodeId, out var node))
            {
                return CommandResult.Fail(CommandErrorCode.NotFound);
            }

            if (node?.solver != null)
            {
                node.solver.RemoveManeuverNode(node);
            }
            return CommandResult.Ok();
        }

        /// <summary>
        /// Resolves an opaque <paramref name="nodeId"/> back to a live
        /// <c>ManeuverNode</c> by scanning the active vessel's current
        /// <c>solver.maneuverNodes</c> and matching against
        /// <see cref="_maneuverNodeIdRegistry"/>: never a cached reference
        /// from whenever the id was first assigned, since a stale node
        /// reference could otherwise outlive its own removal/a vessel
        /// switch. Fails (returns false) if there's no active vessel/solver,
        /// or no current node carries this id (either it was already
        /// removed, or the id is simply unknown).
        /// </summary>
        private bool TryResolveNode(string nodeId, out ManeuverNode? node)
        {
            var solver = ActiveVesselScope.Current?.patchedConicSolver;
            var candidates = solver != null ? solver.maneuverNodes : null;
            if (candidates == null)
            {
                node = null;
                return false;
            }
            return _maneuverNodeIdRegistry.TryResolve(nodeId, candidates, out node);
        }

        /// <summary>
        /// Resolves the opaque <paramref name="vesselId"/>/<paramref name="bodyIndex"/>
        /// server-side against live <c>FlightGlobals</c> state (T-1/T-2) --
        /// the client never needs (or supplies) a live array index itself.
        ///
        /// <para><paramref name="lat"/>/<paramref name="lon"/> (T-POI-4) are
        /// consumed only by <see cref="TargetKind.Position"/>: a client-
        /// picked surface fix on <paramref name="bodyIndex"/>'s body (e.g. a
        /// <c>spaceCenter.pois</c> entry's own coordinate), wired through
        /// stock's own <c>PositionTarget</c>: the exact mechanism the stock
        /// map-view context menu itself uses to target a waypoint or anomaly
        /// (confirmed via decompile: <c>PositionTarget</c> is one of only
        /// four <c>ITargetable</c> implementers in the whole assembly,
        /// alongside <c>Vessel</c>/<c>CelestialBody</c>/
        /// <c>ModuleDockingNode</c>): nothing novel is being asked of the
        /// KSP API here. See <see cref="_poiTarget"/>'s own doc comment for
        /// why the instance is cached rather than reconstructed per call.</para>
        ///
        /// <para><b>The EVA arm.</b> <c>FlightGlobals.SetVesselTarget</c> ends in
        /// <c>ActiveVessel.targetObject = tgt</c>, which is never rerouted, so a
        /// target set while a kerbal is outside is the kerbal's and leaves with
        /// them. The read side compounds it: <c>KspHost.SolveClosestApproach</c>
        /// pairs the global <c>fetch.VesselTarget</c> with the reported craft's
        /// orbit, so accepting the write would have the console showing an
        /// approach between two different craft.</para>
        /// </summary>
        public CommandResult SetTarget(TargetKind kind, string? vesselId, int? bodyIndex, double? lat, double? lon, uint? partId)
        {
            var fetch = FlightGlobals.fetch;
            if (fetch == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }

            var evaRefusal = EvaCommandRule.RefusalFor(
                ActiveVesselScope.SubstitutedForEva, EvaCommandRule.Target);
            if (evaRefusal != null)
            {
                return CommandResult.Fail(evaRefusal.Value.Code, evaRefusal.Value.Detail);
            }

            if (kind == TargetKind.Vessel)
            {
                Vessel? found = null;
                foreach (var candidate in FlightGlobals.Vessels)
                {
                    if (candidate != null && string.Equals(candidate.id.ToString(), vesselId, StringComparison.OrdinalIgnoreCase))
                    {
                        found = candidate;
                        break;
                    }
                }
                if (found == null)
                {
                    return CommandResult.Fail(CommandErrorCode.NotFound);
                }
                Choose(fetch, found);
                return CommandResult.Ok();
            }

            if (kind == TargetKind.Part)
            {
                // A docking port: find the owning vessel by guid, then the
                // ModuleDockingNode whose part.flightID matches. NotFound when
                // the vessel is unknown; NotClearToProceed when it's not loaded or is
                // packed (a packed vessel counts as loaded, but KSP ignores a port
                // target on it, and getting closer unpacks it);
                // Range when the vessel has no port with that flightID.
                if (string.IsNullOrEmpty(vesselId) || partId == null)
                {
                    return CommandResult.Fail(CommandErrorCode.NotFound);
                }
                Vessel? owner = null;
                foreach (var candidate in FlightGlobals.Vessels)
                {
                    if (candidate != null && string.Equals(candidate.id.ToString(), vesselId, StringComparison.OrdinalIgnoreCase))
                    {
                        owner = candidate;
                        break;
                    }
                }
                if (owner == null)
                {
                    return CommandResult.Fail(CommandErrorCode.NotFound);
                }
                var rangeRefusal = PartTargetRule.RefusalFor(owner.loaded, owner.packed);
                if (rangeRefusal != null)
                {
                    return CommandResult.Fail(rangeRefusal.Value.Code, rangeRefusal.Value.Detail);
                }
                ModuleDockingNode? node = null;
                foreach (var candidate in owner.FindPartModulesImplementing<ModuleDockingNode>())
                {
                    if (candidate != null && candidate.part != null && candidate.part.flightID == partId.Value)
                    {
                        node = candidate;
                        break;
                    }
                }
                if (node == null)
                {
                    return CommandResult.Fail(CommandErrorCode.Range);
                }
                Choose(fetch, node);
                return CommandResult.Ok();
            }

            if (kind == TargetKind.Body)
            {
                var bodies = FlightGlobals.Bodies;
                if (bodyIndex == null || bodyIndex.Value < 0 || bodyIndex.Value >= bodies.Count)
                {
                    return CommandResult.Fail(CommandErrorCode.NotFound);
                }
                Choose(fetch, bodies[bodyIndex.Value]);
                return CommandResult.Ok();
            }

            if (kind == TargetKind.Position)
            {
                var bodies = FlightGlobals.Bodies;
                if (bodyIndex == null || bodyIndex.Value < 0 || bodyIndex.Value >= bodies.Count
                    || lat == null || lon == null)
                {
                    return CommandResult.Fail(CommandErrorCode.NotFound);
                }
                var body = bodies[bodyIndex.Value];
                _poiTarget ??= new PositionTarget("POI");
                _poiTarget.Update(body, lat.Value, lon.Value);
                Choose(fetch, _poiTarget);
                return CommandResult.Ok();
            }

            return CommandResult.Fail(CommandErrorCode.NotFound);
        }

        private static void Choose(FlightGlobals fetch, ITargetable? target) =>
            CraftTarget.Choose(target, ActiveVesselScope.Focused, chosen => fetch.SetVesselTarget(chosen));

        /// <summary>
        /// Same call and so the same EVA arm as <see cref="SetTarget"/>: a clear
        /// issued while a kerbal is outside clears the Kerbal's target, and the
        /// craft's is untouched behind it.
        /// </summary>
        public CommandResult ClearTarget()
        {
            var fetch = FlightGlobals.fetch;
            if (fetch == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }
            var refusal = EvaCommandRule.RefusalFor(
                ActiveVesselScope.SubstitutedForEva, EvaCommandRule.Target);
            if (refusal != null)
            {
                return CommandResult.Fail(refusal.Value.Code, refusal.Value.Detail);
            }
            Choose(fetch, null);
            return CommandResult.Ok();
        }

        /// <summary>
        /// Sim-meta, not vessel-scoped -- <c>TimeWarp.SetRate</c> is a static
        /// call, safe with or without an active vessel. Negative indices are
        /// already rejected upstream by
        /// <see cref="VesselCommandProvider.HandleSetWarpIndex"/>; this is
        /// the only place the real upper bound is known
        /// (<c>TimeWarp.fetch.warpRates.Length</c> -- the live rate table,
        /// which differs between on-rails and physics warp and isn't a fixed
        /// contract-side constant), so the design table's <c>CommandResult | CommandErrorCode.Range</c>
        /// (§3) is enforced here rather than passed to <c>TimeWarp.SetRate</c>.
        ///
        /// <para><b>And the rate the game settled on is read back.</b> It
        /// clamps the index, and then <c>setRate</c> runs
        /// <c>getMaxOnRailsRateIdx</c> against the body's altitude limit (and a
        /// kerbal on a ladder, and the physics ceiling) and posts its own screen
        /// message. Returning <c>Ok()</c> regardless reported 100,000x at 20 km
        /// over Kerbin as a success while the game warped at 1x. See
        /// <see cref="WarpRateOutcome"/> for why the answer is read after rather
        /// than asked before.</para>
        /// </summary>
        public CommandResult SetWarp(int index)
        {
            var warpRates = TimeWarp.fetch?.warpRates;
            if (warpRates == null || index < 0 || index >= warpRates.Length)
            {
                return CommandResult.Fail(CommandErrorCode.Range);
            }
            TimeWarp.SetRate(index, instant: true);

            var settled = TimeWarp.CurrentRateIndex;
            var settledRate = settled >= 0 && settled < warpRates.Length
                ? warpRates[settled]
                : TimeWarp.CurrentRate;
            return WarpRateOutcome.Refusal(index, settled, warpRates[index], settledRate)
                ?? CommandResult.Ok();
        }

        /// <summary>
        /// Sim-meta, not vessel-scoped -- <c>FlightDriver.SetPause</c> is a static call.
        ///
        /// <para>Pausing is refused outside the flight scene with
        /// <see cref="CommandErrorCode.WrongScene"/>: it freezes
        /// <c>Time.timeScale</c> and locks every control but the pause menu's,
        /// and only the flight scene's own pause menu gives the operator a way
        /// back. Unpausing is allowed from any scene, so a pause left behind by
        /// a scene change can still be undone.</para>
        /// </summary>
        public CommandResult SetPause(bool paused)
        {
            if (paused && HighLogic.LoadedScene != GameScenes.FLIGHT)
            {
                return CommandResult.Fail(
                    CommandErrorCode.WrongScene,
                    $"the game is in the {GameWords.Phrase(HighLogic.LoadedScene)} scene");
            }
            FlightDriver.SetPause(paused);
            return CommandResult.Ok();
        }

        private static CommandResult WithActionGroups(Func<ActionGroupList, CommandResult> action)
        {
            var vessel = ActiveVesselScope.Current;
            if (vessel == null || vessel.ActionGroups == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }
            return action(vessel.ActionGroups);
        }
    }
}
