#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif
using System.Collections.Generic;

namespace Sitrep.Contract;

/// <summary>
/// One key of an antenna's range curve, as the game's own curve holds it with its
/// tangents worked out. The curve gives a link's strength from its normalized
/// range: <c>time</c> is the normalized range, 0 at the edge of range and 1 at no
/// separation, and <c>value</c> the strength there, 0 to 1.
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsStockCurveKey
{
    /// <summary>The normalized range this key sits at.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double Time { get; set; }

    /// <summary>The strength at this key.</summary>
    [SitrepUnit(Units.Ratio)]
    public double Value { get; set; }

    /// <summary>The slope the curve arrives at this key with, in strength per unit of normalized range.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double InTangent { get; set; }

    /// <summary>The slope the curve leaves this key with, in strength per unit of normalized range.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double OutTangent { get; set; }
}

/// <summary>
/// What the game's range model says of one pair of nodes: the longest range of
/// each way the pair's antennas can be matched, and the scale on the pair's signal.
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsStockPair
{
    /// <summary>The pair's first node, the lesser of the two ids in ordinal order.</summary>
    [SitrepUnit(Units.Id)]
    public string First { get; set; } = "";

    /// <summary>The pair's second node.</summary>
    [SitrepUnit(Units.Id)]
    public string Second { get; set; } = "";

    /// <summary>The longest range of the first node's relay antenna against the second's, in metres. Null where either has no relay power, so that matching cannot carry.</summary>
    [SitrepUnit(Units.Metres)]
    public double? RelayRelayRange { get; set; }

    /// <summary>The longest range of the first node's relay antenna against the second's transmit antenna, in metres. Null where either has no power in that matching.</summary>
    [SitrepUnit(Units.Metres)]
    public double? FirstRelaySecondTransmitRange { get; set; }

    /// <summary>The longest range of the second node's relay antenna against the first's transmit antenna, in metres. Null where either has no power in that matching.</summary>
    [SitrepUnit(Units.Metres)]
    public double? SecondRelayFirstTransmitRange { get; set; }

    /// <summary>The scale the game puts on the pair's signal, 1 where nothing modifies it.</summary>
    [SitrepUnit(Units.Ratio)]
    public double SignalMultiplier { get; set; } = 1.0;
}

/// <summary>One node of the network with the figures of its antennas that a link's strength reads.</summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsStockNode
{
    /// <summary>The node's id, as the network's pairs name it.</summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";

    /// <summary>The distance the game adds to the node's separation from any other, in metres.</summary>
    [SitrepUnit(Units.Metres)]
    public double DistanceOffset { get; set; }

    /// <summary>The range curve of the node's relay antenna. Null where the node has no relay antenna.</summary>
    public IReadOnlyList<CommsStockCurveKey>? RelayCurve { get; set; }

    /// <summary>The range curve of the node's transmit antenna. Null where the node has no transmit antenna.</summary>
    public IReadOnlyList<CommsStockCurveKey>? TransmitCurve { get; set; }

    /// <summary>
    /// The node's links in the order the game holds them, by place: each entry is
    /// the id of the node at the link's other end, or empty for a place holding no
    /// link. The game's route search takes a node's links in this order. Null where
    /// the order could not be read, which is not an empty list: a node with no
    /// links has an empty list.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public IReadOnlyList<string>? LinkOrder { get; set; }

    /// <summary>
    /// The places of <c>linkOrder</c> holding no link, in the order the game gives
    /// them to the links the node forms next, the first to the next link. A link
    /// formed when none is left takes a new place after the last. Null where
    /// <c>linkOrder</c> is null.
    /// </summary>
    [SitrepUnit(Units.Count)]
    public IReadOnlyList<int>? FreePlaces { get; set; }
}

/// <summary>A body as the game's network blocks a radio path with it: an ellipsoid about the body's centre.</summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsStockOccluder
{
    /// <summary>The body, by the index the propagation provider names it by.</summary>
    [SitrepUnit(Units.Count)]
    public int BodyIndex { get; set; }

    /// <summary>The ellipsoid's semi-axis along the body's x axis, in metres.</summary>
    [SitrepUnit(Units.Metres)]
    public double RadiusX { get; set; }

    /// <summary>The ellipsoid's semi-axis along the body's y axis, in metres.</summary>
    [SitrepUnit(Units.Metres)]
    public double RadiusY { get; set; }

    /// <summary>The ellipsoid's semi-axis along the body's z axis, in metres.</summary>
    [SitrepUnit(Units.Metres)]
    public double RadiusZ { get; set; }
}

/// <summary>
/// The <c>comms.stockModel</c> payload: everything a prediction needs to work out
/// the game's own link between any two nodes of its network at an instant it has
/// placed them for: each pair's longest ranges from the game's range model, each
/// node's range curves and distance offset, and the bodies that block a path.
/// Useful for predicting contact and signal strength of a flight, and so which
/// route home the game picks. Published only when the network, its settings or
/// a node's link order change, never as the craft move.
/// <internal>
/// Built on the main thread from the live network by <see cref="ICommsStockModel"/>,
/// so the range model in force, the difficulty settings and any part's own curve are
/// in the numbers.
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("comms.stockModel", DisplayName = "Stock network model")]
public class CommsStockModel
{
    /// <summary>Each pair of nodes the network considers, in a stable order. Empty, never null.</summary>
    public IReadOnlyList<CommsStockPair> Pairs { get; set; } = new List<CommsStockPair>();

    /// <summary>Each node's curves and offset, in a stable order. Empty, never null.</summary>
    public IReadOnlyList<CommsStockNode> Nodes { get; set; } = new List<CommsStockNode>();

    /// <summary>Each body that blocks a radio path. Empty, never null.</summary>
    public IReadOnlyList<CommsStockOccluder> Occluders { get; set; } = new List<CommsStockOccluder>();

    /// <summary>
    /// The game time the nodes' link order was read at. The order has stood since
    /// then: a link that forms or closes publishes the model again with a later
    /// time. Null where no node states a link order.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? LinkOrderUt { get; set; }
}

/// <summary>
/// A comms backend that can say the game's own link model for its network, from
/// the live network. A companion to <see cref="ICommsBackend"/>: a backend that is
/// not one of these publishes no <c>comms.stockModel</c>.
///
/// <para>Called on the main thread.</para>
/// </summary>
/// <category>Comms models</category>
public interface ICommsStockModel
{
    /// <summary>The network's model, or null when the backend cannot read the network now.</summary>
    CommsStockModel? StockModel();
}
