using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="ICommsStockModel"/> promises, for an implementer to run
    /// against their own backend: the network's model is a plain description of ranges,
    /// curves and occluders, every figure a finite number or absent and never an
    /// invented one, every pair made of two nodes the model lists, and the same
    /// network gets the same answer.
    /// </summary>
    public static class CommsStockModelConformance
    {
        private const string GroundPrefix = "ground:";

        /// <summary>
        /// Asserts the contract for the network as it stands: a null answer is allowed
        /// (the backend cannot read the network now), and any other answer names each node
        /// once, lists both ends of every pair, never pairs two ground stations, gives each
        /// pair its two ends in ordinal order with a finite positive range or none and a
        /// finite non-negative signal multiplier, gives each node a finite offset and curve
        /// keys with finite figures in ascending time, and gives each body one occluder
        /// with finite non-negative semi-axes. A second ask gives the same answer.
        /// </summary>
        /// <param name="source">The backend under test.</param>
        public static void AssertStockModelContract(ICommsStockModel source)
        {
            Assert.NotNull(source);
            var name = source.GetType().Name;

            var first = source.StockModel();
            var second = source.StockModel();
            Assert.True(
                Same(first, second),
                name + " gave two different answers for one network. The model describes the network, "
                + "so a prediction asking twice must be able to work the same links.");

            if (first == null)
            {
                return;
            }

            Assert.NotNull(first.Pairs);
            Assert.NotNull(first.Nodes);
            Assert.NotNull(first.Occluders);

            Assert.True(
                first.Nodes.Select(n => n.Id).Distinct(StringComparer.Ordinal).Count() == first.Nodes.Count,
                name + " named a node twice. Each node is one row.");
            var listed = new HashSet<string>(first.Nodes.Select(n => n.Id), StringComparer.Ordinal);

            foreach (var node in first.Nodes)
            {
                Assert.False(string.IsNullOrWhiteSpace(node.Id), name + " gave a node with no id.");
                Assert.True(Finite(node.DistanceOffset), name + " gave " + node.Id + " a distance offset that is not finite.");
                AssertCurve(name, node.Id, "relay", node.RelayCurve);
                AssertCurve(name, node.Id, "transmit", node.TransmitCurve);
            }

            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var pair in first.Pairs)
            {
                Assert.True(
                    string.CompareOrdinal(pair.First, pair.Second) < 0,
                    name + " gave the pair " + pair.First + " and " + pair.Second + " out of order. "
                    + "The first end is the lesser id, so a pair has one name.");
                Assert.True(seen.Add(pair.First + "|" + pair.Second), name + " listed the pair " + pair.First + " and " + pair.Second + " twice.");
                Assert.True(
                    listed.Contains(pair.First) && listed.Contains(pair.Second),
                    name + " gave a pair with an end it did not list as a node: " + pair.First + " and " + pair.Second + ".");
                Assert.False(
                    pair.First.StartsWith(GroundPrefix, StringComparison.Ordinal)
                    && pair.Second.StartsWith(GroundPrefix, StringComparison.Ordinal),
                    name + " paired two ground stations, which never link.");
                AssertRange(name, pair, "relay to relay", pair.RelayRelayRange);
                AssertRange(name, pair, "first relay to second transmit", pair.FirstRelaySecondTransmitRange);
                AssertRange(name, pair, "second relay to first transmit", pair.SecondRelayFirstTransmitRange);
                Assert.True(
                    Finite(pair.SignalMultiplier) && pair.SignalMultiplier >= 0.0,
                    name + " gave the pair " + pair.First + " and " + pair.Second + " a signal multiplier of "
                    + pair.SignalMultiplier + ". It scales a signal, so it is finite and not negative.");
            }

            Assert.True(
                first.Occluders.Select(o => o.BodyIndex).Distinct().Count() == first.Occluders.Count,
                name + " gave a body two occluders.");
            foreach (var o in first.Occluders)
            {
                Assert.True(
                    Finite(o.RadiusX) && Finite(o.RadiusY) && Finite(o.RadiusZ) && o.RadiusX >= 0.0 && o.RadiusY >= 0.0 && o.RadiusZ >= 0.0,
                    name + " gave body " + o.BodyIndex + " an occluder with a semi-axis that is not finite and non-negative.");
            }
        }

        private static void AssertRange(string name, CommsStockPair pair, string which, double? range) =>
            Assert.True(
                range == null || (Finite(range.Value) && range.Value > 0.0),
                name + " gave the pair " + pair.First + " and " + pair.Second + " a " + which + " range of " + range
                + ". A range is a finite distance above zero, or absent where a power is zero, and never an estimate.");

        private static void AssertCurve(string name, string node, string side, IReadOnlyList<CommsStockCurveKey>? keys)
        {
            if (keys == null)
            {
                return;
            }

            for (var i = 0; i < keys.Count; i++)
            {
                var k = keys[i];
                Assert.True(
                    Finite(k.Time) && Finite(k.Value) && Finite(k.InTangent) && Finite(k.OutTangent),
                    name + " gave " + node + " a " + side + " curve key with a figure that is not finite.");
                Assert.True(
                    i == 0 || k.Time >= keys[i - 1].Time,
                    name + " gave " + node + " a " + side + " curve with its keys out of time order.");
            }
        }

        private static bool Same(CommsStockModel? a, CommsStockModel? b)
        {
            if (a == null || b == null)
            {
                return a == null && b == null;
            }

            return a.Pairs.Count == b.Pairs.Count
                && a.Nodes.Count == b.Nodes.Count
                && a.Occluders.Count == b.Occluders.Count
                && a.Pairs.Zip(b.Pairs, (x, y) =>
                    x.First == y.First && x.Second == y.Second && x.RelayRelayRange == y.RelayRelayRange
                    && x.FirstRelaySecondTransmitRange == y.FirstRelaySecondTransmitRange
                    && x.SecondRelayFirstTransmitRange == y.SecondRelayFirstTransmitRange
                    && x.SignalMultiplier == y.SignalMultiplier).All(s => s)
                && a.Nodes.Zip(b.Nodes, (x, y) =>
                    x.Id == y.Id && x.DistanceOffset == y.DistanceOffset
                    && (x.RelayCurve?.Count ?? -1) == (y.RelayCurve?.Count ?? -1)
                    && (x.TransmitCurve?.Count ?? -1) == (y.TransmitCurve?.Count ?? -1)).All(s => s)
                && a.Occluders.Zip(b.Occluders, (x, y) =>
                    x.BodyIndex == y.BodyIndex && x.RadiusX == y.RadiusX && x.RadiusY == y.RadiusY && x.RadiusZ == y.RadiusZ).All(s => s);
        }

        private static bool Finite(double x) => !double.IsNaN(x) && !double.IsInfinity(x);
    }
}
