using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// Which editor a <c>ksp.revertToEditor</c> command targets: the KSP-free
    /// stand-in for KSP's own <c>EditorFacility</c>, so neither
    /// <see cref="FlightOpsCommandProvider"/> nor this assembly ever references
    /// a native KSP type. <see cref="Unknown"/> is the parse-fallback for an
    /// unrecognised wire value (the same <c>Unknown</c>-fallback convention
    /// every other enum in this contract uses); the ordinals of
    /// <see cref="Vab"/>/<see cref="Sph"/> deliberately match KSP's
    /// <c>EditorFacility.VAB</c>/<c>SPH</c> so the real actuator's mapping is a
    /// straight correspondence.
    /// </summary>
    public enum EditorFacilityKind
    {
        Unknown = 0,
        Vab = 1,
        Sph = 2,
    }

    /// <summary>
    /// The KSP-actuation seam for the game-level flight-ops commands
    /// (<c>ksp.*</c>): one method per command, taking already-parsed typed
    /// args and returning an already-typed <see cref="CommandResult"/>. The
    /// command-side twin of <see cref="IVesselActuator"/> for actions that are
    /// not craft actuation but scene/player/game-level operations (revert,
    /// scene load, active-vessel switch, recovery). <see cref="FlightOpsCommandProvider"/>
    /// (KSP-free, this assembly) does the arg-parsing/result-shaping and never
    /// touches KSP; <c>Gonogo.KSP.KspFlightOpsActuator</c> is the real
    /// implementation (<c>FlightDriver</c>/<c>HighLogic</c>/<c>FlightGlobals</c>/
    /// <c>GameEvents</c>), and <c>Sitrep.Host.Tests.FakeFlightOpsActuator</c> is
    /// what the provider's unit tests exercise: the same KSP-free/real-impl
    /// split <see cref="IVesselActuator"/>/<c>KspVesselActuator</c> already
    /// established.
    ///
    /// <para>Each method returns a typed failure (rather than throwing) when its
    /// precondition isn't met: no active vessel
    /// (<see cref="CommandErrorCode.NoVessel"/>), the revert/switch isn't
    /// currently available (<see cref="CommandErrorCode.ModeUnavailable"/>), or
    /// the referenced vessel didn't resolve
    /// (<see cref="CommandErrorCode.NotFound"/>): matching
    /// <see cref="IVesselActuator"/>'s fail-soft convention.</para>
    /// </summary>
    public interface IFlightOpsActuator
    {
        /// <summary>Whether a quickload is holding the game until it runs, during which every scene operation is refused.</summary>
        bool LoadScheduled { get; }

        CommandResult RevertToLaunch();

        CommandResult RevertToEditor(EditorFacilityKind facility);

        /// <summary>
        /// Closes the game's Flight Results dialog when it is up, which also lifts the pause it holds, and succeeds without doing anything when it is not.
        /// </summary>
        CommandResult CloseFlightResults();

        CommandResult ToTrackingStation();

        CommandResult ToSpaceCenter();

        CommandResult SwitchVessel(string vesselId);

        CommandResult Recover();

        /// <summary>Writes the quicksave slot, keeping the save it replaced as the previous quicksave.</summary>
        CommandResult<SaveWritten> Quicksave();

        /// <summary>Schedules a quickload of the save with <paramref name="saveId"/>, after a short hold.</summary>
        CommandResult<LoadScheduled> Quickload(string saveId, string requestedBy);

        /// <summary>
        /// Recovers the vessel whose <c>Vessel.id</c> is
        /// <paramref name="vesselId"/> from the Space Center, the vessel
        /// standing on a launch site included.
        /// </summary>
        CommandResult RecoverVessel(string vesselId);

        /// <summary>
        /// Loads a saved craft (<paramref name="shipName"/> saved from
        /// <paramref name="facility"/>) onto <paramref name="site"/>, seating
        /// <paramref name="crew"/> into free craft seats (empty = unmanned).
        /// Fails soft when the scene isn't the space center / an editor, an
        /// active vessel already exists, there's no active save, or the craft
        /// file is missing.
        /// </summary>
        CommandResult Launch(string shipName, EditorFacilityKind facility, string site, IReadOnlyList<string> crew);

        /// <summary>
        /// The refusal for any launch right now, or null when one may start: the
        /// scene must be the space center or an editor, and no vessel from a
        /// prior flight may still be in the world. <see cref="Launch"/> makes the
        /// same checks; an <see cref="ILaunchHandler"/> is asked only after these pass.
        /// </summary>
        CommandResult? LaunchRefusal();

        /// <summary>Follows a launch an <see cref="ILaunchHandler"/> started, as <see cref="Launch"/> follows its own.</summary>
        void FollowLaunch();

        /// <summary>
        /// Launches the craft the editor currently holds from
        /// <paramref name="site"/> through the editor's own launch path, so
        /// KSP's own launch checks run on it. Fails soft when the scene is not
        /// an editor, the editor holds no craft, or a vessel from the last
        /// flight is still in the world.
        /// </summary>
        CommandResult LaunchEditorCraft(string site);

        /// <summary>
        /// Reads both ends of a launch: the active command centre
        /// <paramref name="vantage"/> names, the launch site
        /// <paramref name="site"/> names, and the planetary system each is in.
        /// Reads only; <see cref="LaunchAuthority"/> decides.
        /// </summary>
        LaunchReach ReachOf(string vantage, string site);
    }
}
