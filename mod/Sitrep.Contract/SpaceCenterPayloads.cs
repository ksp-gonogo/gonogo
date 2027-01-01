#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif
using System.Collections.Generic;

namespace Sitrep.Contract;

/// <summary>
/// One launch site in the <c>spaceCenter.launchSites</c> channel: the stock
/// KSC pad and runway, any Making History sites, and any Kerbal Konstructs
/// sites, which is every launch site the game has registered.
///
/// <para>The channel is a bare array of these entries, not a wrapper object
/// and not a single KSC record: KSP has many launch sites, keyed by
/// <see cref="Name"/>. The whole payload is <c>null</c> (not an empty array)
/// when no sample has arrived yet, which tells "no data yet" apart from "zero
/// sites". It carries no <c>meta</c> of its own.</para>
///
/// <para>Kept at the home command centre, the one that holds the career ledger
/// (see <see cref="CommandCentreEntry"/>). A screen working from another
/// command centre, which is its vantage, sees a change after the signal delay
/// from home to that centre, and at once when both are on the ground
/// network.</para>
/// <internal>
/// The registered sites are KSP's <c>PSystemSetup.Instance.LaunchSites</c>.
/// Produced by <c>Sitrep.Host.SpaceCenterViewProvider.BuildLaunchSites</c>.
/// Typing-only mirror of the per-site dict the provider emits;
/// <c>JsonWriter</c> walks that live tree. Kerbal Konstructs registers its
/// sites through the public <c>AddLaunchSite</c> API, so enumerating that one
/// list covers all three sources with no reflection and no hard KK link.
/// </internal>
/// </summary>
/// <category>Space center</category>
[SitrepContract]
[SitrepTopic("spaceCenter.launchSites", isArray: true, DisplayName = "Launch sites")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class LaunchSiteEntry
{
    /// <summary>Internal launch-site id (<c>LaunchSite.name</c>): the stable key used with <c>PSystemSetup</c>'s lookup APIs; null when the live game hasn't populated it.</summary>
    [SitrepUnit(Units.Text)]
    public string? Name { get; set; }

    /// <summary>Human-facing display name, as the game's own screens show it in the player's language, or the site's <c>name</c> when the game has none it can resolve.</summary>
    [SitrepUnit(Units.Text)]
    public string? DisplayName { get; set; }

    /// <summary>Which editor this site launches from (the pad-vs-runway distinction) as the <c>EditorFacility</c> enum name (<c>"None"</c>/<c>"VAB"</c>/<c>"SPH"</c>); a VAB site is a pad, an SPH site a runway.</summary>
    [SitrepUnit(Units.Text)]
    public string? EditorFacility { get; set; }

    /// <summary>Index of the body this site sits on among the bodies <c>trackingStation.bodies</c> lists; null when absent or unresolved (never a sentinel like -1).</summary>
    [SitrepUnit(Units.Id)]
    public int? BodyIndex { get; set; }

    /// <summary>Latitude of the site's spawn point on its body (<c>LaunchSite.SpawnPoint</c>); null when the site has no set spawn coordinate (never a fabricated <c>0</c>). Pairs with <see cref="Longitude"/> to give the site a location for the command-delay geometry (a launch is a command to this location).</summary>
    [SitrepUnit(Units.Degrees)]
    public double? Latitude { get; set; }

    /// <summary>Longitude of the site's spawn point on its body; null when the site has no set spawn coordinate. Pairs with <see cref="Latitude"/>.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? Longitude { get; set; }

    /// <summary>Whether this is a stock KSP launch site (<c>PSystemSetup.IsStockLaunchSite</c>), false for Making History / Kerbal Konstructs sites.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? IsStock { get; set; }

    /// <summary>Whether a vessel holds this site, by the rule the game's own launch admission applies: a saved vessel, active or not, whose landed-at site matches this one, debris excepted. Holds in any scene. True exactly when a launch from here would be refused as occupied; null when the save's vessel list is not loaded.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? PadOccupied { get; set; }

    /// <summary>Name of the vessel holding this site (<see cref="PadOccupied"/> true), the one the game names in its own refusal; null when the site is clear or occupancy is unknown.</summary>
    [SitrepUnit(Units.Text)]
    public string? PadVesselTitle { get; set; }

    /// <summary>Id of the vessel holding this site (<see cref="PadOccupied"/> true): KSP's <c>Vessel.id</c> guid as a string, as <c>trackingStation.catalog</c> carries it, the id <c>ksp.recoverVessel</c> takes. Null when the site is clear or occupancy is unknown.</summary>
    [SitrepUnit(Units.Id)]
    public string? PadVesselId { get; set; }

    /// <summary>Names of vehicles standing ready on this site that are not yet vessels of the game, such as one a career mod has rolled out to the pad and not launched. They do not hold the site: <see cref="PadOccupied"/> stays false and a launch from here is not refused on their account. An empty string stands for a vehicle whose name cannot be read; an empty array means none here; null when nothing installed reports them.</summary>
    [SitrepUnit(Units.Text)]
    public string[]? StandingVehicles { get; set; }

    /// <summary>The names of the only vehicles that can be launched from this site, where something installed limits launching to vehicles it has built: <c>ksp.launch</c> from here takes one of these names. An empty array means nothing can be launched from here now; null when nothing limits the site, and any saved craft of its editor may be launched.</summary>
    [SitrepUnit(Units.Text)]
    public string[]? LaunchableVehicles { get; set; }
}

/// <summary>
/// The single current KSP game
/// scene. <see cref="Scene"/> carries exactly one of the six strings
/// <c>{"Flight","SpaceCenter","Editor","TrackingStation","MainMenu","Other"}</c>:
/// KSP's <c>GameScenes</c> enum folded onto that fixed set, with any scene
/// outside the five named ones (<c>LOADING</c>, <c>PSYSTEM</c>,
/// <c>MISSIONBUILDER</c>, ...) mapped to <c>"Other"</c>.
///
/// <para>An object holding the scene and, in the editor, the launch site
/// picked there. The whole payload is <c>null</c> when no sample has arrived
/// yet. Its <c>meta</c> is on the
/// envelope. Never delayed: it is a fact
/// about the game, not a craft.</para>
/// <internal>
/// Produced by <c>Sitrep.Host.SpaceCenterViewProvider.BuildScene</c>;
/// typing-only mirror, not serialized itself.
/// </internal>
/// </summary>
/// <category>Space center</category>
/// <categoryDescription>
/// The space centre between flights: the current scene, the launch sites and points
/// of interest, the saved craft in each editor, and the parts the player can place.
/// </categoryDescription>
[SitrepContract]
[SitrepTopic("spaceCenter.scene", DisplayName = "Space centre scene")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class SpaceCenterScene
{
    /// <summary>The current scene, one of <c>"Flight"</c>/<c>"SpaceCenter"</c>/<c>"Editor"</c>/<c>"TrackingStation"</c>/<c>"MainMenu"</c>/<c>"Other"</c>.</summary>
    [SitrepUnit(Units.Text)]
    public string? Scene { get; set; }

    /// <summary>The launch site currently selected in the editor (<c>EditorLogic.launchSiteName</c>). Null outside the editor scene, never a fabricated default.</summary>
    [SitrepUnit(Units.Text)]
    public string? LaunchSite { get; set; }
}

/// <summary>
/// One kerbal in the <c>spaceCenter.crewRoster</c> channel (the hired-crew
/// roster: KSP's <c>KerbalRoster.Crew</c>, owned crew that is either available
/// or currently assigned to a mission), and the same shape for every entry in
/// <see cref="AstronautComplexInfo.Applicants"/>: one shape for a kerbal
/// whether hired or still a candidate.
///
/// <para>The <c>spaceCenter.crewRoster</c> channel is a bare array of these
/// entries, one per crew member keyed by <see cref="Name"/>. The whole payload
/// is <c>null</c> (not an empty array) when no sample has arrived yet, which
/// tells "no data yet" apart from "zero crew".</para>
///
/// <para>Kept at the home command centre, like <see cref="LaunchSiteEntry"/>:
/// the one that holds the career ledger, so a screen working from another
/// command centre sees a change after the signal delay from home.</para>
/// <internal>
/// Produced by <c>Sitrep.Host.SpaceCenterViewProvider.BuildCrewRoster</c> /
/// <c>BuildAstronautComplex</c>. Typing-only mirror: the provider hand-builds
/// the dict and <c>JsonWriter</c> walks that live tree. LaunchDirector reads
/// the name, trait, level and availability pair; the Astronaut Complex also
/// groups by <c>Standing</c> and reads the stat set and role tooltip text.
/// </internal>
/// </summary>
/// <category>Crew</category>
/// <categoryDescription>
/// The kerbals: the roster and each one's standing, who is aboard a vessel or out
/// on EVA, and the applicants at the astronaut complex. Read here to list crew or
/// to say whether a kerbal is available, assigned, missing or dead.
/// </categoryDescription>
[SitrepContract]
[SitrepTopic("spaceCenter.crewRoster", isArray: true, DisplayName = "Crew roster")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CrewRosterEntry
{
    /// <summary>Kerbal name (<c>ProtoCrewMember.name</c>): the id the hire command resolves against the live applicant pool.</summary>
    [SitrepUnit(Units.Text)]
    public string? Name { get; set; }

    /// <summary>Specialisation (<c>ProtoCrewMember.trait</c>): <c>"Pilot"</c>/<c>"Engineer"</c>/<c>"Scientist"</c>/<c>"Tourist"</c>.</summary>
    [SitrepUnit(Units.Text)]
    public string? Trait { get; set; }

    /// <summary>Experience level (<c>ProtoCrewMember.experienceLevel</c>), 0 to 5 (0 for a fresh applicant).</summary>
    [SitrepUnit(Units.Count)]
    public int? ExperienceLevel { get; set; }

    /// <summary>
    /// Whether the kerbal can be assigned to a flight today.
    ///
    /// <para><b>Branch on this for a yes or no.</b> It is derived from
    /// <see cref="Standing"/>: only <c>Available</c> and <c>Applicant</c> can
    /// fly, so a standing added to <see cref="CrewStanding"/> later reads as
    /// unavailable here. An applicant counts as free because nothing blocks
    /// hiring one, but it is not yet crew: check <see cref="IsApplicant"/> before
    /// offering one a flight.</para>
    ///
    /// <para>A mod that knows better about a kerbal's availability, such as a
    /// career mod, may set it outright.</para>
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? Available { get; set; }

    /// <summary>
    /// Why the kerbal can't fly, in prose: <c>Assigned</c> reads "On mission",
    /// <c>Resting</c> reads "Standing down", and every other blocking standing
    /// reads its own name. Empty string when <see cref="Available"/> is true. A
    /// mod that knows better may set the wording.
    ///
    /// <para><b>No date, ever.</b> The end is on <see cref="StandingEndsAtUt"/>
    /// as a <c>ut</c> value, so the client formats it in its own calendar. This
    /// is the only text on the payload written as a sentence by the mod, so a
    /// client cannot reformat it.</para>
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? UnavailableReason { get; set; }

    /// <summary>
    /// The kerbal's standing, as the dashboard means it: the field to branch on.
    /// The reading of a mod that supplies its own where there is one, otherwise
    /// Gonogo's own rule applied to every axis KSP exposes (roster status,
    /// applicant and the stand-down flag).
    ///
    /// <para>The roster status alone is not enough: an applicant has none, and
    /// a kerbal standing down still reads <c>Available</c> there. See
    /// <see cref="CrewStanding"/>.</para>
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public CrewStanding? Standing { get; set; }

    /// <summary>
    /// When the kerbal's unavailability lapses, as universal time: the rest
    /// period's end for <c>Resting</c>, or whatever end the crew mod in use
    /// quotes. Absent when there is no scheduled end, which is most of the
    /// time.
    ///
    /// <para>Read with <see cref="UnavailableReason"/> to say why a kerbal cannot
    /// fly and until when. The two are separate fields so the client formats the
    /// date in its own calendar.</para>
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? StandingEndsAtUt { get; set; }

    /// <summary>
    /// <see cref="Standing"/>'s display label: its enum name, or
    /// <c>"Applicant"</c> for a hireable candidate. Text for an operator, never
    /// a branch: compare <see cref="Standing"/> instead.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? Situation { get; set; }

    /// <summary>
    /// KSP's own ordinal: <c>(int)ProtoCrewMember.rosterStatus</c>, typed to
    /// <see cref="KspRosterStatus"/>, whose members mirror KSP's numbering.
    ///
    /// <para>The game's field, unchanged; Gonogo's crew commands check against
    /// it. It is not the field to branch on: it reads <c>Available</c> for a
    /// kerbal standing down. Branch on <see cref="Standing"/>.</para>
    ///
    /// <para><c>null</c> for an applicant, and that is a real distinction
    /// rather than a missing value: an applicant is not in the roster, so it
    /// has no <c>RosterStatus</c> at all, and <see cref="Standing"/> carries
    /// <see cref="CrewStanding.Applicant"/> instead. Use
    /// <see cref="IsApplicant"/> to tell the two apart. Also <c>null</c> when
    /// the capture carried no status.</para>
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public KspRosterStatus? SituationOrdinal { get; set; }

    /// <summary>
    /// Whether the kerbal is standing down rather than on duty
    /// (<c>ProtoCrewMember.inactive</c>): KSP's own field, published beside the
    /// derived standing the way <see cref="SituationOrdinal"/> is.
    ///
    /// <para><b>Not the field to branch on.</b> It is one input to
    /// <see cref="Standing"/>: a kerbal standing down has roster status
    /// <c>Available</c>, and this flag is what turns that into
    /// <see cref="CrewStanding.Resting"/> with <see cref="Available"/> false.
    /// Present on every install.</para>
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? Inactive { get; set; }

    /// <summary>
    /// When the stand-down ends (<c>ProtoCrewMember.inactiveTimeEnd</c>), as
    /// universal time. Absent when <see cref="Inactive"/> is false, because the
    /// field then holds the end of an earlier rest that is already over.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? InactiveUntilUt { get; set; }

    /// <summary>
    /// Whether this entry is a hireable candidate
    /// (<c>ProtoCrewMember.type == KerbalType.Applicant</c>) rather than owned
    /// crew. Carried so a client never has to recognise the <c>"Applicant"</c>
    /// spelling of <see cref="Situation"/> to know which channel it is reading.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? IsApplicant { get; set; }

    /// <summary>Courage, 0 to 1 (<c>ProtoCrewMember.courage</c>), fixed when the kerbal is hired.</summary>
    [SitrepUnit(Units.Ratio)]
    [SitrepStatic]
    public double? Courage { get; set; }

    /// <summary>Stupidity, 0 to 1 (<c>ProtoCrewMember.stupidity</c>), fixed when the kerbal is hired.</summary>
    [SitrepUnit(Units.Ratio)]
    [SitrepStatic]
    public double? Stupidity { get; set; }

    /// <summary>Raw experience points (<c>ProtoCrewMember.experience</c>), 0 for a fresh applicant.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? Experience { get; set; }

    /// <summary>Progress toward the next rank, 0 to 1 (the computed <c>ProtoCrewMember.ExperienceLevelDelta</c>); <c>1</c> at max rank (5).</summary>
    [SitrepUnit(Units.Ratio)]
    public double? ExperienceLevelDelta { get; set; }

    /// <summary>The role's stock tooltip description (<c>ProtoCrewMember.experienceTrait.Description</c>): the exact string the in-game Astronaut Complex shows, sourced from <c>Traits.cfg</c>.</summary>
    [SitrepUnit(Units.Text)]
    public string? RoleDescription { get; set; }

    /// <summary>The role's current-rank effects text (<c>ProtoCrewMember.experienceTrait.DescriptionEffects</c>): rank-aware, it changes as the kerbal is promoted. Reflects this kerbal's own rank today only; there is no fetchable "effects at another rank" preview.</summary>
    [SitrepUnit(Units.Text)]
    public string? DescriptionEffects { get; set; }
}

/// <summary>
/// One craft file in the <c>spaceCenter.savedShips</c> channel, a saved VAB or
/// SPH design the player can launch, read from the save's craft folders.
///
/// <para>The channel is a bare array of these entries, one per <c>.craft</c>
/// file keyed by <see cref="File"/>. The whole payload is <c>null</c> (not an
/// empty array) when no sample has arrived yet. Held at the home
/// command.</para>
/// <internal>
/// Produced by <c>Sitrep.Host.SpaceCenterViewProvider.BuildSavedShips</c>;
/// typing-only mirror, the provider hand-builds the dict.
/// </internal>
/// </summary>
/// <category>Space center</category>
[SitrepContract]
[SitrepTopic("spaceCenter.savedShips", isArray: true, DisplayName = "Saved ships")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class SavedShipEntry
{
    /// <summary>Craft name (<c>CraftProfileInfo.shipName</c>).</summary>
    [SitrepUnit(Units.Text)]
    public string? Name { get; set; }

    /// <summary>
    /// The <c>.craft</c> file name without its extension, under the save's
    /// <c>Ships/VAB</c> or <c>Ships/SPH</c> folder. Unique within a facility,
    /// which <see cref="Name"/> is not: two files can carry the same ship name.
    /// It is what <c>ksp.launch</c>'s <c>shipName</c> resolves, so send this
    /// back rather than <see cref="Name"/>.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? File { get; set; }

    /// <summary>Part count (<c>CraftProfileInfo.partCount</c>).</summary>
    [SitrepUnit(Units.Count)]
    public int? PartCount { get; set; }

    /// <summary>Total mass in tonnes (<c>CraftProfileInfo.totalMass</c>).</summary>
    [SitrepUnit(Units.Tonnes)]
    public double? TotalMass { get; set; }

    /// <summary>Which editor built it: the <c>EditorFacility</c> enum name, <c>"VAB"</c> or <c>"SPH"</c> (<c>CraftProfileInfo.shipFacility</c>). A display label; see <see cref="FacilityOrdinal"/>.</summary>
    [SitrepUnit(Units.Text)]
    public string? Facility { get; set; }

    /// <summary>
    /// <see cref="Facility"/>'s KSP ordinal, typed to
    /// <see cref="KspEditorFacility"/>.
    ///
    /// <para>This one is not a display concern. A client sends the facility
    /// straight back as the <c>ksp.launch</c> command's <c>facility</c>
    /// argument, so never substitute a default editor for a value it does not
    /// recognise: the craft would launch from the wrong facility. KSP's enum
    /// also declares <c>None</c>.</para>
    ///
    /// <para><c>null</c> when the capture carried no facility, which is a
    /// third value and must not be read as either editor.</para>
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public KspEditorFacility? FacilityOrdinal { get; set; }

    /// <summary>
    /// Funds needed before this can launch: the full craft cost
    /// (<c>CraftProfileInfo.totalCost</c>), or what a mod that performs this
    /// launch charges for it, which is zero for a vehicle it has already paid
    /// for.
    /// </summary>
    [SitrepUnit(Units.Funds)]
    public double? RequiresFunds { get; set; }

    /// <summary>Parts referenced by the craft that are not yet unlocked/purchased (<c>CraftProfileInfo.UnavailableShipParts</c>); an empty array when the craft is buildable as-is.</summary>
    [SitrepUnit(Units.Text)]
    public string[]? MissingParts { get; set; }

    /// <summary>
    /// How many kerbals the craft seats in all, summed over its parts. Absent
    /// when a part of the craft is not installed, since the total cannot be
    /// read; absent is not zero seats.
    /// </summary>
    [SitrepUnit(Units.Count)]
    public int? CrewSeats { get; set; }

    /// <summary>
    /// Whether a command module on the craft needs no crew, as a probe core
    /// does, so the craft can launch with nobody aboard. <c>false</c> means it
    /// cannot launch unmanned, for want of a command module or because every
    /// one needs crew (see <see cref="MinimumCrew"/>). Absent when a part of
    /// the craft is not installed.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? CanFlyUnmanned { get; set; }

    /// <summary>
    /// The fewest kerbals any command module on the craft needs to fly it,
    /// <c>0</c> for a probe core. Absent when the craft has no command module,
    /// which no crew can fix, and when a part of the craft is not installed.
    /// </summary>
    [SitrepUnit(Units.Count)]
    public int? MinimumCrew { get; set; }

    /// <summary>
    /// Universal time of the most recent launch from this craft file. KSP keeps
    /// no launch date on a craft file, so Gonogo records one each time a launch
    /// is made from it, by the console or by the editor's own Launch button.
    /// For a craft launched before Gonogo kept that record, the launch time of
    /// the newest vessel in the save whose name matches the craft name, and
    /// <see cref="LastLaunchedByName"/> is <c>true</c>. Absent when the craft
    /// has never been launched.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? LastLaunchedUt { get; set; }

    /// <summary>
    /// Whether <see cref="LastLaunchedUt"/> was found by matching the craft name
    /// against the vessels in the save rather than from a recorded launch, so a
    /// vessel the player renamed or a different craft sharing the name can
    /// stand in for it. Absent when <see cref="LastLaunchedUt"/> is absent.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? LastLaunchedByName { get; set; }
}

/// <summary>
/// One saved craft file's part tree on
/// <c>spaceCenter.craft.&lt;facility&gt;.&lt;file&gt;.parts</c>: each part's
/// position, axes and box in the craft's own frame, the same
/// <see cref="VesselPart"/> rows <c>vessel.parts</c> carries for the active
/// craft. <c>&lt;facility&gt;</c> is <c>VAB</c> or <c>SPH</c> and
/// <c>&lt;file&gt;</c> is the file name without its extension, the one
/// <c>spaceCenter.savedShips</c> reports as <c>file</c>, with every character
/// other than a letter, digit, <c>_</c> or <c>-</c> written as <c>%</c> and
/// the two hexadecimal digits of each of its UTF-8 bytes, so a name holding a
/// dot or a space is still one topic segment. The facility is part of the topic
/// because a VAB file and an SPH file can share a name. Published only while
/// something subscribes to that craft's topic.
///
/// <para>Read from the craft file's saved parts, not from loaded ones: each
/// part's position and orientation are the saved ones and exact, but its box is
/// measured on the part's stock model with its saved variant's meshes. The rows carry stored resource
/// amounts and module names, and no temperatures, flow rates, module states,
/// action-group bindings or fuel-line targets.</para>
///
/// <para>A record in the save, held at the home command like
/// <c>spaceCenter.savedShips</c>: each command centre reads it after its own
/// delay home, and a blackout of the active vessel never withholds it. It
/// changes only when the file is saved over.</para>
/// <internal>
/// Built by Gonogo.KSP.CraftFileChannels through CraftFileTopology, from the
/// craft file's part nodes with prefab-measured boxes (the unloaded-vessel
/// walk, ProtoVesselTopology, is the same idea over proto parts). Nothing is
/// instantiated.
/// </internal>
/// </summary>
/// <category>Space center</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CraftFileParts
{
    /// <summary>Every part in the craft file, in file order. Never null. Empty
    /// only when the file could not be turned into a part tree, in which case
    /// <see cref="Failure"/> says why. A craft file that has not been read yet
    /// has no sample on its topic at all.</summary>
    public List<VesselPart> Parts { get; set; } = new();

    /// <summary>Why <see cref="Parts"/> is empty: the file could not be read, it
    /// has no parts, or this install has none of its parts (naming a few).
    /// <c>null</c> when the file read cleanly.</summary>
    [SitrepUnit(Units.Text)]
    public string? Failure { get; set; }
}

/// <summary>
/// A wrapper carrying
/// the count of parts the player can place right now (tech-unlocked and
/// purchased in career; the full <c>PartLoader</c> catalogue in sandbox).
///
/// <para>A wrapper object, because a bare scalar has no Topic shape: read
/// <c>spaceCenter.partsAvailable.count</c>. The whole payload is <c>null</c>
/// when no sample has arrived yet. Kept at the home command centre.</para>
/// <internal>
/// Produced by <c>Sitrep.Host.SpaceCenterViewProvider.BuildPartsAvailable</c>;
/// typing-only mirror. The SpaceCenterStatus widget is the reader.
/// </internal>
/// </summary>
/// <category>Space center</category>
[SitrepContract]
[SitrepTopic("spaceCenter.partsAvailable", DisplayName = "Parts available")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class SpaceCenterPartsAvailable
{
    /// <summary>How many parts the player can place right now. <c>null</c> when it could not be counted.</summary>
    [SitrepUnit(Units.Count)]
    public int? Count { get; set; }
}

/// <summary>
/// The Astronaut
/// Complex hire tab, the rolling pool of applicants the operator can recruit,
/// plus the roster-cap context a hire is gated on.
///
/// <para>A wrapper object, not a bare array, so the applicant list arrives
/// with the facility's crew cap, the current active-crew count and the hire
/// price, which a hire control needs together. The current roster is on the
/// separate <c>spaceCenter.crewRoster</c> channel. The whole payload is
/// <c>null</c> in sandbox, outside career and with no game loaded, when no
/// applicant pool exists; a career save whose pool is empty sends a non-null
/// payload with an empty <see cref="Applicants"/> list.</para>
///
/// <para>Kept at the home command centre, like <see cref="CrewRosterEntry"/>:
/// the one that holds the career ledger, so a screen working from another
/// command centre sees a change after the signal delay from home.</para>
/// <internal>
/// Produced by <c>Sitrep.Host.SpaceCenterViewProvider.BuildAstronautComplex</c>.
/// Typing-only mirror: the provider hand-builds the dict and <c>JsonWriter</c>
/// walks that live tree.
/// </internal>
/// </summary>
/// <category>Crew</category>
[SitrepContract]
[SitrepTopic("spaceCenter.astronautComplex", DisplayName = "Astronaut complex")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class AstronautComplexInfo
{
    /// <summary>The hireable applicant pool (<c>KerbalRoster.Applicants</c>), sharing <see cref="CrewRosterEntry"/>'s full shape (with <see cref="CrewRosterEntry.Situation"/> always <c>"Applicant"</c>) so the Astronaut Complex's applicant and active-crew rows render off one type. Always present (empty, never null) once the payload itself is non-null.</summary>
    public List<CrewRosterEntry> Applicants { get; set; } = new();

    /// <summary>Current active (Crew-type) count (<c>KerbalRoster.GetActiveCrewCount</c>): the number counted against <see cref="CrewCapacity"/>. Null when the roster isn't queryable.</summary>
    [SitrepUnit(Units.Count)]
    public int? ActiveCrew { get; set; }

    /// <summary>Active-crew cap set by the Astronaut Complex facility tier (<c>GameVariables.GetActiveCrewLimit</c> over the facility's normalised level). A hire is blocked once <see cref="ActiveCrew"/> reaches it. <c>int.MaxValue</c> (2147483647) at the top facility tier (unlimited); preserved as-is on the wire, never clamped, so the client can render "unlimited". Null when the facility isn't queryable.</summary>
    [SitrepUnit(Units.Count)]
    public int? CrewCapacity { get; set; }

    /// <summary>Funds cost to hire the next applicant (<c>GameVariables.GetRecruitHireCost</c>): one figure for the whole pool, the same for every applicant this tick and rising with the current roster size.</summary>
    [SitrepUnit(Units.Funds)]
    public double? NextHireCost { get; set; }
}

/// <summary>
/// One point of interest in the <c>spaceCenter.pois</c> channel: the union
/// of every launch site (<c>ksc</c>/<c>launchSite</c> kinds, the same sites as
/// <see cref="LaunchSiteEntry"/>, limited to sites with a set spawn-point
/// coordinate) and every surface contract waypoint whose contract is Active or
/// Offered (<c>contractTarget</c> kind).
///
/// <para>The channel is a bare array of these entries, one per POI keyed by
/// <see cref="Id"/>. The whole payload is <c>null</c> (not an empty array)
/// when no sample has arrived yet, which tells "no data yet" apart from "zero
/// POIs". Kept at the home command centre, like <see cref="LaunchSiteEntry"/>.</para>
/// <internal>
/// Produced by <c>Sitrep.Host.SpaceCenterViewProvider.BuildPois</c>;
/// typing-only mirror, the provider hand-builds the dict.
/// </internal>
/// </summary>
/// <category>Space center</category>
[SitrepContract]
[SitrepTopic("spaceCenter.pois", isArray: true, DisplayName = "Points of interest")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class SpaceCenterPoiEntry
{
    /// <summary>
    /// <c>"launchSite:&lt;LaunchSite.name&gt;"</c> for <c>ksc</c>/<c>launchSite</c>
    /// kinds, <c>"contract:&lt;Waypoint.navigationId&gt;"</c> for
    /// <c>contractTarget</c>.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string? Id { get; set; }

    /// <summary><c>"ksc"</c> | <c>"launchSite"</c> | <c>"contractTarget"</c>.</summary>
    [SitrepUnit(Units.Id)]
    public string? Kind { get; set; }

    /// <summary>Index of the body among the bodies <c>trackingStation.bodies</c> lists; null when absent or unresolved (never a sentinel like -1).</summary>
    [SitrepUnit(Units.Id)]
    public int? BodyIndex { get; set; }

    /// <summary>
    /// Latitude on the body: the spawn point for a launch site (always present,
    /// since sites without one are left out), the waypoint's latitude for a
    /// contract target. <c>null</c> when a waypoint's value is unreadable.
    /// </summary>
    [SitrepUnit(Units.Degrees)]
    public double? Latitude { get; set; }

    /// <summary>
    /// Longitude on the body, from the same source as <see cref="Latitude"/>
    /// and with the same null rule.
    /// </summary>
    [SitrepUnit(Units.Degrees)]
    public double? Longitude { get; set; }

    /// <summary>Display label: the launch site's display name, or the contract's title.</summary>
    [SitrepUnit(Units.Text)]
    public string? Label { get; set; }

    /// <summary><c>"active"</c> | <c>"available"</c> (null for <c>ksc</c>/<c>launchSite</c> kinds).</summary>
    [SitrepUnit(Units.Text)]
    public string? Status { get; set; }

    /// <summary>Contract-issuing agent name; null for <c>ksc</c>/<c>launchSite</c> kinds.</summary>
    [SitrepUnit(Units.Text)]
    public string? ContractAgent { get; set; }

    /// <summary>Funds the contract pays on acceptance (<c>Contract.FundsAdvance</c>); null for <c>ksc</c>/<c>launchSite</c> kinds.</summary>
    [SitrepUnit(Units.Funds)]
    public double? ContractFundsAdvance { get; set; }

    /// <summary>Funds the contract pays on completion (<c>Contract.FundsCompletion</c>); null for <c>ksc</c>/<c>launchSite</c> kinds.</summary>
    [SitrepUnit(Units.Funds)]
    public double? ContractFundsCompletion { get; set; }

    /// <summary>
    /// When the contract must be completed by (<c>Contract.DateDeadline</c>).
    /// <c>null</c> when the contract has no deadline (KSP stores that as
    /// <c>0</c>, which is never passed through), and for
    /// <c>ksc</c>/<c>launchSite</c> kinds.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? ContractDateDeadline { get; set; }
}
