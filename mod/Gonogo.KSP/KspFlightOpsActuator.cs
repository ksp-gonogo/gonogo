using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host;

namespace Gonogo.KSP
{
    /// <summary>
    /// The real <see cref="IFlightOpsActuator"/>: the KSP-actuation seam for
    /// the game-level flight-ops commands (<c>ksp.*</c>), wired to
    /// <c>FlightDriver</c>/<c>HighLogic</c>/<c>FlightGlobals</c>/<c>GameEvents</c>,
    /// confirmed against this KSP version's actual API shapes via decompile
    /// (see each method's comment for the specific call). Sibling of
    /// <see cref="KspVesselActuator"/> on the actuation side, and (like it)
    /// runs entirely on the Unity main thread: <see cref="ChannelEngine"/> is
    /// constructed with <c>executeCommandsOnMainThread: true</c>, so every
    /// command handler is drained on the main thread in <c>GonogoAddon.FixedUpdate</c>
    /// (see <see cref="KspVesselActuator"/>'s doc comment for the full
    /// marshaling story). Scene loads and revert calls must run there.
    ///
    /// <para>Every method returns a typed <see cref="CommandResult"/> failure
    /// rather than throwing when its precondition isn't met, matching the
    /// <see cref="IVesselActuator"/> fail-soft convention.</para>
    /// </summary>
    public sealed class KspFlightOpsActuator : IFlightOpsActuator
    {
        /// <summary>
        /// Reverts the flight to its on-the-pad launch state via
        /// <c>FlightDriver.RevertToLaunch()</c> (static, no args), gated on
        /// <c>FlightDriver.CanRevertToPostInit</c>: the same flag KSP's own
        /// pause menu reads to decide whether to draw the "Revert to Launch"
        /// button (see <c>Sitrep.Contract.RevertAvailability</c>'s field
        /// mapping). Unavailable → <see cref="CommandErrorCode.NotClearToProceed"/>
        /// rather than firing a revert KSP itself would refuse.
        ///
        /// <para>Refuses outside the flight scene
        /// (<see cref="CommandErrorCode.WrongScene"/>) before it reads any
        /// <c>FlightDriver</c> state. Leaving flight never clears the revert
        /// flags or the saved states behind them, so from the space centre they
        /// can still read as available for the previous flight, and the revert
        /// would then dereference a <c>FlightStateCache</c> that may be null or
        /// restore a stale save over the current one.</para>
        /// </summary>
        /// <inheritdoc />
        public bool LoadScheduled => KspQuicksaves.LoadScheduled;

        /// <inheritdoc />
        public CommandResult<SaveWritten> Quicksave() => KspQuicksaves.Quicksave();

        /// <inheritdoc />
        public CommandResult<LoadScheduled> Quickload(string saveId, string requestedBy) => KspQuicksaves.Quickload(saveId, requestedBy);

        /// <summary>
        /// Closes the game's Flight Results dialog through its own <c>Close()</c>, which also lifts the pause the dialog holds, when
        /// <c>isDisplaying</c> says it is up. Not scene-gated: the dialog is a singleton that reads false when absent.
        /// </summary>
        public CommandResult CloseFlightResults()
        {
            if (global::KSP.UI.Dialogs.FlightResultsDialog.isDisplaying)
            {
                global::KSP.UI.Dialogs.FlightResultsDialog.Close();
            }
            return CommandResult.Ok();
        }

        public CommandResult RevertToLaunch()
        {
            if (!HighLogic.LoadedSceneIsFlight)
            {
                return CommandResult.Fail(
                    CommandErrorCode.WrongScene, $"the game is in the {GameWords.Phrase(HighLogic.LoadedScene)} scene");
            }

            if (!FlightDriver.CanRevertToPostInit)
            {
                return CommandResult.Fail(
                    CommandErrorCode.NotClearToProceed,
                    Gates.RevertAvailableGate.LaunchDetail);
            }
            FlightDriver.RevertToLaunch();
            return CommandResult.Ok();
        }

        /// <summary>
        /// Reverts the flight back into the editor via
        /// <c>FlightDriver.RevertToPrelaunch(EditorFacility)</c>: the call
        /// KSP's own pause menu makes for its "Revert to VAB/SPH" buttons
        /// (restoring the pre-launch state), not <c>FlightDriver.ReturnToEditor</c>
        /// (which instead saves the current flight state and returns to the
        /// editor). Gated on <c>FlightDriver.CanRevertToPrelaunch</c>, the flag
        /// the pause menu reads for those same buttons (see
        /// <c>Sitrep.Contract.RevertAvailability</c>). The KSP-free
        /// <see cref="EditorFacilityKind"/> maps straight onto
        /// <c>EditorFacility.VAB</c>/<c>SPH</c> (matching ordinals).
        ///
        /// <para>Refuses outside the flight scene
        /// (<see cref="CommandErrorCode.WrongScene"/>) before it reads any
        /// <c>FlightDriver</c> state. Leaving flight never clears the revert
        /// flags or the saved states behind them, so from the space centre they
        /// can still read as available for the previous flight, and the revert
        /// would then dereference a <c>FlightStateCache</c> that may be null or
        /// restore a stale save over the current one.</para>
        /// </summary>
        public CommandResult RevertToEditor(EditorFacilityKind facility)
        {
            if (!HighLogic.LoadedSceneIsFlight)
            {
                return CommandResult.Fail(
                    CommandErrorCode.WrongScene, $"the game is in the {GameWords.Phrase(HighLogic.LoadedScene)} scene");
            }

            if (!FlightDriver.CanRevertToPrelaunch)
            {
                return CommandResult.Fail(
                    CommandErrorCode.NotClearToProceed,
                    Gates.RevertAvailableGate.EditorDetail);
            }

            EditorFacility kspFacility;
            switch (facility)
            {
                case EditorFacilityKind.Vab:
                    kspFacility = EditorFacility.VAB;
                    break;
                case EditorFacilityKind.Sph:
                    kspFacility = EditorFacility.SPH;
                    break;
                default:
                    return CommandResult.Fail(CommandErrorCode.Range);
            }

            FlightDriver.RevertToPrelaunch(kspFacility);
            return CommandResult.Ok();
        }

        /// <summary>
        /// Writes the save, then loads the tracking-station scene via
        /// <c>HighLogic.LoadScene(GameScenes.TRACKSTATION)</c>; refuses without
        /// loading anything when the write is forbidden, refused, or unproven.
        /// <see cref="SceneExitRule"/> owns the ordering and holds the whole
        /// account of why; this method holds the live reads it decides from.
        ///
        /// <para>It shipped as the bare <c>LoadScene</c> alone, which is not a
        /// scene change but a revert: the destination re-reads
        /// <c>persistent.sfs</c> and <c>Game.Load()</c> replaces the live world
        /// with it, while <c>ScenarioRunner</c> has already destroyed every live
        /// scenario module unharvested. Twice on the rig that cost 240,355
        /// seconds of universal time, the funds earned since the last write, and
        /// a construction queue.</para>
        ///
        /// <para>Three live reads. The two permission flags stock requires
        /// before it will even draw its own Tracking Station button
        /// (<c>Parameters.Flight.CanLeaveToTrackingStation</c> and
        /// <c>Parameters.SpaceCenter.CanGoInTrackingStation</c>).
        /// <c>FlightGlobals.ClearToSave()</c>, but only when there is a flight
        /// to judge: its first line dereferences <c>ActiveVessel</c> with no
        /// null check, and this command is legitimately issued from the space
        /// centre, where the arm does not apply and the save still must happen.
        /// And what <c>GamePersistence.SaveGame</c> returned, which is an empty
        /// string when <c>Parameters.Flight.CanAutoSave</c> is off; stock's own
        /// <c>PauseMenu.saveAndExit</c> ignores that.</para>
        ///
        /// <para>Refused with <see cref="CommandErrorCode.WrongScene"/> from any
        /// scene but flight and the space centre: the editors hold an unsaved
        /// craft that loading a scene would discard, and the Tracking Station
        /// is already there.</para>
        ///
        /// <para><c>SaveMode.BACKUP</c>, not the <c>OVERWRITE</c> stock's two
        /// exit buttons use: it rotates a timestamped copy of the existing
        /// <c>persistent.sfs</c> into <c>Backup/</c> first, as
        /// <c>FlightAutoSave</c> does. Overwriting is how a bad save becomes the
        /// only save, and this command's whole subject is losing save
        /// state.</para>
        /// </summary>
        public CommandResult ToTrackingStation()
        {
            var scene = HighLogic.LoadedScene;
            if (scene != GameScenes.FLIGHT && scene != GameScenes.SPACECENTER)
            {
                return CommandResult.Fail(
                    CommandErrorCode.WrongScene, $"the game is in the {GameWords.Phrase(scene)} scene");
            }

            var game = HighLogic.CurrentGame;
            var saveFolder = HighLogic.SaveFolder;
            if (game == null || string.IsNullOrEmpty(saveFolder))
            {
                // Without these two the save has nothing to write and nowhere to
                // write it, and GamePersistence's three-arg overload FABRICATES
                // a game rather than refusing. Refused here, so no scene is
                // loaded and no file is touched.
                return CommandResult.Fail(
                    CommandErrorCode.WrongScene, $"the game is in the {GameWords.Phrase(HighLogic.LoadedScene)} scene");
            }

            var flight = game.Parameters?.Flight;
            var spaceCentre = game.Parameters?.SpaceCenter;
            var destinationRefusal =
                (flight != null && !flight.CanLeaveToTrackingStation) ||
                (spaceCentre != null && !spaceCentre.CanGoInTrackingStation)
                    ? "this game does not permit going to the tracking station"
                    : null;

            string? notClearToSave;
            try
            {
                notClearToSave = NotClearToLeaveFlight();
            }
            catch (Exception ex)
            {
                // Fail-closed, matching ClearToSaveGate's own catch: a gate that
                // could not be asked is not a gate that passed, and the thing on
                // the other side of it is the operator's career.
                return CommandResult.Fail(
                    CommandErrorCode.NotClearToProceed,
                    "could not ask whether the flight is clear to save: " + ex.Message);
            }

            return SceneExitRule.SaveThenLeave(
                destinationRefusal,
                notClearToSave,
                () => GamePersistence.SaveGame("persistent", saveFolder, SaveMode.BACKUP),
                () => HighLogic.LoadScene(GameScenes.TRACKSTATION));
        }

        /// <summary>
        /// Returns to the space centre from the flight scene or the Tracking
        /// Station, the way stock's own buttons do:
        /// <c>AltimeterSliderButtons.returnToSpaceCenter</c> saves and loads
        /// <c>SPACECENTER</c> only when <c>ClearToSave()</c> is <c>CLEAR</c> and
        /// <c>Parameters.Flight.CanLeaveToSpaceCenter</c> is set, and does
        /// nothing otherwise; <c>SpaceTracking</c> gates its exit on
        /// <c>Parameters.TrackingStation.CanLeaveToSpaceCenter</c>. Both go
        /// through <see cref="SceneExitRule"/> rather than stock's
        /// <c>SaveMode.OVERWRITE</c>, for the reason
        /// <see cref="ToTrackingStation"/> gives, so an active flight is never
        /// ended without a proven save and a refusal that names KSP's arm.
        ///
        /// <para>Refused with <see cref="CommandErrorCode.WrongScene"/> from any
        /// other scene, the space centre itself included: there is nowhere to
        /// go, and the editors hold an unsaved craft this command has no right
        /// to discard.</para>
        /// </summary>
        public CommandResult ToSpaceCenter()
        {
            var scene = HighLogic.LoadedScene;
            if (scene != GameScenes.FLIGHT && scene != GameScenes.TRACKSTATION)
            {
                return CommandResult.Fail(
                    CommandErrorCode.WrongScene, $"the game is in the {GameWords.Phrase(scene)} scene");
            }

            var parameters = HighLogic.CurrentGame?.Parameters;
            var permitted = scene == GameScenes.FLIGHT
                ? parameters?.Flight == null || parameters.Flight.CanLeaveToSpaceCenter
                : parameters?.TrackingStation == null || parameters.TrackingStation.CanLeaveToSpaceCenter;
            var destinationRefusal = permitted ? null : "this game does not permit going to the space centre";

            return SaveThenLeaveTo(destinationRefusal, () => HighLogic.LoadScene(GameScenes.SPACECENTER));
        }

        /// <summary>
        /// The save-then-leave shared by the commands that start from a scene
        /// other than the flight scene's own checks: the game and save folder
        /// the write needs, the arm <c>ClearToSave</c> names while a flight is up,
        /// and <c>SaveMode.BACKUP</c>.
        /// </summary>
        private static CommandResult SaveThenLeaveTo(string? destinationRefusal, Action leave)
        {
            var saveFolder = HighLogic.SaveFolder;
            if (HighLogic.CurrentGame == null || string.IsNullOrEmpty(saveFolder))
            {
                return CommandResult.Fail(
                    CommandErrorCode.WrongScene, $"the game is in the {GameWords.Phrase(HighLogic.LoadedScene)} scene");
            }

            string? notClearToSave;
            try
            {
                notClearToSave = NotClearToLeaveFlight();
            }
            catch (Exception ex)
            {
                return CommandResult.Fail(
                    CommandErrorCode.NotClearToProceed,
                    "could not ask whether the flight is clear to save: " + ex.Message);
            }

            return SceneExitRule.SaveThenLeave(
                destinationRefusal,
                notClearToSave,
                () => GamePersistence.SaveGame("persistent", saveFolder, SaveMode.BACKUP),
                leave);
        }

        /// <summary>
        /// Which <c>ClearToSaveStatus</c> arm refuses the write, in the game's
        /// own words, or null when the flight is clear or when there is no
        /// flight to judge.
        ///
        /// <para>Deliberately not <see cref="ActiveVesselScope"/>, for the same
        /// reason <c>ClearToSaveGate</c> gives: this guards
        /// <c>FlightGlobals.ClearToSave()</c>, which judges whatever KSP itself
        /// has active. Asking about the craft while stock answers about the
        /// kerbal would make the gate disagree with the thing it quotes, and a
        /// kerbal on a ladder is one of the five arms.</para>
        /// </summary>
        private static string? NotClearToLeaveFlight()
        {
            if (!HighLogic.LoadedSceneIsFlight ||
                FlightGlobals.fetch == null ||
                FlightGlobals.ActiveVessel == null)
            {
                return null;
            }
            return FlightGlobals.ClearToSave() == ClearToSaveStatus.CLEAR ? null : GameWords.CantSaveNow;
        }

        /// <summary>
        /// Makes the vessel with the given stable id the one being flown. The
        /// opaque <paramref name="vesselId"/> is resolved server-side by scanning
        /// <c>FlightGlobals.Vessels</c> and matching <c>vessel.id.ToString()</c>,
        /// the identical resolution <see cref="KspVesselActuator.SetTarget"/>
        /// uses, so the client never needs (or supplies) a live roster index.
        /// Refused in the editors and in any scene with no game to switch in, the
        /// main menu and the loading screens (<see cref="CommandErrorCode.WrongScene"/>),
        /// before anything is touched.
        ///
        /// <para>In flight, <c>FlightGlobals.SetActiveVessel(Vessel)</c>:
        /// <c>setActiveVessel</c> switches on <c>FlightGlobals.ClearToSave()</c>
        /// arm by arm, then adds one more refusal for a vessel that is not
        /// <c>DiscoveryLevels.Owned</c>. A <c>false</c> return discards which of
        /// the six it was, so the arm is read back here to name it.
        /// <c>SetActiveVessel</c> is a flight-scene call: from the space centre it
        /// throws partway through, after it has already begun moving the craft,
        /// and leaves it in a state the game never produces (landed, yet moving
        /// over the ground at speed and not rotating with the body).</para>
        ///
        /// <para>In the Tracking Station, the Fly button's own path:
        /// <c>SpaceTracking.FlyVessel</c> saves, then
        /// <c>FlightDriver.StartAndFocusVessel("persistent", index)</c>, with the
        /// index taken from the flight state the save just wrote. A vessel that is
        /// not <c>DiscoveryLevels.Owned</c> is refused (stock posts a screen
        /// message and does nothing), as is a game where
        /// <c>Parameters.TrackingStation.CanFlyVessel</c> is off or that is a
        /// mission builder, the two cases stock hides or ignores the button. The
        /// load goes through <see cref="SceneExitRule"/> exactly as the scene
        /// exits do.</para>
        ///
        /// <para>From the Space Center, where stock's Fly marker takes the same
        /// save-then-load (<c>KSCVesselMarkers.FlyVessel</c>), it is the same path
        /// with the same refusals. The editors are refused: stock has no way to
        /// fly an existing vessel from them.</para>
        /// </summary>
        public CommandResult SwitchVessel(string vesselId)
        {
            var scene = HighLogic.LoadedScene;
            var inFlight = HighLogic.LoadedSceneIsFlight;
            if (!inFlight && scene != GameScenes.SPACECENTER && scene != GameScenes.TRACKSTATION)
            {
                return CommandResult.Fail(
                    CommandErrorCode.WrongScene, $"the game is in the {GameWords.Phrase(scene)} scene");
            }

            var fetch = FlightGlobals.fetch;
            if (fetch == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }

            Vessel? found = null;
            foreach (var candidate in FlightGlobals.Vessels)
            {
                if (candidate != null && string.Equals(candidate.id.ToString(), vesselId, StringComparison.OrdinalIgnoreCase))
                {
                    found = candidate;
                    break;
                }
            }
            // A destroyed craft stays listed for a while, but no save holds it
            if (found == null || found.state == Vessel.State.DEAD)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound);
            }

            if (inFlight)
            {
                // For a craft that is not loaded the game saves and reloads, naming it by
                // its place in the live list, and the save drops destroyed craft. The reload
                // is only queued when the call returns, so the place can still be corrected.
                // No place is negative, so a value still -1 means no reload was queued
                var reported = ActiveVesselScope.Current;
                var focus = FlightDriver.FocusVesselAfterLoad;
                FlightDriver.FocusVesselAfterLoad = -1;
                var switched = FlightGlobals.SetActiveVessel(found);
                if (FlightDriver.FocusVesselAfterLoad == -1)
                {
                    FlightDriver.FocusVesselAfterLoad = focus;
                }
                else
                {
                    var index = SavedIndexOf(FlightDriver.FlightStateCache, found);
                    if (index < 0)
                    {
                        // The queued reload cannot be withdrawn, so it goes back to the craft mission control was reporting
                        var back = reported == null ? -1 : SavedIndexOf(FlightDriver.FlightStateCache, reported);
                        if (back >= 0)
                        {
                            FlightDriver.FocusVesselAfterLoad = back;
                        }
                        return NotInTheSave();
                    }
                    FlightDriver.FocusVesselAfterLoad = index;
                }
                return switched
                    ? CommandResult.Ok()
                    : CommandResult.Fail(CommandErrorCode.NotClearToProceed, SwitchRefusalReason(found));
            }

            if (found.DiscoveryInfo != null && found.DiscoveryInfo.Level != DiscoveryLevels.Owned)
            {
                return CommandResult.Fail(CommandErrorCode.NotClearToProceed, "the vessel is not tracked as ours");
            }

            var game = HighLogic.CurrentGame;
            var flyRefusal =
                (game != null && game.Mode == Game.Modes.MISSION_BUILDER) ||
                (game?.Parameters?.TrackingStation != null && !game.Parameters.TrackingStation.CanFlyVessel)
                    ? "this game does not permit flying a vessel from here"
                    : null;

            var missing = false;
            var left = SaveThenLeaveTo(
                flyRefusal,
                () =>
                {
                    var index = SavedIndexOf(HighLogic.CurrentGame, found);
                    if (index < 0)
                    {
                        missing = true;
                        return;
                    }
                    FlightDriver.StartAndFocusVessel("persistent", index);
                });
            return missing ? NotInTheSave() : left;
        }

        private static int SavedIndexOf(Game saved, Vessel vessel) =>
            SavedVesselIndex.Of(saved.flightState.protoVessels.Select(proto => proto.vesselID), vessel.id);

        private static CommandResult NotInTheSave() =>
            CommandResult.Fail(CommandErrorCode.NotFound, "the save does not hold that vessel");

        /// <summary>
        /// Which of <c>setActiveVessel</c>'s refusals it was, read back after the
        /// bare <c>false</c>.
        ///
        /// <para>Read back rather than pre-checked: a pre-check would be a second
        /// evaluation that can disagree with the one that actually decided, and
        /// this runs only on the branch that already refused. A read that throws
        /// (no flight scene) loses part of a sentence, never the refusal.</para>
        /// </summary>
        private static string SwitchRefusalReason(Vessel vessel)
        {
            try
            {
                if (vessel.DiscoveryInfo != null && vessel.DiscoveryInfo.Level != DiscoveryLevels.Owned)
                {
                    return "the vessel is not tracked as ours";
                }
                var clear = FlightGlobals.ClearToSave();
                return clear == ClearToSaveStatus.CLEAR ? "" : GameWords.Phrase(clear);
            }
            catch (Exception)
            {
                return "";
            }
        }

        /// <summary>
        /// Recovers the active vessel by firing
        /// <c>GameEvents.OnVesselRecoveryRequested.Fire(vessel)</c>,
        /// the exact call KSP's own recover button makes (decompile-confirmed
        /// against the stock recovery-request path). That path first checks the
        /// vessel is in a recoverable state (<c>FlightGlobals.ClearToSave()</c>
        /// returns <c>ClearToSaveStatus.CLEAR</c>) and that the current game
        /// permits leaving to the space center
        /// (<c>Parameters.Flight.CanLeaveToSpaceCenter</c>); both gates are
        /// mirrored here so recovery is never requested when KSP itself would
        /// refuse it: a failed gate returns
        /// <see cref="CommandErrorCode.NotClearToProceed"/> rather than firing a
        /// destructive recovery, carrying which of
        /// <c>ClearToSaveStatus</c>'s five reachable arms it was.
        ///
        /// <para><b>Not refused while a kerbal is outside the craft.</b> The game goes
        /// ahead and recovers the craft's own crew, which is the player's call to
        /// make: <c>FlightEVA</c> took the kerbal out of the part's crew on the way
        /// out, so the recovery does not include them and they are left as a
        /// one-part EVA vessel with nothing to board. The widget that sends this
        /// command says who would be left. <c>FlightGlobals.ClearToSave()</c> reads
        /// KSP's own active vessel in every arm, so with a kerbal focused it judges
        /// the kerbal, not the craft.</para>
        ///
        /// <para>The <c>ClearToSave</c> gate below is the question stock's own button
        /// asks.</para>
        /// </summary>
        public CommandResult Recover()
        {
            var vessel = ActiveVesselScope.Current;
            if (vessel == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }

            var clear = FlightGlobals.ClearToSave();
            if (clear != ClearToSaveStatus.CLEAR)
            {
                return CommandResult.Fail(CommandErrorCode.NotClearToProceed, GameWords.Phrase(clear));
            }

            if (!vessel.IsRecoverable)
            {
                return CommandResult.Fail(CommandErrorCode.NotClearToProceed, GameWords.NotRecoverable);
            }

            var game = HighLogic.CurrentGame;
            if (game?.Parameters?.Flight != null && !game.Parameters.Flight.CanLeaveToSpaceCenter)
            {
                return CommandResult.Fail(
                    CommandErrorCode.NotClearToProceed,
                    "this game does not permit leaving to the space center");
            }

            GameEvents.OnVesselRecoveryRequested.Fire(vessel);
            return CommandResult.Ok();
        }

        /// <summary>
        /// Recovers a vessel standing at the Space Center by its id, with the
        /// call the Space Center's own Recover button makes
        /// (<c>ShipConstruction.RecoverVesselFromFlight</c> over the save's
        /// flight state, then a save): it fires <c>onVesselRecovered</c>, which
        /// is where stock books the recovery refund, the science and the
        /// crew's return, then removes the vessel from the save so the pad
        /// reads clear.
        ///
        /// <para>Refuses outside the Space Center, for an id that matches no
        /// vessel, for a vessel that is not landed on the home world or not
        /// tracked as ours, and in a game that bars recovery. The active
        /// vessel is <see cref="Recover"/>'s: stock recovers it by loading the
        /// Space Center first.</para>
        /// </summary>
        public CommandResult RecoverVessel(string vesselId)
        {
            var scene = HighLogic.LoadedScene;
            if (scene != GameScenes.SPACECENTER)
            {
                return CommandResult.Fail(
                    CommandErrorCode.WrongScene, $"the game is in the {GameWords.Phrase(scene)} scene");
            }

            var game = HighLogic.CurrentGame;
            if (game?.flightState == null || FlightGlobals.fetch == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }

            if (game.Mode == Game.Modes.MISSION_BUILDER)
            {
                return CommandResult.Fail(
                    CommandErrorCode.NotClearToProceed, "this game does not permit recovering a vessel");
            }

            Vessel? found = null;
            foreach (var candidate in FlightGlobals.Vessels)
            {
                if (candidate != null && string.Equals(candidate.id.ToString(), vesselId, StringComparison.OrdinalIgnoreCase))
                {
                    found = candidate;
                    break;
                }
            }
            if (found == null || found.protoVessel == null)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound);
            }

            if (found.DiscoveryInfo != null && found.DiscoveryInfo.Level != DiscoveryLevels.Owned)
            {
                return CommandResult.Fail(CommandErrorCode.NotClearToProceed, "the vessel is not tracked as ours");
            }

            if (!found.IsRecoverable)
            {
                return CommandResult.Fail(
                    CommandErrorCode.NotClearToProceed, "the vessel is not landed on the home world");
            }

            ShipConstruction.RecoverVesselFromFlight(found.protoVessel, game.flightState);
            GamePersistence.SaveGame("persistent", HighLogic.SaveFolder, SaveMode.OVERWRITE);
            return CommandResult.Ok();
        }

        /// <summary>
        /// The refusal for a launch while KSP still holds a vessel from an
        /// un-recovered prior flight, which wedges the game when a second craft
        /// is launched over it, or null when the world is clear.
        ///
        /// <para>Deliberately not <see cref="ActiveVesselScope"/>: the question is
        /// whether KSP has any vessel left in the world, not which one gonogo
        /// reports. This also runs in the space centre and editor, where there is
        /// no flight to have a scope for.</para>
        /// </summary>
        private static CommandResult? RefuseLeftoverVessel()
        {
            return FlightGlobals.ActiveVessel != null
                ? CommandResult.Fail(
                    CommandErrorCode.NotClearToProceed,
                    "a vessel from the last flight is still in the world")
                : null;
        }

        /// <summary>
        /// Loads a saved craft onto a launch site via
        /// <c>FlightDriver.StartWithNewLaunch(craftPath, flagUrl, site, manifest)</c>
        /// (decompile-confirmed signature), the same call KSP's own launch path
        /// makes. Runs directly on the main thread: <see cref="ChannelEngine"/>'s
        /// <c>executeCommandsOnMainThread: true</c> drains this handler in
        /// <c>GonogoAddon.FixedUpdate</c>: so no <c>Defer</c> wrapper is needed
        /// (KSP's scene loader is not re-entrant off the main thread).
        ///
        /// <para>Refuses unless the scene is the space center or an editor
        /// (<see cref="CommandErrorCode.WrongScene"/>), and refuses when an
        /// <c>ActiveVessel</c> from a prior flight still exists (launching over
        /// one wedges KSP into a frozen Flight scene:
        /// <see cref="CommandErrorCode.NotClearToProceed"/>). The craft
        /// path is rebuilt server-side from
        /// <c>&lt;AppRoot&gt;/saves/&lt;SaveFolder&gt;/Ships/&lt;facility&gt;/&lt;shipName&gt;.craft</c>;
        /// a missing save is <see cref="CommandErrorCode.NoVessel"/>, a missing
        /// craft file <see cref="CommandErrorCode.NotFound"/>.</para>
        ///
        /// <para>A <c>VesselCrewManifest</c> is always built from the craft node
        /// (even unmanned: passing null NREs inside
        /// <c>FlightDriver.setStartupNewVessel</c>, leaving a half-initialised
        /// Flight scene that spams NREs every frame); seats are populated only
        /// when crew names are supplied.</para>
        ///
        /// <para>Then KSP's own launch tests run, through
        /// <see cref="LaunchPreflight"/>, before the craft is placed. They used
        /// not to run at all, while the rollout cost was charged either way
        /// (<c>Funding.onVesselRollout</c>, with no floor at zero), so the
        /// console could put a craft on the pad the game's own button refuses
        /// and take the money for it.</para>
        ///
        /// <para>A success means the flight scene load was started, not that it
        /// has finished: the reply is sent before the scene changes. A
        /// <see cref="LaunchWatchdog"/> follows the load and logs the scene it
        /// reached, or the one it is stuck in after
        /// <see cref="LaunchWatchdog.TimeoutSeconds"/>.</para>
        ///
        /// <para>A craft whose parts do not resolve, or whose root KSP cannot
        /// locate, is refused before any of that, and a throw out of the save
        /// <c>StartWithNewLaunch</c> makes refuses this call only; see
        /// <see cref="LaunchRule"/>.</para>
        /// </summary>
        public CommandResult Launch(string shipName, EditorFacilityKind facility, string site, IReadOnlyList<string> crew)
        {
            var refusal = LaunchRefusal();
            if (refusal != null)
            {
                return refusal;
            }

            string facilityFolder;
            switch (facility)
            {
                case EditorFacilityKind.Vab:
                    facilityFolder = "VAB";
                    break;
                case EditorFacilityKind.Sph:
                    facilityFolder = "SPH";
                    break;
                default:
                    return CommandResult.Fail(CommandErrorCode.Range);
            }

            var saveFolder = HighLogic.SaveFolder;
            if (string.IsNullOrEmpty(saveFolder))
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }

            var craftPath = Path.Combine(KSPUtil.ApplicationRootPath, "saves");
            craftPath = Path.Combine(craftPath, saveFolder);
            craftPath = Path.Combine(craftPath, "Ships");
            craftPath = Path.Combine(craftPath, facilityFolder);
            craftPath = Path.Combine(craftPath, shipName + ".craft");
            if (!File.Exists(craftPath))
            {
                return CommandResult.Fail(CommandErrorCode.NotFound);
            }

            VesselCrewManifest manifest;
            ShipTemplate template;
            List<string> missingParts;
            ConfigNode? craftNode;
            var unavailableCrew = new List<string>();
            try
            {
                craftNode = ConfigNode.Load(craftPath);
                if (craftNode == null)
                {
                    return CommandResult.Fail(CommandErrorCode.NotFound);
                }
                manifest = VesselCrewManifest.FromConfigNode(craftNode);
                if (crew != null && crew.Count > 0)
                {
                    AssignCrew(manifest, crew, unavailableCrew);
                }
                // The same ShipTemplate stock's own launch builds from the same
                // node (KSCFacilityContextMenu.launchChecks): it is what carries
                // the mass, part count, size and cost the pre-flight tests
                // measure, and it needs no editor scene to compute them.
                template = new ShipTemplate();
                template.LoadShip(craftNode);
                missingParts = new List<string>();
                foreach (var partNode in craftNode.GetNodes("PART"))
                {
                    var name = CraftCatalogueBackend.PartNameFrom(partNode);
                    if (!string.IsNullOrEmpty(name) && PartLoader.getPartInfoByName(name) == null)
                    {
                        missingParts.Add(name);
                    }
                }
            }
            catch (Exception)
            {
                // The ONE genuine attempt-and-see refusal in this assembly. A
                // .craft is only known to be readable by reading it: a malformed
                // file, or one that names parts from a mod this install no longer
                // has, fails inside ConfigNode.Load or VesselCrewManifest with no
                // query that could have said so first. Everything else here is a
                // precheck, so ModeUnavailable means what it says only here.
                return CommandResult.Fail(
                    CommandErrorCode.ModeUnavailable, "the craft file could not be read");
            }

            var unresolved = LaunchRule.UnresolvedCraft(missingParts, template.rootPartNode != null);
            if (unresolved != null)
            {
                return unresolved;
            }

            // KSP's own launch tests, run before the craft is placed and before
            // the rollout cost is charged. See LaunchPreflight for the set, its
            // order, and which two of the ten are declared gates instead.
            var preflight = LaunchPreflight.FirstRefusal(LaunchPreflight.CraftChecks(
                template,
                manifest,
                facility == EditorFacilityKind.Vab ? EditorFacility.VAB : EditorFacility.SPH,
                craftPath,
                site,
                crew?.Count ?? 0,
                unavailableCrew));
            if (preflight != null)
            {
                return preflight;
            }

            // Stock's affordability test prices the craft from its file, which leaves out
            // what modules add to the cost, and the rollout charges it all.
            var unaffordable = LaunchRule.Unaffordable(
                craftNode == null ? (double?)null : CraftCatalogueBackend.CostWithModules(craftNode),
                Funding.Instance == null ? (double?)null : Funding.Instance.Funds);
            if (unaffordable != null)
            {
                return unaffordable;
            }

            var flagUrl = HighLogic.CurrentGame?.flagURL ?? "Squad/Flags/default";

            var placed = LaunchRule.Place(() => FlightDriver.StartWithNewLaunch(craftPath, flagUrl, site, manifest));
            if (placed.Success)
            {
                LaunchWatchdog.Begin();
            }
            return placed;
        }

        public CommandResult? LaunchRefusal()
        {
            if (HighLogic.LoadedScene != GameScenes.SPACECENTER &&
                HighLogic.LoadedScene != GameScenes.EDITOR)
            {
                return CommandResult.Fail(
                    CommandErrorCode.WrongScene, $"the game is in the {GameWords.Phrase(HighLogic.LoadedScene)} scene");
            }
            return RefuseLeftoverVessel();
        }

        public void FollowLaunch() => LaunchWatchdog.Begin();

        /// <summary>
        /// Launches what the editor holds through <c>EditorLogic.launchVessel</c>,
        /// the method the editor's Launch button calls, so KSP's own pre-flight
        /// tests (part count, size, mass, experimental parts, funds, facility,
        /// crew) run and refuse or ask in the game exactly as for a player.
        ///
        /// <para>A test the game offers no way past (part count, size, mass,
        /// experimental parts, funds, facility) is a refusal of this command.
        /// Otherwise a success means the launch was started: a test that needs
        /// the player's answer opens KSP's own dialog.</para>
        /// </summary>
        public CommandResult LaunchEditorCraft(string site)
        {
            if (HighLogic.LoadedScene != GameScenes.EDITOR)
            {
                return CommandResult.Fail(
                    CommandErrorCode.WrongScene, $"the game is in the {GameWords.Phrase(HighLogic.LoadedScene)} scene");
            }

            var editor = EditorLogic.fetch;
            if (editor == null || editor.ship == null || editor.ship.parts.Count == 0)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel, "the editor holds no craft");
            }

            var leftover = RefuseLeftoverVessel();
            if (leftover != null)
            {
                return leftover;
            }

            // launchVessel answers a failed test with a dialog in the game and
            // returns nothing, so the tests it cannot get past are asked first
            var blocked = LaunchPreflight.FirstBlockingRefusal(
                LaunchPreflight.EditorChecks(editor.ship, EditorDriver.editorFacility, site));
            if (blocked != null)
            {
                return blocked;
            }

            editor.launchVessel(site);
            return CommandResult.Ok();
        }

        /// <summary>
        /// Both ends of a launch and the planetary system each sits in: the
        /// centre's body as its source reported it (a crewed vessel's is its
        /// current sphere of influence, landed or not), and the site's host body.
        ///
        /// <para>The KSC pad and runway are <c>SpaceCenterFacility</c> entries and
        /// every other site is a <c>LaunchSite</c>, so both are asked, in the order
        /// <c>PSystemSetup.GetLaunchSiteDisplayName</c> asks them.</para>
        /// </summary>
        public LaunchReach ReachOf(string vantage, string site)
        {
            var reach = new LaunchReach();

            var registry = CommsCoreUplink.CommandCentres;
            if (registry != null)
            {
                foreach (var centre in registry.EnumerateActive())
                {
                    if (centre.Id == vantage)
                    {
                        reach.CentreName = centre.DisplayName;
                        reach.CentreSystem = SystemOf(BodyAt(centre.BodyIndex));
                        break;
                    }
                }
            }

            var setup = PSystemSetup.Instance;
            if (setup == null || string.IsNullOrEmpty(site))
            {
                return reach;
            }

            CelestialBody? body;
            var facility = setup.GetSpaceCenterFacility(site);
            if (facility != null)
            {
                body = facility.hostBody;
            }
            else
            {
                var launchSite = setup.GetLaunchSite(site);
                if (launchSite == null)
                {
                    return reach;
                }
                body = launchSite.Body;
            }
            reach.SiteName = GameWords.LaunchSiteName(site);
            reach.SiteSystem = SystemOf(body);
            return reach;
        }

        private static CelestialBody? BodyAt(int? index)
        {
            var bodies = FlightGlobals.Bodies;
            return index is int i && bodies != null && i >= 0 && i < bodies.Count ? bodies[i] : null;
        }

        private static SystemRoot? SystemOf(CelestialBody? body)
        {
            if (body == null)
            {
                return null;
            }

            var root = LaunchAuthority.SystemRootOf(body, b => b.referenceBody, b => b.isStar);
            if (root == null)
            {
                return null;
            }

            var index = FlightGlobals.Bodies.IndexOf(root);
            return index >= 0 ? new SystemRoot(index, root.bodyName, root.isStar) : null;
        }

        /// <summary>
        /// Seats <paramref name="crewNames"/> into the craft's free seats, in
        /// order: probing each part manifest's seats and skipping occupied
        /// ones. Kerbals that aren't in the roster or aren't
        /// <c>RosterStatus.Available</c> are skipped rather than blocking the
        /// launch: a crew list that names someone unavailable seats the rest
        /// instead of failing the whole launch. Each one skipped is added to
        /// <paramref name="unavailable"/> so a refusal can name them.
        /// </summary>
        private static void AssignCrew(
            VesselCrewManifest manifest, IReadOnlyList<string> crewNames, List<string> unavailable)
        {
            if (manifest == null || crewNames == null)
            {
                return;
            }
            var roster = HighLogic.CurrentGame?.CrewRoster;
            if (roster == null)
            {
                return;
            }

            var queue = new Queue<string>(crewNames);
            foreach (var partManifest in manifest.PartManifests)
            {
                if (partManifest == null)
                {
                    continue;
                }
                if (queue.Count == 0)
                {
                    return;
                }
                var existing = partManifest.GetPartCrew();
                if (existing == null)
                {
                    continue;
                }
                for (var i = 0; i < existing.Length && queue.Count > 0; i++)
                {
                    if (existing[i] != null)
                    {
                        continue;
                    }
                    var kerbalName = queue.Dequeue();
                    if (string.IsNullOrEmpty(kerbalName))
                    {
                        continue;
                    }
                    var kerbal = roster[kerbalName];
                    if (kerbal == null)
                    {
                        unavailable.Add(LaunchRule.UnavailableKerbal(kerbalName, null));
                        continue;
                    }
                    if (kerbal.rosterStatus != ProtoCrewMember.RosterStatus.Available)
                    {
                        unavailable.Add(LaunchRule.UnavailableKerbal(kerbalName, kerbal.rosterStatus.ToString()));
                        continue;
                    }
                    partManifest.AddCrewToSeat(kerbal, i);
                }
            }
        }
    }
}
