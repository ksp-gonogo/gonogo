#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif
using System.Collections.Generic;

namespace Sitrep.Contract;

/// <summary>
/// How far the craft in the editor would reach one node of the network: a ground
/// station, as the comms model in use limits a link between the two by range.
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsEditorLinkNode
{
    /// <summary>The node's join key, the <see cref="CommsGroundStation.Id"/> of the station it is.</summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";

    /// <summary>The node's name as the player reads it in game.</summary>
    [SitrepUnit(Units.Text)]
    public string Name { get; set; } = "";

    /// <summary>
    /// The greatest separation, in metres, at which the craft and the node carry
    /// a link. <c>0</c> means nothing reaches, for a craft with no antenna say.
    /// <c>null</c> means the model states no range limit for the pair, and a
    /// consumer predicts from line of sight alone.
    /// </summary>
    [SitrepUnit(Units.Metres)]
    public double? ReachMeters { get; set; }

    /// <summary>The longest range of the craft's relay antenna against the station's relay antenna, from the game's range model, in metres. Null where either has no power.</summary>
    [SitrepUnit(Units.Metres)]
    public double? RelayRelayRange { get; set; }

    /// <summary>The longest range of the craft's relay antenna against the station's transmit antenna, in metres. Null where either has no power.</summary>
    [SitrepUnit(Units.Metres)]
    public double? CraftRelayStationTransmitRange { get; set; }

    /// <summary>The longest range of the station's relay antenna against the craft's transmit antenna, in metres. Null where either has no power.</summary>
    [SitrepUnit(Units.Metres)]
    public double? StationRelayCraftTransmitRange { get; set; }
}

/// <summary>
/// The <c>comms.editorLinks</c> payload: how far the craft open in the vehicle
/// editor would reach each ground station, from its antennas and the comms
/// model in use. Absent while no editor is open or no comms model is
/// in use. Useful for predicting when the craft on the pad can and cannot be
/// reached once it flies.
///
/// <para>Every antenna is taken as extended: a deployable antenna starts
/// retracted in flight, and the figures here are those once it is out.</para>
///
/// <para>Held at the home command, like the craft it describes, so each command
/// centre reads it after its own delay home.</para>
/// <internal>
/// Built on the main thread by <see cref="ICommsEditorLinks"/> from the editor
/// ship's modules and published only when it changed.
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("comms.editorLinks", DisplayName = "Editor craft links")]
public class CommsEditorLinks
{
    /// <summary>
    /// The speed signals travel at under the game's delay setting, in metres per
    /// second: the speed of light scaled by the setting. <c>null</c> when signal
    /// delay is switched off. One-way delay over a distance is that distance
    /// divided by this.
    /// </summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? SignalSpeed { get; set; }

    /// <summary>The craft's reach to every ground station, in a stable order. Empty when the model reads none, never null.</summary>
    public IReadOnlyList<CommsEditorLinkNode> Nodes { get; set; } = new List<CommsEditorLinkNode>();

    /// <summary>
    /// The craft's ranges to every other craft of the save that carries an
    /// antenna the game links through, in a stable order: each <c>Id</c> is that
    /// craft's <c>"vessel:&lt;guid&gt;"</c>, and the three ranges read the way a
    /// station's do, with the other craft in the station's place. Empty where
    /// the save holds none or the model reads none, never null.
    /// </summary>
    public IReadOnlyList<CommsEditorLinkNode> Craft { get; set; } = new List<CommsEditorLinkNode>();

    /// <summary>The range curve of the antenna that sets the craft's relay range. Null where there is none.</summary>
    public IReadOnlyList<CommsStockCurveKey>? RelayCurve { get; set; }

    /// <summary>The range curve of the antenna that sets the craft's transmit range. Null where there is none.</summary>
    public IReadOnlyList<CommsStockCurveKey>? TransmitCurve { get; set; }
}

/// <summary>
/// One antenna of the craft in the editor, as a comms backend sums them.
/// </summary>
/// <category>Comms models</category>
public sealed class EditorAntenna
{
    /// <summary>The antenna's own range, in metres.</summary>
    public double Power { get; set; }

    /// <summary>Whether the antenna is a relay.</summary>
    public bool Relay { get; set; }

    /// <summary>Whether the antenna's power adds to the other combinable antennas'.</summary>
    public bool Combinable { get; set; }

    /// <summary>The exponent the antenna's power is weighted by when combined.</summary>
    public double CombinableExponent { get; set; }

    /// <summary>The antenna's range curve, or null where it could not be read.</summary>
    public IReadOnlyList<CommsStockCurveKey>? RangeCurve { get; set; }
}

/// <summary>
/// A comms backend that can say how far a craft built from the given antennas
/// would reach each ground station, before the craft exists. A companion to
/// <see cref="ICommsBackend"/>: a backend that is not one of these publishes no
/// <c>comms.editorLinks</c>.
///
/// <para>Called on the main thread.</para>
/// </summary>
/// <category>Comms models</category>
public interface ICommsEditorLinks
{
    /// <summary>The craft's links, or null when the backend cannot read the network now.</summary>
    CommsEditorLinks? EditorLinks(IReadOnlyList<EditorAntenna> antennas, bool hasRelayEnabler);
}
