using System.Collections.Generic;
#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// The active vessel's full part
/// tree, with each part's position, mass, temperatures, resources, module
/// states and action-group bindings. A single object, or <c>null</c> when
/// there is no active vessel.
///
/// <para>Per-part temperatures ride each <see cref="VesselPart"/>
/// (<see cref="VesselPart.CurrentTemp"/>, <see cref="VesselPart.MaxTemp"/>,
/// <see cref="VesselPart.SkinTemp"/>, <see cref="VesselPart.SkinMaxTemp"/>),
/// so a hottest-part, engine or heat-shield rollup can be derived from this
/// channel. <c>vessel.thermal</c> carries a ready-made hottest-part
/// rollup.</para>
/// <internal>
/// Typing-only mirror of Sitrep.Host.VesselPartsViewProvider.ToWire's shape
/// (camelCase keys via RtConfig.CamelCaseForProperties); the wire is written
/// by JsonWriter walking the provider's dictionary.
/// </internal>
/// </summary>
/// <category>Parts</category>
/// <categoryDescription>
/// A vessel's parts one at a time: what each part is, its resources and modules,
/// the parts that make and store power, robotics, ISRU drills and converters, and
/// the right-click actions a part offers. Read here for anything that names, lists
/// or acts on a single part.
/// </categoryDescription>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("vessel.parts")]
public class VesselParts
{
    /// <summary>Every part on the active vessel this tick, in vessel part-list
    /// order. Always present (possibly empty); a tick with no vessel yields a
    /// <c>null</c> payload, not an empty list.</summary>
    public List<VesselPart> Parts { get; set; } = new();

    /// <summary>The payload's provenance, always <c>"vessel:&lt;guid&gt;"</c> for the active vessel.</summary>
    public PayloadMeta Meta { get; set; } = new();
}

/// <summary>
/// One part in the <see cref="VesselParts.Parts"/> tree. <see cref="Id"/>,
/// <see cref="Name"/>, <see cref="Position"/>, <see cref="DryMass"/>,
/// <see cref="InverseStage"/> and <see cref="MaxTemp"/> are always present;
/// <see cref="ParentId"/> (null for the root), <see cref="Up"/>, <see
/// cref="Forward"/>, the current
/// and skin temperatures (unset before physics runs) and
/// <see cref="FuelLineTargetId"/> are nullable.
///
/// <para><b>Join key.</b> <see cref="Id"/> is <c>Part.flightID</c> as a
/// string, the same form the <c>partId</c> of <c>parts.power</c> and
/// <c>parts.robotics</c> uses, so a part can be joined across those channels.
/// <see cref="ParentId"/> and <see cref="FuelLineTargetId"/> use the same
/// form. Whether a flightID survives docking and undocking is up to
/// KSP.</para>
/// </summary>
/// <category>Parts</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class VesselPart
{
    /// <summary><c>Part.flightID</c> as a string: the join key within the tree
    /// and across channels. Empty only when KSP has not yet assigned a flight
    /// id (its uninitialised 0).</summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";

    /// <summary>The parent part's <c>flightID</c> as a string; <c>null</c> for the
    /// root part.</summary>
    [SitrepUnit(Units.Id)]
    public string? ParentId { get; set; }

    /// <summary><c>Part.partInfo.name</c> (the <c>AvailablePart.name</c> config
    /// id, e.g. <c>"solarPanels1"</c>).</summary>
    [SitrepUnit(Units.Text)]
    public string Name { get; set; } = "";

    /// <summary><c>Part.partInfo.title</c> (the display title, e.g. <c>"OX-STAT
    /// Photovoltaic Panels"</c>).</summary>
    [SitrepUnit(Units.Text)]
    public string Title { get; set; } = "";

    /// <summary><c>Part.orgPos</c>: the part's original vessel-local position
    /// (metres, vessel frame).</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.VesselLocal)]
    public Vec3 Position { get; set; } = new();

    /// <summary>The part's local up axis (<c>Part.orgRot * Vector3.up</c>), for
    /// orienting flow or thrust glyphs, as a unit vector in the vessel's
    /// frame. <c>null</c> when absent.</summary>
    [SitrepUnit(Units.Dimensionless)]
    // orgRot is the part's rotation within the construction frame, so the rotated axis lands in the vessel's frame and not the part's own.
    [SitrepFrame(Frames.VesselLocal)]
    public Vec3? Up { get; set; }

    /// <summary>The part's local forward axis (<c>Part.orgRot *
    /// Vector3.forward</c>) as a unit vector in the vessel's frame. With <see
    /// cref="Up"/> it fixes the part's whole rotation, including the turn about
    /// its up axis that sets which way a fin or a radial part faces. <c>null</c>
    /// when absent.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.VesselLocal)]
    public Vec3? Forward { get; set; }

    /// <summary>The part's bounding box, in the part's own frame. Always present.</summary>
    public PartBounds Bounds { get; set; } = new();

    /// <summary>
    /// The key of this part's 3D shape: subscribe to <c>parts.shape.</c>
    /// followed by this key for its <see cref="PartShape"/>. Parts of the same
    /// kind and variant share a key. <c>null</c> when the part's kind could not
    /// be read.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string? Shape { get; set; }

    /// <summary>
    /// The meshes of this part that do not stand as its <see cref="PartShape"/>
    /// has them, each with where it stands now and whether it is drawn: a
    /// deployed leg, an open bay door, a turned nozzle, a shroud switched off.
    /// A mesh not listed is drawn as the shape has it. <c>null</c> when every
    /// mesh does. On <c>vessel.parts</c>, a part of an unloaded craft stands as it was
    /// last read while the craft was loaded. Any other part read from a saved or
    /// unloaded craft stands as built, so its only rows are the structures it shows
    /// or hides by what is attached to it, such as a fairing's interstage truss.
    /// </summary>
    public List<PartShapePose>? ShapePoses { get; set; }

    /// <summary>
    /// The shell of a procedural fairing, as rings stacked along its axis.
    /// <c>null</c> on every part that is not a procedural fairing. On a
    /// fairing, <see cref="FairingShell.Rings"/> is empty when no shell
    /// stands: never built, or jettisoned.
    /// </summary>
    public FairingShell? Fairing { get; set; }

    /// <summary><c>Part.mass</c>: dry mass (tonnes), including the kerbals in the part with what their suits carry. Null when it could not be read.</summary>
    [SitrepUnit(Units.Tonnes)]
    public double? DryMass { get; set; }

    /// <summary><c>Part.inverseStage</c>, in KSP's own inverted staging
    /// numbering, unchanged; see <see
    /// cref="VesselStructure.CurrentStage"/>. Null when it could not be read.</summary>
    [SitrepUnit(Units.Id)]
    public int? InverseStage { get; set; }

    /// <summary><c>Part.maxTemp</c>: internal max temperature (K). Null when it could not be read.</summary>
    [SitrepStatic]
    [SitrepUnit(Units.Kelvin)]
    public double? MaxTemp { get; set; }

    /// <summary><c>Part.skinMaxTemp</c>: maximum skin temperature (K);
    /// <c>null</c> where KSP reports <c>-1</c>, no skin-thermal model.</summary>
    [SitrepStatic]
    [SitrepUnit(Units.Kelvin)]
    public double? SkinMaxTemp { get; set; }

    /// <summary><c>Part.temperature</c>: current internal temperature (K);
    /// <c>null</c> where KSP reports <c>-1</c>, not yet simulated.</summary>
    [SitrepUnit(Units.Kelvin)]
    [SitrepSampleKind(SampleKind.Continuous)]
    public double? CurrentTemp { get; set; }

    /// <summary><c>Part.skinTemperature</c>: current skin temperature
    /// (K); <c>null</c> when absent, such as before physics runs.</summary>
    [SitrepUnit(Units.Kelvin)]
    [SitrepSampleKind(SampleKind.Continuous)]
    public double? SkinTemp { get; set; }

    /// <summary><c>Part.partInfo.category</c> (<c>PartCategories</c> enum name,
    /// e.g. <c>"Engine"</c>). A display label; see <see
    /// cref="CategoryOrdinal"/>.</summary>
    [SitrepUnit(Units.Text)]
    public string Category { get; set; } = "";

    /// <summary>
    /// <see cref="Category"/>'s KSP ordinal, typed to
    /// <see cref="KspPartCategory"/>.
    ///
    /// <para>Classify by this rather than by <see cref="Category"/>'s name,
    /// which is a display label and changes if KSP renames a member.</para>
    ///
    /// <para><c>null</c> when the part had no <c>partInfo</c> to read, the same
    /// case that leaves <see cref="Category"/> empty. <c>PartCategories.none</c>
    /// is <c>-1</c> and is a real value, not an absence.</para>
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public KspPartCategory? CategoryOrdinal { get; set; }

    /// <summary>Each <c>PartModule</c>'s CLR class name (e.g.
    /// <c>"ModuleEngines"</c>, <c>"CModuleFuelLine"</c>), which is what a
    /// client classifies a part by.</summary>
    [SitrepUnit(Units.Text)]
    public List<string> Modules { get; set; } = new();

    /// <summary><c>Part.isRobotic()</c>: a Breaking Ground robotic servo
    /// part. Null when it could not be read.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? IsRobotics { get; set; }

    /// <summary>True when the part carries a solar panel, alternator,
    /// EC-producing converter, or an ElectricCharge resource
    /// capacity.</summary>
    [SitrepUnit(Units.Flag)]
    public bool IsPowerRelated { get; set; }

    /// <summary>For a fuel-line part, the flight id, as a string, of the
    /// part it feeds; <c>null</c> otherwise.</summary>
    [SitrepUnit(Units.Id)]
    public string? FuelLineTargetId { get; set; }

    /// <summary>
    /// Every resource this part carries, keyed by resource name (e.g.
    /// <c>"ElectricCharge"</c>): storage plus live production or consumption.
    /// Empty when the part carries no resources.
    /// </summary>
    [SitrepSampleKind(SampleKind.Continuous)]
    public Dictionary<string, PartResourceFlow> Resources { get; set; } = new();

    /// <summary>
    /// Per-module behavioural state (solar panel deployed, engine firing,
    /// parachute waiting to deploy, and so on): one entry per module on the
    /// part that maps to <see cref="PartModuleState"/>'s vocabulary, in
    /// <c>Part.Modules</c> order. Empty when the part carries no module of a
    /// mapped type.
    /// </summary>
    public List<PartModuleState> ModuleStates { get; set; } = new();

    /// <summary>
    /// Action-group bindings on this part: one entry per bound part action
    /// (<see cref="ActionBinding.Action"/> = <c>BaseAction.guiName</c>, and the
    /// named groups its <c>BaseAction.actionGroup</c> Flags bitmask decodes to).
    /// Per action, not per part. Empty when no action on the part is bound to
    /// any group. Derive an action group's human-readable caption from this.
    /// </summary>
    public List<ActionBinding> ActionBindings { get; set; } = new();

    /// <summary>The part's seats. Null for a part with no seats, and on topics that do not report them.</summary>
    public PartSeats? Seats { get; set; }
}

/// <summary> One action-group binding in <see
/// cref="VesselPart.ActionBindings"/>: a single part action and the named
/// action groups it fires with. <see cref="Groups"/> are the
/// <c>KSPActionGroup</c> enum member names (<c>SAS</c>/<c>RCS</c>/
/// <c>Brakes</c>/<c>Gear</c>/<c>Light</c>/<c>Abort</c>/<c>Stage</c>/
/// <c>Custom01</c>...) the action's Flags bitmask decodes to (<c>None</c>
/// excluded).
/// </summary>
/// <category>Parts</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class ActionBinding
{
    /// <summary>The action's label in the part's right-click menu: <c>BaseAction.guiName</c> (e.g.
    /// "Toggle", "Extend Panel").</summary>
    [SitrepUnit(Units.Text)]
    public string Action { get; set; } = "";

    /// <summary>The class name of the part module the action belongs to (e.g.
    /// <c>"ModuleDeployableSolarPanel"</c>), which tells apart two modules' actions
    /// of the same label. <c>null</c> for an action of the part itself.</summary>
    [SitrepUnit(Units.Text)]
    public string? Module { get; set; }

    /// <summary>Named <c>KSPActionGroup</c> groups this action is bound to (e.g.
    /// <c>["SAS","Custom01"]</c>). Never empty: an action bound to no group is
    /// not emitted. Display labels, and possibly incomplete; see
    /// <see cref="GroupsMask"/>.</summary>
    [SitrepUnit(Units.Text)]
    public List<string> Groups { get; set; } = new();

    /// <summary>
    /// <c>BaseAction.actionGroup</c>'s raw <c>[Flags]</c> bitmask, the whole of
    /// it. <see cref="KspActionGroup"/> names the bits.
    ///
    /// <para>A mask rather than an ordinal because <c>KSPActionGroup</c> is a
    /// flags enum: one action can fire with several groups. Prefer it to
    /// <see cref="Groups"/>, which lists only the groups this build knows by
    /// name, so a group KSP adds is missing from the names but present in the
    /// mask.</para>
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public int GroupsMask { get; set; }
}

/// <summary>
/// One resource row in <see cref="VesselPart.Resources"/>: storage
/// (<see cref="Amount"/>/<see cref="MaxAmount"/>) plus live flow
/// (<see cref="Flow"/>/<see cref="NominalFlow"/>).
///
/// <para><b>Flow scope.</b> <see cref="Flow"/> and <see cref="NominalFlow"/>
/// are populated only for modules whose live rate can be read directly: solar
/// panels, alternators, and engine propellant consumption (signed negative).
/// An engine making no thrust reads zero for each of its propellants, and so
/// does its alternator. Resource converters, fuel cells and drills report
/// storage only, with no rate. <see cref="NominalFlow"/> is <c>null</c>
/// whenever it would equal <see cref="Flow"/>.</para>
/// <internal>
/// The same "if cheap" scoping KspHost.BuildPartsPower establishes for
/// totalProductionEc: no hand-simulation of KSP's resource solver. The sources
/// are ModuleDeployableSolarPanel.flowRate and chargeRate,
/// ModuleAlternator.outputRate, and Propellant.currentRequirement over the
/// physics step. The game writes the last two only while the engine has an
/// output, so both are read through RunningFlow.
/// </internal>
/// </summary>
/// <category>Parts</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class PartResourceFlow
{
    /// <summary><c>PartResource.amount</c>: current stored amount. Null when it could not be read.</summary>
    [SitrepUnit(Units.ResourceUnits)]
    public double? Amount { get; set; }

    /// <summary><c>PartResource.maxAmount</c>: storage capacity. Null when it could not be read.</summary>
    [SitrepUnit(Units.ResourceUnits)]
    public double? MaxAmount { get; set; }

    /// <summary>Signed units per second: positive is producing, negative is
    /// consuming. Zero for each propellant of an engine making no thrust, and
    /// for that engine's alternator. On <c>vessel.parts</c>, an unloaded
    /// craft has the rate last read while it was loaded. <c>null</c> when no
    /// module with a readable rate contributes, or none has been read.</summary>
    [SitrepUnit(Units.ResourceUnitsPerSecond)]
    public double? Flow { get; set; }

    /// <summary>The rate at 100% efficiency, with the same sign as
    /// <see cref="Flow"/> (a solar panel's rated output). <c>null</c> when no
    /// module has a nominal rate, or when it would equal <see
    /// cref="Flow"/>.</summary>
    [SitrepUnit(Units.ResourceUnitsPerSecond)]
    public double? NominalFlow { get; set; }

    /// <summary>
    /// <c>true</c> when a running module on the part draws or yields this
    /// resource through a process and no rate for it can be read: a resource
    /// converter, fuel cell or ISRU unit, a drill's harvest, or a generator.
    /// Never true on a row with a non-zero <see cref="Flow"/> or <see
    /// cref="NominalFlow"/>, nor for storage alone. Absent otherwise.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? UnratedProcess { get; set; }

    /// <summary>
    /// Whether a resource transfer can move this resource in this tank: the
    /// resource allows transfer, and the tank is visible and has capacity. Null
    /// on topics that do not report it.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? Transferable { get; set; }

    /// <summary>
    /// The tank's direction limit. A tank set to <c>Out</c> cannot be filled by a
    /// transfer and one set to <c>In</c> cannot be drawn from. Null on topics that
    /// do not report it.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public KspTankFlowMode? FlowMode { get; set; }

    /// <summary>
    /// The player's flow lock on this tank. It stops engines and consumers
    /// drawing from the tank, and does not stop a transfer. Null on topics that
    /// do not report it.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? Locked { get; set; }
}

/// <summary>
/// One module's behavioural state in <see cref="VesselPart.ModuleStates"/>.
/// <see cref="Type"/> discriminates the module and <see cref="State"/> carries
/// the standardised deploy/activation word, whose vocabulary is on that
/// property.
/// </summary>
/// <category>Parts</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class PartModuleState
{
    /// <summary>Discriminator: <c>solarPanel</c> / <c>radiator</c> /
    /// <c>antenna</c> / <c>parachute</c> / <c>engine</c> / <c>drill</c> /
    /// <c>landingGear</c> / <c>cargoBay</c>.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Type { get; set; } = "";

    /// <summary>
    /// The standardised deploy/activation state, one closed vocabulary across
    /// every <see cref="Type"/> rather than each module's own enum spelling.
    ///
    /// <list type="bullet">
    /// <item><c>extended</c> / <c>retracted</c> / <c>deploying</c> /
    /// <c>retracting</c>, for anything that animates: solar panels, radiators,
    /// antennas, landing gear, cargo bay doors (<c>retracted</c> is closed,
    /// <c>extended</c> is open).</item>
    /// <item><c>stowed</c> / <c>armed</c> / <c>extended</c> / <c>broken</c>, the
    /// parachute lifecycle. <c>armed</c> means staged and waiting for its
    /// atmospheric trigger, which is not the same as deployed.</item>
    /// <item><c>active</c> / <c>inactive</c>, for engines and drills.</item>
    /// <item><c>unknown</c> when the underlying game enum maps to none of the
    /// above, which is a statement that the state was read and not recognised
    /// rather than a stand-in for retracted.</item>
    /// </list>
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string State { get; set; } = "";

    /// <summary>Solar-panel-only: sun-tracking gimbal active. <c>null</c> for
    /// every other type.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? Tracking { get; set; }

    /// <summary>Engine-only: fuel-starved. <c>null</c> unless <c>true</c>
    /// (never emitted as a bare <c>false</c>).</summary>
    [SitrepUnit(Units.Flag)]
    public bool? Flameout { get; set; }
}

/// <summary>
/// A <see cref="VesselPart"/>'s box: the union of the bounds of every mesh in
/// the part's own model, whatever its deploy or animation state, so an
/// engine's hidden shroud still counts. Parts attached to this one are not
/// included.
///
/// <para>Its size and centre are in the part's own frame (<c>part-local</c>), never the
/// vessel's. A consumer placing the box on a ship rotates both by the part's
/// rotation (<see cref="VesselPart.Up"/> and <see cref="VesselPart.Forward"/>)
/// before adding <see cref="VesselPart.Position"/>, which is
/// <c>vessel-local</c>.</para>
/// </summary>
/// <category>Parts</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class PartBounds
{
    /// <summary>The box's extent along the part's own axes (metres). Zero
    /// when the part's model has no mesh.</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 Size { get; set; } = new();

    /// <summary>The box's centre as an offset from the part's own origin
    /// (metres, part-local); <c>null</c> when the part's model has no mesh.
    /// Turn it by the part's rotation before adding it to <see
    /// cref="VesselPart.Position"/>.</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3? Center { get; set; }
}

/// <summary>
/// A procedural fairing's shell: rings stacked along <see cref="Axis"/> from
/// <see cref="Pivot"/>, joined by straight panels. The shell is not part of
/// the fairing's <see cref="PartShape"/>, which holds its base alone, so a
/// drawing of the fairing draws its shell from these rings.
/// <internal>
/// The fairing module builds the shell's meshes at run time from its saved
/// sections (ModuleProceduralFairing.xSections), so no model file carries
/// them and every fairing is its own size. The rings are those sections in
/// height order, plus the nose tip FairingPanel.SetupPanelArray adds above a
/// top ring whose radius is the module's capRadius. The module's edgeSlide and
/// edgeWarp bow a panel by a few centimetres at most and are left out.
/// </internal>
/// </summary>
/// <category>Parts</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class FairingShell
{
    /// <summary>The point the rings are measured from, in the part's own
    /// frame (metres).</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 Pivot { get; set; } = new();

    /// <summary>The direction the rings stack along, as a unit vector in the
    /// part's own frame.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 Axis { get; set; } = new();

    /// <summary>
    /// The rings from the base up, as pairs: each ring's height along
    /// <see cref="Axis"/> from <see cref="Pivot"/>, then its radius, both in
    /// metres (<c>h0, r0, h1, r1, ...</c>). Heights rise from one ring to the
    /// next. A closed shell ends in a ring of radius 0, its nose tip; a shell
    /// open at the top ends in a ring with a radius. Always an even count,
    /// and empty when no shell stands.
    /// </summary>
    [SitrepUnit(Units.Metres)]
    public List<double> Rings { get; set; } = new();
}
