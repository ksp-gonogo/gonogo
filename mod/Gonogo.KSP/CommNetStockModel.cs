using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Gonogo.KSP
{
    /// <summary>One node of the stock network, with the figures of its antennas a link's strength reads.</summary>
    public sealed class StockNodeFacts
    {
        public string Id = "";

        /// <summary>A ground station, which is only ever a destination and never links to another.</summary>
        public bool IsHome;

        /// <summary><c>antennaRelay.power</c>, in metres: 0 for a node with no relay antenna.</summary>
        public double RelayPower;

        /// <summary><c>antennaTransmit.power</c>, in metres: 0 for a node with no transmit antenna.</summary>
        public double TransmitPower;

        public double DistanceOffset;

        public IReadOnlyList<CommsStockCurveKey>? RelayCurve;

        public IReadOnlyList<CommsStockCurveKey>? TransmitCurve;

        /// <summary>What the node was read from, handed back to the signal multiplier so it can ask the game about it.</summary>
        public object? Source;
    }

    /// <summary>
    /// Builds <see cref="CommsStockModel"/> from the stock network's nodes: which
    /// pairs the game would try to link, the longest range of each way their
    /// antennas can be matched, and the scale on each pair's signal. Deliberately
    /// KSP-free, like <see cref="CommNetReach"/>: the live reads stay in
    /// <see cref="CommNetBackend"/> on the capture-on-main seam.
    ///
    /// <para>The pairs are those <c>CommNetwork.SetNodeConnection</c> does not
    /// refuse at once: two homes never link, and neither does a node with no power at
    /// all. Each matching's range is the game's own range function of the two powers,
    /// null where either power is 0 (the game's <c>InRange</c> is false for a product
    /// of 0). There is no transmit-to-transmit matching.</para>
    /// </summary>
    public static class CommNetStockModel
    {
        public static CommsStockModel Build(
            IReadOnlyList<StockNodeFacts> nodes,
            Func<double, double, double> maximumRange,
            Func<StockNodeFacts, StockNodeFacts, double> signalMultiplier,
            IReadOnlyList<CommsStockOccluder> occluders)
        {
            var ordered = new List<StockNodeFacts>(nodes);
            ordered.Sort((a, b) => string.CompareOrdinal(a.Id, b.Id));
            var model = new CommsStockModel();
            var pairs = new List<CommsStockPair>();
            var listed = new HashSet<string>(StringComparer.Ordinal);
            for (var i = 0; i < ordered.Count; i++)
            {
                for (var j = i + 1; j < ordered.Count; j++)
                {
                    var first = ordered[i];
                    var second = ordered[j];
                    if ((first.IsHome && second.IsHome) || !HasAnyPower(first) || !HasAnyPower(second))
                    {
                        continue;
                    }

                    pairs.Add(new CommsStockPair
                    {
                        First = first.Id,
                        Second = second.Id,
                        RelayRelayRange = Range(first.RelayPower, second.RelayPower, maximumRange),
                        FirstRelaySecondTransmitRange = Range(first.RelayPower, second.TransmitPower, maximumRange),
                        SecondRelayFirstTransmitRange = Range(second.RelayPower, first.TransmitPower, maximumRange),
                        SignalMultiplier = signalMultiplier(first, second),
                    });
                    listed.Add(first.Id);
                    listed.Add(second.Id);
                }
            }

            var described = new List<CommsStockNode>();
            foreach (var node in ordered)
            {
                if (listed.Contains(node.Id) || HasAnyPower(node))
                {
                    described.Add(new CommsStockNode
                    {
                        Id = node.Id,
                        DistanceOffset = node.DistanceOffset,
                        RelayCurve = node.RelayCurve,
                        TransmitCurve = node.TransmitCurve,
                    });
                }
            }

            model.Pairs = pairs;
            model.Nodes = described;
            model.Occluders = occluders;
            return model;
        }

        private static bool HasAnyPower(StockNodeFacts node) => node.RelayPower + node.TransmitPower != 0.0;

        private static double? Range(double a, double b, Func<double, double, double> maximumRange) =>
            a > 0.0 && b > 0.0 ? maximumRange(a, b) : (double?)null;

        /// <summary>Whether both state the same thing in the same order, so an unchanged network republishes the instance the emitter already sent.</summary>
        public static bool Same(CommsStockModel a, CommsStockModel b)
        {
            if (a.Pairs.Count != b.Pairs.Count || a.Nodes.Count != b.Nodes.Count || a.Occluders.Count != b.Occluders.Count)
            {
                return false;
            }

            for (var i = 0; i < a.Pairs.Count; i++)
            {
                var x = a.Pairs[i];
                var y = b.Pairs[i];
                if (x.First != y.First || x.Second != y.Second || x.RelayRelayRange != y.RelayRelayRange
                    || x.FirstRelaySecondTransmitRange != y.FirstRelaySecondTransmitRange
                    || x.SecondRelayFirstTransmitRange != y.SecondRelayFirstTransmitRange
                    || x.SignalMultiplier != y.SignalMultiplier)
                {
                    return false;
                }
            }

            for (var i = 0; i < a.Nodes.Count; i++)
            {
                var x = a.Nodes[i];
                var y = b.Nodes[i];
                if (x.Id != y.Id || x.DistanceOffset != y.DistanceOffset || !SameCurve(x.RelayCurve, y.RelayCurve)
                    || !SameCurve(x.TransmitCurve, y.TransmitCurve))
                {
                    return false;
                }
            }

            for (var i = 0; i < a.Occluders.Count; i++)
            {
                var x = a.Occluders[i];
                var y = b.Occluders[i];
                if (x.BodyIndex != y.BodyIndex || x.RadiusX != y.RadiusX || x.RadiusY != y.RadiusY || x.RadiusZ != y.RadiusZ)
                {
                    return false;
                }
            }

            return true;
        }

        private static bool SameCurve(IReadOnlyList<CommsStockCurveKey>? a, IReadOnlyList<CommsStockCurveKey>? b)
        {
            if (a == null || b == null)
            {
                return a == null && b == null;
            }

            if (a.Count != b.Count)
            {
                return false;
            }

            for (var i = 0; i < a.Count; i++)
            {
                if (a[i].Time != b[i].Time || a[i].Value != b[i].Value || a[i].InTangent != b[i].InTangent || a[i].OutTangent != b[i].OutTangent)
                {
                    return false;
                }
            }

            return true;
        }
    }
}
