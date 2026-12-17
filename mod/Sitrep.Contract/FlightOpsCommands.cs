using System.Collections.Generic;
#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// Revert the flight back into the VAB or SPH. Takes the editor the flight
/// reverts back into. <see cref="Editor"/> is a small opaque string (<c>"vab"</c> or
/// <c>"sph"</c>, case-insensitive) rather than the KSP <c>EditorFacility</c>
/// enum; an unrecognised value fails with <see cref="CommandErrorCode.Range"/>
/// before the game is ever touched.
///
/// <para><c>ksp.revertToLaunch</c>, <c>ksp.closeFlightResults</c>, <c>ksp.toTrackingStation</c>,
/// <c>ksp.toSpaceCenter</c> and <c>ksp.recover</c> take no args (they operate on the current flight /
/// active vessel), so they have no arg type here.</para>
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("ksp.revertToEditor", Delay = DelayRole.TrueNow, AllowMetaVantage = true)]
public class RevertToEditorArgs
{
    /// <summary><c>"vab"</c> or <c>"sph"</c> (case-insensitive). Any other value yields <see cref="CommandResult.ErrorCode"/> <see cref="CommandErrorCode.Range"/>.</summary>
    [SitrepUnit(Units.Text)]
    public string Editor { get; set; } = "";
}

/// <summary>
/// Switch the flight to another tracked vessel. Takes the stable vessel id
/// (<c>vessel.id.ToString()</c>, the same id <see cref="SetTargetArgs.VesselId"/>
/// uses), never a roster array index. An empty id fails with
/// <see cref="CommandErrorCode.NotFound"/> before the game is ever touched.
/// Works from the flight scene, where it changes the active vessel, and from
/// the Space Center and the Tracking Station, where it saves and then loads the
/// vessel's flight. Refused with <see cref="CommandErrorCode.WrongScene"/> from
/// the editors and wherever there is no game to switch in (the main menu, the
/// loading screens), and with
/// <see cref="CommandErrorCode.NotClearToProceed"/> for a vessel that is not
/// tracked as ours.
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("ksp.switchVessel", Delay = DelayRole.TrueNow, AllowMetaVantage = true)]
public class SwitchVesselArgs
{
    /// <summary>The vessel to switch to: KSP's <c>Vessel.id</c> guid as a string, as <c>trackingStation.catalog</c> carries it.</summary>
    [SitrepUnit(Units.Id)]
    public string VesselId { get; set; } = "";
}

/// <summary>
/// Quickload a save: the quicksave slot or the save it replaced. It runs after a
/// short hold, once, against the save the operator confirmed, and takes the
/// whole game back to that save. What became of it arrives on
/// <c>ksp.gameLoaded</c>; the reply only says it was scheduled.
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("ksp.quickload", Payload = typeof(LoadScheduled), Delay = DelayRole.TrueNow, Summary = "Load the quicksave, or the save it replaced.", AllowMetaVantage = true)]
public class QuickloadArgs
{
    /// <summary>The <see cref="SaveSummary.SaveId"/> the operator confirmed. A file rewritten since then is refused with <see cref="CommandErrorCode.WrongState"/>.</summary>
    [SitrepUnit(Units.Id)]
    public string SaveId { get; set; } = "";

    /// <summary>The name of the screen asking, shown on <see cref="GameLoaded.RequestedBy"/>. A station's host fills it in; send <c>""</c> otherwise.</summary>
    [SitrepUnit(Units.Text)]
    public string RequestedBy { get; set; } = "";
}

/// <summary>
/// Recover a vessel standing at the Space Center by id, the way the Space
/// Center's own Recover button does: the game books the recovery refund, the
/// science and the crew's return exactly as it does for a flight recovery. A
/// vessel on a launch site is one of these. Fails with
/// <see cref="CommandErrorCode.WrongScene"/> outside the Space Center,
/// <see cref="CommandErrorCode.NotFound"/> for an id that matches no vessel,
/// and <see cref="CommandErrorCode.NotClearToProceed"/> for a vessel that is
/// not landed on the home world, is not tracked as ours, or in a game that
/// does not permit recovery.
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("ksp.recoverVessel", Delay = DelayRole.TrueNow, AllowMetaVantage = true)]
public class RecoverVesselArgs
{
    /// <summary>The vessel to recover: KSP's <c>Vessel.id</c> guid as a string, as <c>trackingStation.catalog</c> and a launch site's <c>padVesselId</c> carry it.</summary>
    [SitrepUnit(Units.Id)]
    public string VesselId { get; set; } = "";
}

/// <summary>
/// Launch the craft the editor currently holds, the way the editor's own Launch
/// button does: KSP runs its own part, size, mass, funds and facility checks
/// on it and refuses or asks the player itself. Refused with
/// <see cref="CommandErrorCode.WrongScene"/> outside an editor and with
/// <see cref="CommandErrorCode.NoVessel"/> when the editor holds no craft.
/// A success means the launch was started, not that KSP accepted the craft:
/// a check that needs an answer in the game is shown there.
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("ksp.launchEditorCraft", Delay = DelayRole.TrueNow)]
public class LaunchEditorCraftArgs
{
    /// <summary>
    /// The KSP launch site name to launch from, <c>"LaunchPad"</c> by default.
    /// Refused unless the sending command centre is in the same planetary
    /// system (a planet and its moons) as the site.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string Site { get; set; } = "LaunchPad";
}

/// <summary>
/// Load a saved craft onto a launch site. The craft
/// is identified by <see cref="ShipName"/> plus the <see cref="Facility"/> it
/// was saved from (<c>"VAB"</c> or <c>"SPH"</c>, case-insensitive); Gonogo
/// finds the <c>.craft</c> file itself, so a client never sends a file path.
/// An empty ship name fails with
/// <see cref="CommandErrorCode.NotFound"/> and an unrecognised facility with
/// <see cref="CommandErrorCode.Range"/>, before the game is ever touched.
///
/// <para><see cref="Crew"/> is an array of kerbal names (empty to launch
/// unmanned), each assigned to a free craft seat.</para>
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("ksp.launch", Delay = DelayRole.TrueNow)]
public class LaunchArgs
{
    /// <summary>
    /// The saved craft's name: its <c>.craft</c> file name without the
    /// extension, under the save's <c>Ships/VAB</c> or <c>Ships/SPH</c> folder.
    /// No such file fails with <see cref="CommandErrorCode.NotFound"/>.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string ShipName { get; set; } = "";

    /// <summary><c>"VAB"</c> or <c>"SPH"</c> (case-insensitive). Any other value yields <see cref="CommandResult.ErrorCode"/> <see cref="CommandErrorCode.Range"/>.</summary>
    [SitrepUnit(Units.Text)]
    public string Facility { get; set; } = "";

    /// <summary>
    /// The KSP launch site name to launch from, <c>"LaunchPad"</c> by default.
    /// Refused unless the sending command centre is in the same planetary
    /// system (a planet and its moons) as the site.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string Site { get; set; } = "LaunchPad";

    /// <summary>Kerbal names to seat, in order. Empty to launch unmanned.</summary>
    [SitrepUnit(Units.Text)]
    public List<string> Crew { get; set; } = new();
}
