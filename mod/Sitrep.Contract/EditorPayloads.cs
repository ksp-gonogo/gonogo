#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif
using System.Collections.Generic;

namespace Sitrep.Contract;

/// <summary>
/// The craft open in the vehicle editor (the Vehicle Assembly Building or the
/// Spaceplane Hangar): its name, masses, centre of mass, the game's own
/// per-stage ΔV and the action groups its parts declare. A single object, or
/// <c>null</c> when no editor is open. Useful for any widget that judges a craft
/// before it is launched.
///
/// <para>This is the craft as the player has built it so far and not a vessel:
/// it has no orbit, no position and no flight state, and nothing here is read
/// from the active vessel. Its parts are on <c>editor.parts</c>.</para>
///
/// <para><b>Revision.</b> <see cref="Revision"/> moves once for each edit the
/// player makes, however many events the game raises for it. Anything derived
/// from the craft, such as a prediction, belongs with the revision it was
/// derived from and is stale once the revision moves. The sample is not sent on every frame: it follows an edit, and the game's ΔV
/// simulation finishing for that edit is a second sample with the same
/// revision.</para>
///
/// <para>Held at the home command, like <c>spaceCenter.savedShips</c>: the editor
/// is a screen of the game at the home command, so each command centre reads the
/// craft after its own delay home, and a blackout of the active vessel never
/// withholds it.</para>
/// <internal>
/// Produced by Gonogo.KSP.EditorUplink from the editor's ShipConstruct, sampled
/// on the main thread behind the editor's own modified events and published
/// through Sitrep.Host.EditorViewProvider. The ΔV columns are the stock
/// simulation's, the same ones the in-game ΔV app shows, so nothing here
/// re-derives the rocket equation.
/// </internal>
/// </summary>
/// <category>Editor</category>
/// <categoryDescription>
/// The craft open in the vehicle editor, before it is a vessel: its masses, ΔV
/// and action groups, and its parts one at a time. Read here for anything that
/// judges or draws a craft that is still being built.
/// </categoryDescription>
[SitrepContract]
[SitrepTopic("editor.craft", DisplayName = "Editor craft")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorCraft
{
    /// <summary>
    /// Counts the edits the editor has reported since the game started, so it
    /// never repeats and never goes down, including across leaving and
    /// re-entering the editor. A sample whose revision equals the last one's
    /// describes the same edit.
    /// </summary>
    [SitrepUnit(Units.Count)]
    public int Revision { get; set; }

    /// <summary>The editor the craft is open in.</summary>
    [SitrepUnit(Units.Enumeration)]
    public KspEditorFacility Facility { get; set; }

    /// <summary>The craft's name as the editor shows it. Empty for a craft that has not been named.</summary>
    [SitrepUnit(Units.Text)]
    public string Name { get; set; } = "";

    /// <summary>The craft's total mass with every resource as stocked and its assigned crew aboard (tonnes).</summary>
    [SitrepUnit(Units.Tonnes)]
    public double Mass { get; set; }

    /// <summary>The craft's mass with every resource empty and its assigned crew aboard (tonnes).</summary>
    [SitrepUnit(Units.Tonnes)]
    public double DryMass { get; set; }

    /// <summary>
    /// The centre of mass with every resource as stocked (metres), in the same
    /// frame as the position of each part on <c>editor.parts</c>. <c>null</c>
    /// when the craft has no mass.
    /// </summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.VesselLocal)]
    public Vec3? CentreOfMass { get; set; }

    /// <summary>
    /// Whether the game's ΔV simulation has finished for this edit. <c>false</c>
    /// means <see cref="Stages"/> and <see cref="DeltaV"/> are not known yet, and
    /// does not mean the craft has no ΔV.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool DvReady { get; set; }

    /// <summary>
    /// The body the sea-level and current columns of <see cref="Stages"/> were
    /// computed for: the one chosen in the game's ΔV app, which is not always
    /// the home body. <c>null</c> when the game names none.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? DvBody { get; set; }

    /// <summary>The altitude above <see cref="DvBody"/> the current column was computed for (metres). <c>null</c> when the game gives none.</summary>
    [SitrepUnit(Units.Metres)]
    public double? DvAltitude { get; set; }

    /// <summary>
    /// The game's ΔV for each stage that produces any, in the row shape of
    /// <c>dv.stages</c>. Empty while <see cref="DvReady"/> is <c>false</c>.
    /// </summary>
    public List<StageDeltaVEntry> Stages { get; set; } = new();

    /// <summary>
    /// The whole-craft ΔV rollup, in the shape of <c>dv.summary</c>.
    /// <c>null</c> while <see cref="DvReady"/> is <c>false</c>.
    /// </summary>
    public StageDeltaVSummary? DeltaV { get; set; }

    /// <summary>
    /// The action groups the parts declare, one entry per group with at least
    /// one action bound to it, ordered by <see cref="EditorActionGroup.Mask"/>.
    /// The same bindings ride each part's <c>actionBindings</c> on
    /// <c>editor.parts</c>; this is the view from the group. Empty when no
    /// action is bound.
    /// </summary>
    public List<EditorActionGroup> ActionGroups { get; set; } = new();

    /// <summary>
    /// Every custom action group the craft's action-groups backend lists in the
    /// editor, each with its 1-based index and name, in the shape of
    /// <c>vessel.control.actionGroups</c> and with <see cref="ActionGroupState.State"/>
    /// always <c>null</c> (nothing is engaged in a hangar). Stock lists none here
    /// and a backend with more groups lists the ones it has assigned, up to 250,
    /// so a group above 10 appears here and nowhere in
    /// <see cref="ActionGroups"/>, whose groups come from the stock bitmask.
    /// <c>null</c> when no backend could be read, which does not mean the craft has
    /// no groups. Useful for offering the operator every group a plan can fire.
    /// </summary>
    public List<ActionGroupState>? CustomGroups { get; set; }
}

/// <summary>
/// One action group on the editor craft and the part actions that fire with
/// it, in <see cref="EditorCraft.ActionGroups"/>. Useful for showing the
/// operator what a group does before the craft flies.
/// </summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorActionGroup
{
    /// <summary>The <c>KSPActionGroup</c> member name (<c>"Custom01"</c>, <c>"Gear"</c>, <c>"Stage"</c> and so on).</summary>
    [SitrepUnit(Units.Text)]
    public string Group { get; set; } = "";

    /// <summary>The group's bit in <c>BaseAction.actionGroup</c>'s mask; <see cref="KspActionGroup"/> names the bits.</summary>
    [SitrepUnit(Units.Enumeration)]
    public int Mask { get; set; }

    /// <summary>Every part action bound to this group, in part order. Never empty.</summary>
    public List<EditorGroupAction> Actions { get; set; } = new();
}

/// <summary>One part action bound to an <see cref="EditorActionGroup"/>.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorGroupAction
{
    /// <summary>The part's <c>Id</c> on <c>editor.parts</c> at the same revision.</summary>
    [SitrepUnit(Units.Id)]
    public string PartId { get; set; } = "";

    /// <summary>The action's label in the part's menu (<c>BaseAction.guiName</c>).</summary>
    [SitrepUnit(Units.Text)]
    public string Action { get; set; } = "";
}

/// <summary>
/// The parts of the craft open in the vehicle editor, one row per part, in the
/// row shape of <c>vessel.parts</c> so that anything which draws or counts the
/// parts of a flying vessel reads these the same way. A single object, or
/// <c>null</c> when no editor is open.
///
/// <para>Where a row field means something different on the editor floor it is
/// stated here: a part's <see cref="VesselPart.Id"/> is its persistent id
/// (an editor part has no flight id until it is launched), and it is valid
/// within one <see cref="Revision"/> only, since the game gives every part a new
/// id when an edit is undone or redone. Temperatures are <c>null</c> and no
/// resource carries a flow, because nothing runs in the editor. Resource
/// amounts are what the part is stocked with.</para>
///
/// <para>Held at the home command, for the reason given on <c>editor.craft</c>.</para>
/// <internal>
/// Rows are Gonogo.KSP.KspHost.BuildTopologyPart's, with the identity and frame
/// keys replaced (see Gonogo.KSP.EditorFloor), then mapped by
/// Sitrep.Host.VesselPartsViewProvider like every other part tree.
/// </internal>
/// </summary>
/// <category>Editor</category>
[SitrepContract]
[SitrepTopic("editor.parts", DisplayName = "Editor parts")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorParts
{
    /// <summary>The <see cref="EditorCraft.Revision"/> these parts belong to, so the two topics can be joined without relying on which arrived first.</summary>
    [SitrepUnit(Units.Count)]
    public int Revision { get; set; }

    /// <summary>Every part on the craft, root first, in the editor's part-list order. Never <c>null</c>.</summary>
    public List<VesselPart> Parts { get; set; } = new();
}

/// <summary>
/// What a flight model needs of each part of the craft open in the vehicle
/// editor and is not already on <c>editor.parts</c>: how each part is turned,
/// its drag cube and centres, its attach nodes, and the figures of its engines,
/// lifting surfaces, reaction wheels, decouplers, launch clamps and parachutes.
/// A single object, or <c>null</c> when no editor is open. Useful for simulating
/// the craft's flight before it is launched.
///
/// <para>Keyed by <see cref="Revision"/>, the revision of <c>editor.craft</c>
/// and <c>editor.parts</c> it was read at, and each row's <see cref="EditorPartPhysics.Id"/>
/// is the part's <c>Id</c> on <c>editor.parts</c> at that revision.</para>
///
/// <para>Held at the home command, for the reason given on <c>editor.craft</c>.</para>
/// </summary>
/// <category>Editor</category>
[SitrepContract]
[SitrepTopic("editor.physics", DisplayName = "Editor physics")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorPhysics
{
    /// <summary>The <see cref="EditorCraft.Revision"/> these figures belong to.</summary>
    [SitrepUnit(Units.Count)]
    public int Revision { get; set; }

    /// <summary>The <c>Id</c> of the craft's root part, the part every other is positioned against.</summary>
    [SitrepUnit(Units.Id)]
    public string RootPartId { get; set; } = "";

    /// <summary>
    /// The aerodynamics the game flies the craft with: <c>"stock"</c>, the id
    /// of the mod's model when a mod replaces the game's own, or
    /// <c>"unmodelled"</c> when the game's own drag does not act on the craft
    /// and no model stands in for it.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Aerodynamics { get; set; } = "stock";

    /// <summary>One row per part of <c>editor.parts</c>, in the same order.</summary>
    public List<EditorPartPhysics> Parts { get; set; } = new();
}

/// <summary>
/// One part's figures for a flight model, in <see cref="EditorPhysics.Parts"/>.
/// Vectors marked as in the part's frame are in the part's own axes; the part's
/// place in the craft is its <c>position</c> on <c>editor.parts</c> and its
/// <see cref="Rotation"/>.
/// </summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorPartPhysics
{
    /// <summary>The part's <c>Id</c> on <c>editor.parts</c>.</summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";

    /// <summary>The turn of the part's own axes against the craft's frame, as a unit quaternion <c>x, y, z, w</c>.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public List<double> Rotation { get; set; } = new();

    /// <summary>Whether fuel flows across the part. <c>false</c> for a part such as a decoupler that blocks it.</summary>
    [SitrepUnit(Units.Flag)]
    public bool Crossfeed { get; set; }

    /// <summary>The part's <c>angularDrag</c>.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double AngularDrag { get; set; }

    /// <summary>
    /// The speed the part can hit the ground at without being destroyed, the game's
    /// <c>Part.crashTolerance</c>. A part that meets the ground faster than this is
    /// lost. <c>null</c> when the capture carried none, never 0.
    /// </summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? CrashTolerance { get; set; }

    /// <summary>The part's <c>bodyLiftMultiplier</c>.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double BodyLiftMultiplier { get; set; }

    /// <summary>
    /// The <c>Id</c> of the part that lifts in place of this one's body lift, as a
    /// heat shield does for the capsule on it: this part has no body lift while
    /// that part's lifting surface is lifting. <c>null</c> for a part that always
    /// has its own, which is most of them.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string? BodyLiftProviderPartId { get; set; }

    /// <summary>
    /// The figures the game heats and cools the part with. <c>null</c> when the
    /// game could not read them, never a block of zeros.
    /// </summary>
    public EditorPartThermal? Thermal { get; set; }

    /// <summary>
    /// The <c>Id</c> of each part whose closed fairing or cargo bay this part is
    /// inside, out of the air and the light. The game gives the part no drag and
    /// no lift while any of them stays closed and on the craft. Empty for a part
    /// in the open, <c>null</c> when the game could not say.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public List<string>? ShieldedBy { get; set; }

    /// <summary>
    /// The panels of the part's fairing. <c>null</c> for a part with no fairing,
    /// or one whose panels are gone.
    /// </summary>
    public EditorFairingPanels? FairingPanels { get; set; }

    /// <summary>The part's centre of mass, as an offset from its origin (metres, in the part's frame).</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 CentreOfMassOffset { get; set; } = new();

    /// <summary>
    /// How hard the part is to turn about its centre of mass, for each tonne of
    /// its mass (m², along the part's own axes): the tensor's <c>xx</c>,
    /// <c>yy</c>, <c>zz</c>, <c>xy</c>, <c>xz</c> and <c>yz</c>. Always six. The
    /// game turns a part lighter than one tonne as if it weighed one tonne, so
    /// multiply by the part's mass in tonnes or by 1, whichever is larger.
    /// <c>null</c> for a part with no body or no solid shape to work it out from.
    /// </summary>
    [SitrepUnit(Units.SquareMetres)]
    public List<double>? Inertia { get; set; }

    /// <summary>The part's centre of pressure, as an offset from its origin (metres, in the part's frame).</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 CentreOfPressureOffset { get; set; } = new();

    /// <summary>The part's centre of lift, as an offset from its origin (metres, in the part's frame).</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 CentreOfLiftOffset { get; set; } = new();

    /// <summary>
    /// The part's drag cube as the game weights it for the part as it stands.
    /// <c>null</c> unless <see cref="DragModel"/> is <c>"cube"</c>.
    /// </summary>
    public EditorDragCube? DragCube { get; set; }

    /// <summary>
    /// The shroud round the part's engine while it is on, with the drag the part
    /// has once it is gone. <see cref="DragCube"/> counts the shroud until then.
    /// <c>null</c> for a part with no shroud, one whose shroud is off, and one
    /// whose bare drag the game does not say.
    /// </summary>
    public EditorShroud? Shroud { get; set; }

    /// <summary>
    /// The part's solid shapes, one for each collider the game tests a line of
    /// sight against, in the part's own frame and as the part stands (a
    /// deployed leg where it is deployed). Each is packed the way a
    /// <see cref="PartShapeMesh"/> of <c>parts.shape.&lt;key&gt;</c> is, and is
    /// convex: the solid is everything inside its points. Useful for working
    /// out whether one part of the craft hides another from the sun.
    /// <c>null</c> when the shapes were not read, which is not the same as an
    /// empty list, a part with nothing solid.
    /// </summary>
    public List<PartShapeMesh>? Colliders { get; set; }

    /// <summary>
    /// Where the part's drag comes from, and why <see cref="DragCube"/> is absent
    /// when it is. <c>"cube"</c>: the weighted cube is on <see cref="DragCube"/>.
    /// <c>"none"</c>: the game gives the part no drag of its own (a strut, a fin
    /// whose drag is its lifting surface). <c>"procedural"</c>: the game renders
    /// the part's cube while it flies, and has none to give in the editor.
    /// <c>"unweighted"</c>: the part has cubes but none carries weight.
    /// <c>"conic"</c>, <c>"cylindrical"</c> or <c>"spherical"</c>: the game
    /// computes the drag from that shape and the part has no cube.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public string DragModel { get; set; } = "none";

    /// <summary>
    /// Each resource the part carries, with its density. The amounts are on
    /// <c>editor.parts</c>.
    /// </summary>
    public List<EditorResourceDensity> Resources { get; set; } = new();

    /// <summary>The parts attached at this part's stack nodes. Empty when none is.</summary>
    public List<EditorStackAttachment> StackAttachments { get; set; } = new();

    /// <summary>The part's engines, one per engine module. Empty for a part with none.</summary>
    public List<EditorEngine> Engines { get; set; } = new();

    /// <summary>
    /// The two modes of a part whose engine changes between them, as one that
    /// breathes air low down and burns its own oxidizer above. <c>null</c> for a
    /// part with one mode, or where the game could not say.
    /// </summary>
    public EditorEngineModes? EngineModes { get; set; }

    /// <summary>The part's lifting surface, or <c>null</c> when it has none.</summary>
    public EditorLiftingSurface? LiftingSurface { get; set; }

    /// <summary>The part's reaction wheel, or <c>null</c> when it has none.</summary>
    public EditorReactionWheel? ReactionWheel { get; set; }

    /// <summary>The part's reaction-control thrusters, one per RCS module. Empty for a part with none.</summary>
    public List<EditorRcs> Rcs { get; set; } = new();

    /// <summary>The part's parachute, or <c>null</c> when it has none.</summary>
    public EditorParachute? Parachute { get; set; }

    /// <summary>
    /// The part's canopies that drag by their own area rather than by a drag
    /// cube of the part, one entry each. <c>null</c> when the part has none. A
    /// part with these has no <see cref="Parachute"/>.
    /// </summary>
    public List<EditorCanopy>? Canopies { get; set; }

    /// <summary>The part's wheel, or <c>null</c> when it has none.</summary>
    public EditorWheel? Wheel { get; set; }

    /// <summary>
    /// What the part draws and makes in electric charge, one entry per module that
    /// does, at the rated figures of its config rather than what it does in the
    /// editor, where nothing runs. Empty for a part with none.
    /// </summary>
    public List<EditorPowerFlow> Power { get; set; } = new();

    /// <summary>Whether the part separates the craft when its stage fires.</summary>
    [SitrepUnit(Units.Flag)]
    public bool Decoupler { get; set; }

    /// <summary>Whether the part holds the craft on the pad until its stage fires.</summary>
    [SitrepUnit(Units.Flag)]
    public bool LaunchClamp { get; set; }
}

/// <summary>The panels a fairing base carries, in <see cref="EditorPartPhysics.FairingPanels"/>.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorFairingPanels
{
    /// <summary>The panels' mass (tonnes), which the part's <c>dryMass</c> on <c>editor.parts</c> includes.</summary>
    [SitrepUnit(Units.Tonnes)]
    public double Mass { get; set; }

    /// <summary>Whether the panels come off when the part's own stage fires. <c>false</c> when its staging is switched off, and only the part's own action opens it.</summary>
    [SitrepUnit(Units.Flag)]
    public bool JettisonedByStage { get; set; }
}

/// <summary>The shroud round an engine, in <see cref="EditorPartPhysics.Shroud"/>.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorShroud
{
    /// <summary>The part's drag cube once the shroud is gone.</summary>
    public EditorDragCube BareDragCube { get; set; } = new();

    /// <summary>The id of the part the shroud stands on. The shroud comes off when the two separate. <c>null</c> when nothing is mounted there, or parting from it leaves the shroud on.</summary>
    [SitrepUnit(Units.Text)]
    public string? BelowPartId { get; set; }

    /// <summary>Whether the shroud comes off when the part's own stage fires. <c>false</c> when only the part's own action takes it off.</summary>
    [SitrepUnit(Units.Flag)]
    public bool JettisonedByStage { get; set; }
}

/// <summary>A drag cube: the figures of its six faces in the game's order, +X, -X, +Y, -Y, +Z, -Z.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorDragCube
{
    /// <summary>The area of each face (m²). Always six.</summary>
    [SitrepUnit(Units.SquareMetres)]
    public List<double> Area { get; set; } = new();

    /// <summary>The drag coefficient of each face. Always six.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public List<double> Drag { get; set; } = new();

    /// <summary>The depth of each face (metres). Always six.</summary>
    [SitrepUnit(Units.Metres)]
    public List<double> Depth { get; set; } = new();

    /// <summary>The middle of the cube's box in the part's frame (metres), x, y, z. <c>null</c> when the game gave no box.</summary>
    [SitrepUnit(Units.Metres)]
    public List<double>? Center { get; set; }

    /// <summary>The size of the cube's box along the part's axes (metres), x, y, z. <c>null</c> when the game gave no box.</summary>
    [SitrepUnit(Units.Metres)]
    public List<double>? Size { get; set; }
}

/// <summary>One resource a part carries and how heavy a unit of it is.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorResourceDensity
{
    /// <summary>The resource name, as on the part's <c>resources</c> on <c>editor.parts</c>.</summary>
    [SitrepUnit(Units.Text)]
    public string Name { get; set; } = "";

    /// <summary>The mass of one unit of the resource (tonnes).</summary>
    [SitrepUnit(Units.Tonnes)]
    public double Density { get; set; }

    /// <summary>The resource's name as the game shows it, in the game's language, such as "Electric Charge" for <c>ElectricCharge</c>. <c>null</c> where the game gives none.</summary>
    [SitrepUnit(Units.Text)]
    public string? DisplayName { get; set; }

    /// <summary>
    /// The heat one tonne of the resource takes to warm by one kelvin
    /// (<c>PartResourceDefinition.specificHeatCapacity</c>, kJ per tonne-kelvin).
    /// <c>null</c> when the capture carried none.
    /// </summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? SpecificHeatCapacity { get; set; }
}

/// <summary>
/// One part's thermal figures, in <see cref="EditorPartPhysics.Thermal"/>, as the
/// game's own fields name them. The part's temperature limits and its present
/// temperatures are on <c>vessel.parts</c> and <c>editor.parts</c>.
/// </summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorPartThermal
{
    /// <summary>The part's <c>thermalMassModifier</c>, scaling the heat its body takes to warm.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double ThermalMassModifier { get; set; }

    /// <summary>The part's <c>skinThermalMassModifier</c>, scaling the heat its skin takes to warm.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double SkinThermalMassModifier { get; set; }

    /// <summary>The part's <c>skinMassPerArea</c>, the mass of skin over each square metre of its surface (kg).</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double SkinMassPerArea { get; set; }

    /// <summary>The part's <c>heatConductivity</c>, scaling the heat that flows between its skin and its body.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double HeatConductivity { get; set; }

    /// <summary>The part's <c>skinInternalConductionMult</c>.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double SkinInternalConductionMult { get; set; }

    /// <summary>The part's <c>skinSkinConductionMult</c>, scaling the heat that flows between the skin facing the air and the skin behind it.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double SkinSkinConductionMult { get; set; }

    /// <summary>The part's <c>heatConvectiveConstant</c>, scaling the heat the air passing it carries in.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double HeatConvectiveConstant { get; set; }

    /// <summary>The part's <c>emissiveConstant</c>, how well its skin radiates heat, from 0 to 1.</summary>
    [SitrepUnit(Units.Ratio)]
    public double EmissiveConstant { get; set; }

    /// <summary>The part's <c>absorptiveConstant</c>, how much of the light falling on its skin it takes in, from 0 to 1.</summary>
    [SitrepUnit(Units.Ratio)]
    public double AbsorptiveConstant { get; set; }

    /// <summary>Whether the part sits inside a fairing or cargo bay, out of the air and the light (<c>ShieldedFromAirstream</c>).</summary>
    [SitrepUnit(Units.Flag)]
    public bool ShieldedFromAirstream { get; set; }

    /// <summary>The part's heat shield, or <c>null</c> for a part with none.</summary>
    public EditorAblator? Ablator { get; set; }
}

/// <summary>
/// A heat shield's figures, the part's <c>ModuleAblator</c>: it burns its
/// ablative resource away while its skin is hotter than
/// <see cref="AblationTempThresh"/>, carrying the heat off with it.
/// </summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorAblator
{
    /// <summary>The resource the shield burns, by name (<c>ablativeResource</c>).</summary>
    [SitrepUnit(Units.Text)]
    public string Resource { get; set; } = "";

    /// <summary>The module's <c>lossExp</c>, the exponent of the burn rate's rise with temperature.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double LossExp { get; set; }

    /// <summary>The module's <c>lossConst</c>, the scale of the burn rate.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double LossConst { get; set; }

    /// <summary>The module's <c>pyrolysisLossFactor</c>, the heat each unit of burned resource carries off.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double PyrolysisLossFactor { get; set; }

    /// <summary>The skin temperature the shield starts to burn at (<c>ablationTempThresh</c>).</summary>
    [SitrepUnit(Units.Kelvin)]
    public double AblationTempThresh { get; set; }

    /// <summary>The <c>heatConductivity</c> the part takes while its shield faces the air (<c>reentryConductivity</c>).</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double ReentryConductivity { get; set; }

    /// <summary>
    /// The attach node that faces the air while nothing is attached there
    /// (<c>nodeName</c>), when the part's conductivity becomes
    /// <see cref="ReentryConductivity"/>. <c>null</c> when the module goes by its
    /// own downward face instead, facing the air while less than a tenth of that
    /// face is covered.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? NodeName { get; set; }

    /// <summary>
    /// The outward direction of <see cref="NodeName"/>'s node in the part's frame,
    /// as a unit vector, to match against the part's stack attachments.
    /// <c>null</c> when <see cref="NodeName"/> is, or the part has no such node.
    /// </summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3? NodeDirection { get; set; }
}

/// <summary>A part attached at one of another part's stack nodes.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorStackAttachment
{
    /// <summary>The attached part's <c>Id</c>.</summary>
    [SitrepUnit(Units.Id)]
    public string PartId { get; set; } = "";

    /// <summary>The node's outward direction, as a unit vector in the part's frame.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 Direction { get; set; } = new();
}

/// <summary>
/// The two modes of an engine that changes between them, each one of the part's
/// <see cref="EditorPartPhysics.Engines"/>. Only one runs at a time.
/// </summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorEngineModes
{
    /// <summary>Which of the part's engines is the mode it is in, counting from 0.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public int Selected { get; set; }

    /// <summary>Which of the part's engines is the mode it is not in, counting from 0.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public int Other { get; set; }

    /// <summary>
    /// Whether the engine changes mode by itself: when the mode it is in goes out,
    /// for want of air or propellant, and the other can start. <c>false</c> when
    /// only the player changes it.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool SwitchesItself { get; set; }
}

/// <summary>One engine module of a part.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorEngine
{
    /// <summary>Thrust in vacuum at full throttle and a full limiter (kN).</summary>
    [SitrepUnit(Units.Kilonewtons)]
    public double MaxThrust { get; set; }

    /// <summary>The thrust limiter, 0 to 100.</summary>
    [SitrepUnit(Units.Percent)]
    public double ThrustPercentage { get; set; }

    /// <summary>Whether the throttle cannot move it, as for a solid booster.</summary>
    [SitrepUnit(Units.Flag)]
    public bool ThrottleLocked { get; set; }

    /// <summary>The propellants it burns and their ratios.</summary>
    public List<EditorPropellant> Propellants { get; set; } = new();

    /// <summary>Specific impulse against air pressure: the keys of the game's curve, with the tangents it interpolates by.</summary>
    public List<EditorCurveKey> IspCurve { get; set; } = new();

    /// <summary>How far the gimbal turns the thrust each way (degrees). Zero for a fixed engine.</summary>
    [SitrepUnit(Units.Degrees)]
    public double GimbalRange { get; set; }

    /// <summary>
    /// The point the gimbal turns the thrust about, the mean of the engine's pivots
    /// (metres, in the part's frame). <c>null</c> for an engine no gimbal turns.
    /// </summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3? GimbalPosition { get; set; }

    /// <summary>
    /// The first of the two axes the gimbal turns the thrust about, with the gimbal
    /// centred (a unit vector in the part's frame). Where the engine has several
    /// nozzles it is that of the first the gimbal turns. <c>null</c> for an engine no
    /// gimbal turns, as every gimbal figure after it is.
    /// </summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3? GimbalAxisX { get; set; }

    /// <summary>The second axis the gimbal turns the thrust about, across <see cref="GimbalAxisX"/> (a unit vector in the part's frame).</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3? GimbalAxisY { get; set; }

    /// <summary>How far the gimbal turns the positive way about <see cref="GimbalAxisX"/> at a full limiter (degrees).</summary>
    [SitrepUnit(Units.Degrees)]
    public double? GimbalRangeXPositive { get; set; }

    /// <summary>How far the gimbal turns the negative way about <see cref="GimbalAxisX"/> at a full limiter (degrees, not negative).</summary>
    [SitrepUnit(Units.Degrees)]
    public double? GimbalRangeXNegative { get; set; }

    /// <summary>How far the gimbal turns the positive way about <see cref="GimbalAxisY"/> at a full limiter (degrees).</summary>
    [SitrepUnit(Units.Degrees)]
    public double? GimbalRangeYPositive { get; set; }

    /// <summary>How far the gimbal turns the negative way about <see cref="GimbalAxisY"/> at a full limiter (degrees, not negative).</summary>
    [SitrepUnit(Units.Degrees)]
    public double? GimbalRangeYNegative { get; set; }

    /// <summary>The gimbal limiter the player set, 0 to 100: the share of its range the gimbal uses.</summary>
    [SitrepUnit(Units.Percent)]
    public double? GimbalLimiter { get; set; }

    /// <summary>Whether the player has locked the gimbal, which holds it centred.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? GimbalLock { get; set; }

    /// <summary>
    /// How fast the gimbal follows the controls, as the game's
    /// <c>gimbalResponseSpeed</c> (the fraction of the swing still to make, per
    /// second). <c>null</c> also for a gimbal that answers at once.
    /// </summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? GimbalResponseSpeed { get; set; }

    /// <summary>Where the thrust acts, the mean of the engine's thrust transforms (metres, in the part's frame).</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 ThrustPosition { get; set; } = new();

    /// <summary>The way the thrust pushes the craft, as a unit vector in the part's frame.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 ThrustDirection { get; set; } = new();

    /// <summary>
    /// Where the thrust acts with the gimbal centred, however far the controls have
    /// swung the nozzle when <see cref="ThrustPosition"/> is read (metres, in the
    /// part's frame). <c>null</c> for an engine no gimbal turns.
    /// </summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3? RestThrustPosition { get; set; }

    /// <summary>
    /// The way the thrust pushes the craft with the gimbal centred, however far the
    /// controls have swung the nozzle when <see cref="ThrustDirection"/> is read (a
    /// unit vector in the part's frame). <c>null</c> for an engine no gimbal turns.
    /// </summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3? RestThrustDirection { get; set; }

    /// <summary>
    /// How an air-breathing engine's fuel flow scales with the air's density, as
    /// the game's curve: the keys' <c>Time</c> is the density as a fraction of
    /// sea-level air at Kerbin. Empty for an engine whose flow does not follow the air.
    /// </summary>
    public List<EditorCurveKey> AtmCurve { get; set; } = new();

    /// <summary>
    /// How an air-breathing engine's fuel flow scales with the craft's speed, as
    /// the game's curve: the keys' <c>Time</c> is the Mach number. Empty for an
    /// engine whose flow does not follow speed.
    /// </summary>
    public List<EditorCurveKey> VelCurve { get; set; } = new();

    /// <summary>
    /// The share of its full fuel flow below which the engine goes out, when the
    /// air's density and the craft's speed cut the flow that far, as the game's
    /// <c>flameoutBar</c>. <c>null</c> where the game could not say.
    /// </summary>
    [SitrepUnit(Units.Ratio)]
    public double? FlameoutFlow { get; set; }

    /// <summary>
    /// How fast the engine's thrust follows a rising throttle, as the game's
    /// <c>engineAccelerationSpeed</c> (the fraction of full throttle per second).
    /// <c>null</c> for an engine that answers the throttle at once.
    /// </summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? AccelerationSpeed { get; set; }

    /// <summary>
    /// How fast the engine's thrust follows a falling throttle, the counterpart of
    /// <see cref="AccelerationSpeed"/>. <c>null</c> for an engine that answers the throttle at once.
    /// </summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? DecelerationSpeed { get; set; }
}

/// <summary>One propellant an engine burns.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorPropellant
{
    /// <summary>The resource name.</summary>
    [SitrepUnit(Units.Text)]
    public string Name { get; set; } = "";

    /// <summary>The share of the mixture this propellant makes.</summary>
    [SitrepUnit(Units.Ratio)]
    public double Ratio { get; set; }
}

/// <summary>One key of a game curve: the value at a point and the tangents to either side.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorCurveKey
{
    /// <summary>The point on the curve's axis. For specific impulse, air pressure in atmospheres.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double Time { get; set; }

    /// <summary>The curve's value at the point. For specific impulse, seconds.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double Value { get; set; }

    /// <summary>The slope arriving at the point.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double InTangent { get; set; }

    /// <summary>The slope leaving the point.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double OutTangent { get; set; }
}

/// <summary>A part's lifting surface, a wing or a control surface.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorLiftingSurface
{
    /// <summary>The lift coefficient the game gives the surface (<c>deflectionLiftCoeff</c>).</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double DeflectionLiftCoeff { get; set; }

    /// <summary>The surface's normal, as a unit vector in the part's frame, with the module's axis and sign applied.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 Normal { get; set; } = new();

    /// <summary>Whether the surface makes its own drag in place of a drag cube.</summary>
    [SitrepUnit(Units.Flag)]
    public bool UseInternalDragModel { get; set; }

    /// <summary>How far a control surface deflects under control (degrees). <c>null</c> for a fixed surface.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? CtrlSurfaceRange { get; set; }

    /// <summary>
    /// The share of a control surface's lift that turns with its deflection, 0 to 1
    /// (<c>ctrlSurfaceArea</c>). <c>null</c> for a fixed surface.
    /// </summary>
    [SitrepUnit(Units.Ratio)]
    public double? CtrlSurfaceArea { get; set; }

    /// <summary>Whether a control surface ignores pitch commands. <c>null</c> for a fixed surface.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? IgnorePitch { get; set; }

    /// <summary>
    /// The game's name for the curves the surface lifts and drags by
    /// (<c>liftingSurfaceCurve</c>): <c>"Default"</c> for a wing,
    /// <c>"CapsuleBottom"</c> for a capsule's base or a heat shield,
    /// <c>"SpeedBrake"</c> for an airbrake, <c>"Custom"</c> for a part with curves
    /// of its own. <c>null</c> when the capture carried none.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? LiftCurve { get; set; }

    /// <summary>
    /// Whether the surface lifts with the air on either side. <c>false</c> for one
    /// that lifts only when the air meets the side <see cref="Normal"/> points to.
    /// <c>null</c> when the capture carried none.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? Omnidirectional { get; set; }

    /// <summary>
    /// Whether the lift acts across the airflow only, with no share along it.
    /// <c>null</c> when the capture carried none.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? PerpendicularOnly { get; set; }

    /// <summary>
    /// Whether the surface takes the place of the part's body lift. <c>false</c>
    /// for a part that has both. <c>null</c> when the capture carried none.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? DisableBodyLift { get; set; }

    /// <summary>
    /// The <c>Id</c> of the part attached over the surface, which switches off its
    /// lift and drag until the two separate. <c>null</c> when nothing is attached
    /// there, and for a surface no attached part switches off.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string? CoveringPartId { get; set; }

    /// <summary>The flap of an airbrake, or <c>null</c> for any other surface.</summary>
    public EditorAirbrake? Airbrake { get; set; }
}

/// <summary>An airbrake's flap: the normal the air meets on it closed and open.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorAirbrake
{
    /// <summary>
    /// The normal the game drags the flap by while it is closed, as a unit vector in the part's frame.
    /// </summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 RetractedNormal { get; set; } = new();

    /// <summary>
    /// The normal the game drags the flap by while it is open to the angle set on
    /// the part, as a unit vector in the part's frame.
    /// <internal>
    /// The game turns the flap's transform by the angle and then turns the normal
    /// read off it by the angle again, so this is not the drawn flap's normal.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 DeployedNormal { get; set; } = new();

    /// <summary>Whether the flap is open.</summary>
    [SitrepUnit(Units.Flag)]
    public bool Deployed { get; set; }
}

/// <summary>A part's wheel: where it meets the ground and what it can brake with.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorWheel
{
    /// <summary>The wheel's radius (metres).</summary>
    [SitrepUnit(Units.Metres)]
    public double Radius { get; set; }

    /// <summary>The wheel's centre, in the part's frame (metres).</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 Centre { get; set; } = new();

    /// <summary>The brake torque at full brakes, or <c>null</c> for a wheel with no brake (kN·m).</summary>
    [SitrepUnit(Units.Kilonewtons)]
    public double? BrakeTorque { get; set; }

    /// <summary>Whether the wheel is down in the editor. A retractable wheel that is up carries no weight.</summary>
    [SitrepUnit(Units.Flag)]
    public bool Deployed { get; set; }

    /// <summary>The seconds a retractable wheel takes to deploy, or <c>null</c> for one that does not retract or whose deployment could not be read (s).</summary>
    [SitrepUnit(Units.Seconds)]
    public double? DeploySeconds { get; set; }

    /// <summary>The seconds a retractable wheel takes to retract, or <c>null</c> for one that does not retract or whose deployment could not be read (s).</summary>
    [SitrepUnit(Units.Seconds)]
    public double? RetractSeconds { get; set; }
}

/// <summary>A part's reaction wheel and the torque it gives about each axis.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorReactionWheel
{
    /// <summary>Pitch torque, the game's <c>PitchTorque</c>, in newton metres. The game states it in kilonewton metres and the provider converts.</summary>
    [SitrepUnit("N\u00b7m")]
    public double PitchTorque { get; set; }

    /// <summary>Yaw torque, in the same unit as <see cref="PitchTorque"/>.</summary>
    [SitrepUnit("N\u00b7m")]
    public double YawTorque { get; set; }

    /// <summary>Roll torque, in the same unit as <see cref="PitchTorque"/>.</summary>
    [SitrepUnit("N\u00b7m")]
    public double RollTorque { get; set; }
}

/// <summary>One RCS module of a part: the thrusters it fires and what they burn.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorRcs
{
    /// <summary>The thrust of one thruster at full power, the game's <c>thrusterPower</c> (kN).</summary>
    [SitrepUnit(Units.Kilonewtons)]
    public double ThrusterPower { get; set; }

    /// <summary>The thrust limiter, 0 to 100.</summary>
    [SitrepUnit(Units.Percent)]
    public double ThrustPercentage { get; set; }

    /// <summary>Whether a thruster that is asked for any share of its power above <see cref="FullThrustMin"/> fires at full power.</summary>
    [SitrepUnit(Units.Flag)]
    public bool FullThrust { get; set; }

    /// <summary>The share of its power a thruster is asked for, from 0 to 1, from which it fires at full power when <see cref="FullThrust"/> is set.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double FullThrustMin { get; set; }

    /// <summary>The propellants the thrusters burn and their ratios.</summary>
    public List<EditorPropellant> Propellants { get; set; } = new();

    /// <summary>Specific impulse against air pressure: the keys of the game's curve, with the tangents it interpolates by.</summary>
    public List<EditorCurveKey> IspCurve { get; set; } = new();

    /// <summary>The way each thruster pushes the craft, as unit vectors in the part's frame, one per thruster.</summary>
    [SitrepUnit(Units.NotApplicable)]
    [SitrepFrame(Frames.PartLocal)]
    public List<Vec3> ThrusterDirections { get; set; } = new();
}

/// <summary>
/// How a canopy opens, in <see cref="EditorParachute.Opening"/>: first part way,
/// then, once that has finished and the craft is low enough, fully. At a share
/// <c>s</c> of either time the part's drag cube is <c>s</c> to the power of
/// <c>Curve</c> of the way from the cube before to the cube after.
/// </summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorCanopyOpening
{
    /// <summary>How long the canopy takes to go from stowed to semi-deployed (seconds).</summary>
    [SitrepUnit(Units.Seconds)]
    public double SemiDeploySeconds { get; set; }

    /// <summary>How long the canopy takes to go from semi-deployed to fully deployed (seconds).</summary>
    [SitrepUnit(Units.Seconds)]
    public double DeploySeconds { get; set; }

    /// <summary>The power of the share of the time gone that the drag cube follows.</summary>
    [SitrepUnit(Units.Ratio)]
    public double Curve { get; set; }
}

/// <summary>A part's parachute.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorParachute
{
    /// <summary>The lowest air pressure the canopy opens in (atmospheres).</summary>
    [SitrepUnit(Units.Ratio)]
    public double MinAirPressureToOpen { get; set; }

    /// <summary>The height above the ground the canopy opens fully at (metres).</summary>
    [SitrepUnit(Units.Metres)]
    public double DeployAltitude { get; set; }

    /// <summary>The part's drag cube with the canopy semi-deployed. <c>null</c> when the part has none.</summary>
    public EditorDragCube? SemiDeployed { get; set; }

    /// <summary>The part's drag cube with the canopy fully deployed. <c>null</c> when the part has none.</summary>
    public EditorDragCube? Deployed { get; set; }

    /// <summary>How the canopy's drag grows as it opens. <c>null</c> when the game could not say how long it takes.</summary>
    public EditorCanopyOpening? Opening { get; set; }

    /// <summary>
    /// The temperature the canopy survives (kelvin). An armed canopy opens only
    /// once the air ahead of the craft is no hotter than this times
    /// <see cref="SafeMult"/>. <c>null</c> when the game did not say.
    /// </summary>
    [SitrepUnit(Units.Kelvin)]
    public double? ChuteMaxTemp { get; set; }

    /// <summary>The share of <see cref="ChuteMaxTemp"/> the air ahead of the craft must be under for the game to call opening safe. <c>null</c> when the game did not say.</summary>
    [SitrepUnit(Units.Ratio)]
    public double? SafeMult { get; set; }

    /// <summary>
    /// The air ahead of the craft is taken as hotter than the air around it by
    /// this plus the Mach number, to the power <see cref="MachHeatMultPow"/>.
    /// <c>null</c> when the game did not say.
    /// </summary>
    [SitrepUnit(Units.Ratio)]
    public double? MachHeatMultBase { get; set; }

    /// <summary>What the Mach number is multiplied by to bring that heating in: none of it at 0.8, all of it from 1.5. <c>null</c> when the game did not say.</summary>
    [SitrepUnit(Units.Ratio)]
    public double? MachHeatMultScalar { get; set; }

    /// <summary>The power in <see cref="MachHeatMultBase"/>'s rule. <c>null</c> when the game did not say.</summary>
    [SitrepUnit(Units.Ratio)]
    public double? MachHeatMultPow { get; set; }

    /// <summary>The risk the player lets an armed canopy open at: 0 only when the game calls it safe, 1 when risky too, 2 at any speed. <c>null</c> when the game did not say.</summary>
    [SitrepUnit(Units.Count)]
    public double? AutomateSafeDeploy { get; set; }
}

/// <summary>
/// One canopy whose drag is its own area's, as it is set up on its part. Useful
/// for predicting how fast the craft comes down under it. Used by the flight
/// prediction in planning mode.
///
/// <para>Every figure is <c>null</c> when the canopy could not be read, so a
/// craft that carries one is never mistaken for a craft without.</para>
/// <internal>
/// RealChute's canopies: its module is no <c>ModuleParachute</c> and pushes on
/// the craft directly, so the part carries no deployed drag cube to read.
/// </internal>
/// </summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorCanopy
{
    /// <summary>The canopy's drag coefficient, by its area.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? DragCoefficient { get; set; }

    /// <summary>The canopy's area part open (m²).</summary>
    [SitrepUnit(Units.SquareMetres)]
    public double? PartOpenArea { get; set; }

    /// <summary>The canopy's area fully open (m²).</summary>
    [SitrepUnit(Units.SquareMetres)]
    public double? OpenArea { get; set; }

    /// <summary>How long the canopy takes to open part way (seconds).</summary>
    [SitrepUnit(Units.Seconds)]
    public double? PartOpenSeconds { get; set; }

    /// <summary>How long the canopy takes from part open to fully open (seconds).</summary>
    [SitrepUnit(Units.Seconds)]
    public double? OpenSeconds { get; set; }

    /// <summary>The lowest air pressure the canopy opens in (atmospheres). <c>null</c> for one that opens below a height instead.</summary>
    [SitrepUnit(Units.Ratio)]
    public double? MinAirPressureToOpen { get; set; }

    /// <summary>The height above the ground the canopy may open below (metres). <c>null</c> for one that opens by air pressure instead.</summary>
    [SitrepUnit(Units.Metres)]
    public double? OpensBelow { get; set; }

    /// <summary>The height above the ground the canopy opens fully at (metres).</summary>
    [SitrepUnit(Units.Metres)]
    public double? DeployAltitude { get; set; }

    /// <summary>The height above the ground the canopy is cut away at (metres). <c>null</c> for one that is never cut.</summary>
    [SitrepUnit(Units.Metres)]
    public double? CutAltitude { get; set; }

    /// <summary>How long the canopy stays packed after it is armed (seconds).</summary>
    [SitrepUnit(Units.Seconds)]
    public double? DelaySeconds { get; set; }

    /// <summary>Whether the canopy stays packed while the craft climbs.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? DescendingOnly { get; set; }
}

/// <summary>
/// One module of a part that draws or makes electric charge, at its rated
/// figure. Read from the module's config, so it is the same in the editor as in
/// flight. Useful for predicting the craft's charge over a flight. Used by
/// the flight prediction in planning mode.
///
/// <para>Only the modules named in <see cref="Kind"/> are read. A solar panel's
/// temperature and age efficiency are not carried: the figure is the panel's
/// rate with both at 1.</para>
/// </summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorPowerFlow
{
    /// <summary>The module's class name, for example <c>"ModuleCommand"</c>.</summary>
    [SitrepUnit(Units.Text)]
    public string Module { get; set; } = "";

    /// <summary>
    /// What the module is. <c>"solarPanel"</c>, <c>"alternator"</c>, <c>"generator"</c>
    /// and <c>"converter"</c> make charge (a converter or generator that also takes
    /// charge in carries the net); <c>"command"</c>, <c>"reactionWheel"</c>,
    /// <c>"light"</c>, <c>"servo"</c> (a robotic motor) and <c>"transmitter"</c>
    /// draw it. A converter's
    /// inputs other than charge are not carried.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Kind { get; set; } = "";

    /// <summary>
    /// Charge per second at the module's rating: positive makes it, negative
    /// draws it. A servo's is its draw at full motor output, as the game
    /// figures it from the servo's base rate, motor output, speed and
    /// efficiency. A solar panel's is its output facing the star head on at the
    /// distance where the sun curve reads 1; a reaction wheel's is its draw
    /// under full steering demand; a transmitter's is its draw while sending.
    /// </summary>
    [SitrepUnit(Units.ResourceUnitsPerSecond)]
    public double Rate { get; set; }

    /// <summary>
    /// Whether the module is running as the craft stands in the editor: a
    /// generator that is always on, a panel that is out, a light that is lit.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool OnByDefault { get; set; }

    /// <summary>
    /// What the module's rate depends on. <c>"constant"</c>: the rate while it
    /// is on. <c>"steering"</c>: the share of full steering demand.
    /// <c>"transmission"</c>: only while data is sent. <c>"engine"</c>: while an
    /// engine on the craft is burning. <c>"rotor"</c>: while the robotic rotor
    /// on the part turns, read at its rpm limit; an alternator's output falls in
    /// proportion to the rotor's rpm below it. <c>"servoMotion"</c>: only while
    /// a hinge, piston or rotation servo moves, at the draw for its traverse
    /// velocity, the fastest it moves.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Demand { get; set; } = "constant";

    /// <summary>The panel's own figures. <c>null</c> unless <see cref="Kind"/> is <c>"solarPanel"</c>.</summary>
    public EditorSolarPanel? Panel { get; set; }
}

/// <summary>How a solar panel meets the light: which way it faces and how its output falls off with distance from the star.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorSolarPanel
{
    /// <summary>
    /// <c>"flat"</c>: output follows the cosine of the angle between the star and
    /// <see cref="Normal"/>. <c>"cylindrical"</c>: output follows the sine of that
    /// angle, taking <see cref="Normal"/> as the cylinder's axis. <c>"spherical"</c>:
    /// a fixed quarter of the rate, whichever way the craft turns.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Shape { get; set; } = "flat";

    /// <summary>Whether the panel turns to face the star by itself, so that its output does not depend on how the craft is turned.</summary>
    [SitrepUnit(Units.Flag)]
    public bool Tracking { get; set; }

    /// <summary>The panel's face (or a cylindrical panel's axis) as a unit vector in the part's frame.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 Normal { get; set; } = new();

    /// <summary>
    /// The output multiplier against distance from the star in metres, as the keys of the game's
    /// curve. Empty when the panel does not follow a curve of its own, and
    /// <see cref="RatedDistance"/> then says how its output falls off.
    /// </summary>
    public List<EditorCurveKey> SunCurve { get; set; } = new();

    /// <summary>
    /// How far from the star's surface the panel makes its rate (metres). The
    /// output multiplier elsewhere is the square of this over the distance from
    /// the star's surface. <c>null</c> when the panel follows
    /// <see cref="SunCurve"/> instead.
    /// <internal>
    /// ModuleDeployableSolarPanel scales by vessel.solarFlux over
    /// PhysicsGlobals.SolarLuminosityAtHome unless its useCurve is set, and
    /// FlightIntegrator measures that flux from the star's surface.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Metres)]
    public double? RatedDistance { get; set; }

    /// <summary>
    /// The line the game tests for anything between the panel and the star.
    /// <c>null</c> when the panel names no point to test from, and the panel is
    /// then taken to see the star whenever its craft does.
    /// </summary>
    public EditorPanelSunRay? SunRay { get; set; }
}

/// <summary>
/// The line of sight a solar panel needs to the star. The game draws one line
/// from <see cref="Origin"/>, moved <see cref="Offset"/> toward the star, on
/// toward the star, and the panel makes nothing while any solid part of the
/// craft other than the panel itself lies on it. A solid the line starts
/// inside does not count. Useful for predicting when a craft's own parts shade
/// a panel.
/// </summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorPanelSunRay
{
    /// <summary>The point the line starts from, as the panel stands (metres, in the part's frame).</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3 Origin { get; set; } = new();

    /// <summary>How far toward the star the line's start is moved from <see cref="Origin"/> (metres).</summary>
    [SitrepUnit(Units.Metres)]
    public double Offset { get; set; }

    /// <summary>
    /// A point on the axis a tracking panel turns about (metres, in the part's
    /// frame). <see cref="Origin"/> turns with the panel about this axis.
    /// <c>null</c> for a panel with no pivot.
    /// </summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3? PivotOrigin { get; set; }

    /// <summary>The axis a tracking panel turns about, as a unit vector in the part's frame. <c>null</c> for a panel with no pivot.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.PartLocal)]
    public Vec3? PivotAxis { get; set; }
}

/// <summary>
/// The body the craft in the vehicle editor launches from and the site it
/// launches at: the body's size, gravity and spin, the air above the site, and
/// where the craft stands on the pad. A single object, or <c>null</c> when no
/// editor is open.
///
/// <para>Separate from <c>editor.physics</c> because it does not follow edits:
/// it changes when the launch site is changed, and the temperatures are as the
/// game gives them at the time they were read, so the table is read again each
/// time the site changes.</para>
///
/// <para>Held at the home command, for the reason given on <c>editor.craft</c>.</para>
/// </summary>
/// <category>Editor</category>
[SitrepContract]
[SitrepTopic("editor.launch", DisplayName = "Editor launch site")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorLaunch
{
    /// <summary>The launch site's name as the game keys it.</summary>
    [SitrepUnit(Units.Text)]
    public string SiteName { get; set; } = "";

    /// <summary>The site's latitude on <see cref="BodyName"/> (degrees).</summary>
    [SitrepUnit(Units.Degrees)]
    public double Latitude { get; set; }

    /// <summary>The site's longitude on <see cref="BodyName"/> (degrees).</summary>
    [SitrepUnit(Units.Degrees)]
    public double Longitude { get; set; }

    /// <summary>The height of the site's pad above the body's datum (metres).</summary>
    [SitrepUnit(Units.Metres)]
    public double Altitude { get; set; }

    /// <summary>The body the site is on.</summary>
    [SitrepUnit(Units.Text)]
    public string BodyName { get; set; } = "";

    /// <summary>The body's air, or <c>null</c> for a body with none.</summary>
    public EditorAtmosphere? Atmosphere { get; set; }

    /// <summary>
    /// The compass heading a craft placed at the site points along, clockwise from
    /// north (degrees). For a runway, the direction of take-off.
    /// </summary>
    [SitrepUnit(Units.Degrees)]
    public double Heading { get; set; }
}

/// <summary>The air over a launch site, in <see cref="EditorLaunch.Atmosphere"/>.</summary>
/// <category>Editor</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EditorAtmosphere
{
    /// <summary>The height the air ends at (metres).</summary>
    [SitrepUnit(Units.Metres)]
    public double Depth { get; set; }

    /// <summary>The air's molar mass (kg/mol).</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double MolarMass { get; set; }

    /// <summary>The air's adiabatic index.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double AdiabaticIndex { get; set; }

    /// <summary>The altitudes the pressure and temperature rows are read at, lowest first (metres above the body's datum).</summary>
    [SitrepUnit(Units.Metres)]
    public List<double> Altitude { get; set; } = new();

    /// <summary>The air pressure at each altitude (kPa).</summary>
    [SitrepUnit(Units.Kilopascals)]
    public List<double> Pressure { get; set; } = new();

    /// <summary>The air temperature at each altitude over the site as it is now (kelvin).</summary>
    [SitrepUnit(Units.Kelvin)]
    public List<double> Temperature { get; set; } = new();

    /// <summary>The body's <c>convectionMultiplier</c>, scaling the heat its air carries into a craft. <c>null</c> when the capture carried none.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? ConvectionMultiplier { get; set; }

    /// <summary>The body's <c>shockTemperatureMultiplier</c>, scaling the temperature of the shock in front of a craft. <c>null</c> when the capture carried none.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? ShockTemperatureMultiplier { get; set; }

    /// <summary>The save's re-entry heating setting as a multiplier (1 at 100%), which scales the heat the air carries in. <c>null</c> when the capture carried none.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? ReentryHeatScale { get; set; }
}
