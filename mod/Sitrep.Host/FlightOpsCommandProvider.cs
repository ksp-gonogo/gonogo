using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// KSP-free command-handling logic for the game-level flight-ops commands
    /// (<c>ksp.*</c>): the command-side twin of the <c>ksp</c> uplink's
    /// read topics. Each <c>Handle*</c> method is the exact delegate
    /// <c>Gonogo.KSP.FlightOpsUplink.Register</c> hands to
    /// <see cref="IUplinkHost.AddCommandHandler{TArgs,TResult}"/>: parse the
    /// already-typed args, do any check that doesn't need live game state, then
    /// call the one matching <see cref="IFlightOpsActuator"/> method. No
    /// KSP/Unity type appears here: every check that needs live state (is a
    /// revert currently available, does a vessel id resolve, is there an active
    /// vessel) is the actuator's job and comes back as a typed
    /// <see cref="CommandResult.ErrorCode"/>.
    ///
    /// <para>These commands are game-level/player/scene actions, not uplinks to
    /// a craft, so they are declared <see cref="DelayRole.TrueNow"/>; see
    /// <c>FlightOpsUplink</c>'s command table.</para>
    /// </summary>
    public static class FlightOpsCommandProvider
    {
        public const string RevertToLaunchCommand = "ksp.revertToLaunch";
        public const string RevertToEditorCommand = "ksp.revertToEditor";
        public const string CloseFlightResultsCommand = "ksp.closeFlightResults";
        public const string ToTrackingStationCommand = "ksp.toTrackingStation";
        public const string ToSpaceCenterCommand = "ksp.toSpaceCenter";
        public const string SwitchVesselCommand = "ksp.switchVessel";
        public const string RecoverCommand = "ksp.recover";
        public const string RecoverVesselCommand = "ksp.recoverVessel";
        public const string LaunchCommand = "ksp.launch";
        public const string LaunchEditorCraftCommand = "ksp.launchEditorCraft";
        public const string QuicksaveCommand = "ksp.quicksave";
        public const string QuickloadCommand = "ksp.quickload";

        /// <summary>The commands that act on the game's scene or on a flight a game load would replace, and so are refused when sent from an older timeline.</summary>
        private static readonly HashSet<string> SceneOperations = new HashSet<string>(StringComparer.Ordinal)
        {
            RevertToLaunchCommand, RevertToEditorCommand, ToTrackingStationCommand, ToSpaceCenterCommand,
            SwitchVesselCommand, RecoverCommand, RecoverVesselCommand, LaunchCommand, LaunchEditorCraftCommand,
            QuicksaveCommand, QuickloadCommand,
        };

        /// <summary>Whether <paramref name="command"/> acts on the scene or on a flight a game load would replace.</summary>
        public static bool IsSceneOperation(string command) => SceneOperations.Contains(command);

        /// <summary>Runs <paramref name="run"/> unless a quickload is holding the game, when every other scene operation is refused.</summary>
        public static CommandResult UnlessLoadScheduled(IFlightOpsActuator actuator, Func<CommandResult> run) =>
            actuator.LoadScheduled
                ? CommandResult.Fail(CommandErrorCode.WrongState, "a quickload is running")
                : run();

        public static CommandResult<SaveWritten> HandleQuicksave(IFlightOpsActuator actuator, object? _) => actuator.Quicksave();

        public static CommandResult<LoadScheduled> HandleQuickload(IFlightOpsActuator actuator, QuickloadArgs args)
        {
            if (string.IsNullOrEmpty(args.SaveId))
            {
                return CommandResult<LoadScheduled>.Fail(CommandErrorCode.Range, "no save was named");
            }
            return actuator.Quickload(args.SaveId, args.RequestedBy ?? "");
        }

        public static CommandResult HandleRevertToLaunch(IFlightOpsActuator actuator, object? _) =>
            actuator.RevertToLaunch();

        /// <summary>
        /// Bridges the opaque <c>"vab"</c>/<c>"sph"</c> wire string to the
        /// KSP-free <see cref="EditorFacilityKind"/> here, before the actuator
        /// is ever called, an unrecognised facility is an out-of-range arg,
        /// rejected as <see cref="CommandErrorCode.Range"/> without touching the
        /// game (the same admission-gate split every arg-validated command in
        /// this contract uses).
        /// </summary>
        public static CommandResult HandleRevertToEditor(IFlightOpsActuator actuator, RevertToEditorArgs args)
        {
            var facility = ParseEditorFacility(args.Editor);
            if (facility == EditorFacilityKind.Unknown)
            {
                return CommandResult.Fail(CommandErrorCode.Range, EditorArgumentDetail("editor", args.Editor));
            }
            return actuator.RevertToEditor(facility);
        }

        private static string EditorArgumentDetail(string argument, string? given) =>
            string.IsNullOrWhiteSpace(given)
                ? "missing argument \"" + argument + "\": it must be \"vab\" or \"sph\""
                : "argument \"" + argument + "\" is \"" + given + "\": it must be \"vab\" or \"sph\"";

        public static CommandResult HandleCloseFlightResults(IFlightOpsActuator actuator, object? _) =>
            actuator.CloseFlightResults();

        public static CommandResult HandleToTrackingStation(IFlightOpsActuator actuator, object? _) =>
            actuator.ToTrackingStation();

        public static CommandResult HandleToSpaceCenter(IFlightOpsActuator actuator, object? _) =>
            actuator.ToSpaceCenter();

        /// <summary>
        /// A missing/empty vessel id can never resolve to a live vessel, so it
        /// fails fast as <see cref="CommandErrorCode.NotFound"/> here, mirroring
        /// <see cref="VesselCommandProvider.HandleTargetSet"/>'s null-id guard.
        /// A well-formed id that simply doesn't match a live vessel is the
        /// actuator's own <see cref="CommandErrorCode.NotFound"/> to return
        /// (it's the one with <c>FlightGlobals</c> in hand).
        /// </summary>
        public static CommandResult HandleSwitchVessel(IFlightOpsActuator actuator, SwitchVesselArgs args)
        {
            if (string.IsNullOrEmpty(args.VesselId))
            {
                return CommandResult.Fail(CommandErrorCode.NotFound);
            }
            return actuator.SwitchVessel(args.VesselId);
        }

        public static CommandResult HandleRecover(IFlightOpsActuator actuator, object? _) =>
            actuator.Recover();

        /// <summary>
        /// A missing/empty vessel id can never resolve to a saved vessel, so it
        /// fails as <see cref="CommandErrorCode.NotFound"/> here, as
        /// <see cref="HandleSwitchVessel"/> does; a well-formed id that matches
        /// no vessel is the actuator's own <see cref="CommandErrorCode.NotFound"/>.
        /// </summary>
        public static CommandResult HandleRecoverVessel(IFlightOpsActuator actuator, RecoverVesselArgs args)
        {
            if (args == null || string.IsNullOrEmpty(args.VesselId))
            {
                return CommandResult.Fail(CommandErrorCode.NotFound);
            }
            return actuator.RecoverVessel(args.VesselId);
        }

        /// <summary>
        /// Arg-gates a launch without touching KSP: an empty ship name can
        /// never resolve to a craft file
        /// (<see cref="CommandErrorCode.NotFound"/>), and an unrecognised
        /// facility is an out-of-range arg (<see cref="CommandErrorCode.Range"/>),
        /// both rejected here, before the actuator (the one with the scene /
        /// save folder / craft file in hand) is ever called. The
        /// <c>"VAB"</c>/<c>"SPH"</c> wire string bridges to the KSP-free
        /// <see cref="EditorFacilityKind"/> via the same
        /// <see cref="ParseEditorFacility"/> helper <see cref="HandleRevertToEditor"/>
        /// uses. A null crew list is normalised to empty (launch unmanned).
        ///
        /// <para>The sender's authority over the site is a declared gate
        /// (<see cref="LaunchAuthorityGate"/>), decided before this runs.</para>
        ///
        /// <para>Once the scene can launch, each <see cref="ILaunchHandler"/> in
        /// <paramref name="handlers"/> is offered the launch in order, and the
        /// first to return a result has performed it. With none claiming it, the
        /// actuator loads the craft file.</para>
        /// </summary>
        public static CommandResult HandleLaunch(IFlightOpsActuator actuator, LaunchArgs args, IEnumerable<object?>? handlers = null)
        {
            if (args == null || string.IsNullOrEmpty(args.ShipName))
            {
                return CommandResult.Fail(CommandErrorCode.NotFound);
            }
            var facility = ParseEditorFacility(args.Facility);
            if (facility == EditorFacilityKind.Unknown)
            {
                return CommandResult.Fail(CommandErrorCode.Range, EditorArgumentDetail("facility", args.Facility));
            }
            var crew = (IReadOnlyList<string>?)args.Crew ?? new List<string>();
            if (handlers != null)
            {
                var claimed = OfferLaunch(actuator, handlers, new LaunchRequest(
                    args.ShipName,
                    facility == EditorFacilityKind.Vab ? "VAB" : "SPH",
                    string.IsNullOrEmpty(args.Site) ? "LaunchPad" : args.Site,
                    crew));
                if (claimed != null)
                {
                    return claimed;
                }
            }
            return actuator.Launch(args.ShipName, facility, args.Site, crew);
        }

        /// <summary>
        /// The funds the first <see cref="ILaunchCostQuote"/> among
        /// <paramref name="handlers"/> says the launch of
        /// <paramref name="shipName"/> charges, or null when none answers and
        /// the craft file's own cost stands. A handler that throws gives no
        /// figure, and a negative or non-finite one is not a price.
        /// </summary>
        public static double? QuotedLaunchCost(IEnumerable<object?>? handlers, string shipName, string facility)
        {
            if (handlers == null)
            {
                return null;
            }
            foreach (var active in handlers)
            {
                if (!(active is ILaunchCostQuote quote))
                {
                    continue;
                }
                double? cost;
                try
                {
                    cost = quote.LaunchCost(shipName, facility);
                }
                catch (Exception)
                {
                    continue;
                }
                if (cost is double value && !double.IsNaN(value) && !double.IsInfinity(value) && value >= 0)
                {
                    return value;
                }
            }
            return null;
        }

        private static CommandResult? OfferLaunch(IFlightOpsActuator actuator, IEnumerable<object?> handlers, LaunchRequest request)
        {
            CommandResult? refusal = null;
            var checkedScene = false;
            foreach (var active in handlers)
            {
                if (!(active is ILaunchHandler handler))
                {
                    continue;
                }
                if (!checkedScene)
                {
                    checkedScene = true;
                    refusal = actuator.LaunchRefusal();
                }
                if (refusal != null)
                {
                    return refusal;
                }
                CommandResult? result;
                try
                {
                    result = handler.TryLaunch(request);
                }
                catch (Exception)
                {
                    return CommandResult.Fail(
                        CommandErrorCode.ModeUnavailable, handler.ProviderId + " could not start the launch");
                }
                if (result == null)
                {
                    continue;
                }
                if (result.Success)
                {
                    actuator.FollowLaunch();
                }
                return result;
            }
            return null;
        }

        /// <summary>
        /// Launches the craft the editor holds. There is nothing to arg-gate but
        /// the site, which the sender's authority gate has already judged; the
        /// actuator, which has the editor in hand, owns every other refusal.
        /// </summary>
        public static CommandResult HandleLaunchEditorCraft(IFlightOpsActuator actuator, LaunchEditorCraftArgs args) =>
            actuator.LaunchEditorCraft(string.IsNullOrEmpty(args?.Site) ? "LaunchPad" : args!.Site);

        private static EditorFacilityKind ParseEditorFacility(string? editor)
        {
            if (string.IsNullOrEmpty(editor))
            {
                return EditorFacilityKind.Unknown;
            }
            switch (editor!.Trim().ToLowerInvariant())
            {
                case "vab":
                    return EditorFacilityKind.Vab;
                case "sph":
                    return EditorFacilityKind.Sph;
                default:
                    return EditorFacilityKind.Unknown;
            }
        }
    }
}
