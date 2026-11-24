using System.Collections.Generic;
#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// What a flight model needs of the active vessel that is not already on
/// <c>vessel.parts</c>: each part's figures, in the shape <c>editor.physics</c>
/// gives them for the craft in the vehicle editor, and the air of the body the
/// vessel is about. A single object, or <c>null</c> when there is no active
/// vessel. Useful for predicting the flight of a craft already flying, such as
/// the burns of its manoeuvre nodes.
///
/// <para>Each row's <see cref="EditorPartPhysics.Id"/> is the part's
/// <c>Id</c> on <c>vessel.parts</c>. The figures are read again whenever the
/// vessel's parts change, so for a moment around a staging or a docking the
/// two Topics can list different parts.</para>
/// </summary>
/// <category>Parts</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("vessel.flightModel", DisplayName = "Vessel flight model")]
public class VesselFlightModel
{
    /// <summary>The <c>Id</c> of the vessel's root part on <c>vessel.parts</c>, the part every other is turned against.</summary>
    [SitrepUnit(Units.Id)]
    public string RootPartId { get; set; } = "";

    /// <summary>
    /// The aerodynamics the game flies the vessel with: <c>"stock"</c>, the id
    /// of the mod's model when a mod replaces the game's own, or
    /// <c>"unmodelled"</c> when the game's own drag does not act on the vessel
    /// and no model stands in for it.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Aerodynamics { get; set; } = "stock";

    /// <summary>One row per part on the vessel, in the order of <c>vessel.parts</c>.</summary>
    public List<EditorPartPhysics> Parts { get; set; } = new();

    /// <summary>The body the vessel is about, by name.</summary>
    [SitrepUnit(Units.Text)]
    public string BodyName { get; set; } = "";

    /// <summary>The air of that body, or <c>null</c> for a body with none.</summary>
    public EditorAtmosphere? Atmosphere { get; set; }

    /// <summary>The payload's provenance, always <c>"vessel:&lt;guid&gt;"</c> for the active vessel.</summary>
    public PayloadMeta Meta { get; set; } = new();
}
