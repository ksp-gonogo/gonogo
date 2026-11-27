using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Gonogo.KSP
{
    /// <summary>
    /// The save's other craft as stock CommNet reads them in the vehicle editor,
    /// where the game builds no node for any of them: each as a node of the stock
    /// model from its summed antenna powers, and the editor craft's ranges to
    /// each. Deliberately KSP-free, like <see cref="CommNetStockModel"/>: the read
    /// of a craft's stored parts stays in <see cref="CommNetBackend"/>.
    /// </summary>
    public static class CommNetSavedCraft
    {
        /// <summary>One saved craft: its id as the stock model names a craft, its name, and its antennas summed as the game sums a craft's that is not loaded.</summary>
        public sealed class Craft
        {
            public string Id = "";

            public string Name = "";

            public CommNetAntennaPower.Sum Sum;
        }

        /// <summary>The craft as a node of the stock model. It has no game node behind it, so no link order and no distance offset.</summary>
        public static StockNodeFacts Node(Craft craft) => new StockNodeFacts
        {
            Id = craft.Id,
            IsHome = false,
            RelayPower = craft.Sum.Relay,
            TransmitPower = craft.Sum.Transmit,
            DistanceOffset = 0.0,
            RelayCurve = craft.Sum.RelayCurve,
            TransmitCurve = craft.Sum.TransmitCurve,
        };

        /// <summary>
        /// The scale on a pair's signal: the game's own where it has built a node
        /// for both, through <paramref name="ofGame"/>, and 1 for a pair with a
        /// saved craft, which the game is asked nothing about.
        /// </summary>
        public static double Multiplier(StockNodeFacts a, StockNodeFacts b, Func<StockNodeFacts, StockNodeFacts, double> ofGame) =>
            a.Source == null || b.Source == null ? 1.0 : ofGame(a, b);

        /// <summary>
        /// The editor craft's ranges to each saved craft with any antenna power,
        /// in id order: the game's range of each way the two craft's antennas
        /// pair, null where either antenna of a pairing has no power, and the
        /// greatest of them as the reach, 0 where none pairs.
        /// </summary>
        public static List<CommsEditorLinkNode> EditorLinks(
            CommNetAntennaPower.Sum editor,
            IReadOnlyList<Craft> saved,
            Func<double, double, double> maximumRange)
        {
            var ordered = new List<Craft>(saved);
            ordered.Sort((a, b) => string.CompareOrdinal(a.Id, b.Id));
            var nodes = new List<CommsEditorLinkNode>();
            foreach (var craft in ordered)
            {
                if (craft.Sum.Relay + craft.Sum.Transmit == 0.0)
                {
                    continue;
                }

                double? Range(double a, double b) => a > 0.0 && b > 0.0 ? maximumRange(a, b) : (double?)null;
                nodes.Add(new CommsEditorLinkNode
                {
                    Id = craft.Id,
                    Name = craft.Name,
                    ReachMeters = CommNetReach.Model(editor.Relay, editor.Transmit, craft.Sum.Relay, craft.Sum.Transmit, 0.0, maximumRange).MaxRangeMeters,
                    RelayRelayRange = Range(editor.Relay, craft.Sum.Relay),
                    CraftRelayStationTransmitRange = Range(editor.Relay, craft.Sum.Transmit),
                    StationRelayCraftTransmitRange = Range(craft.Sum.Relay, editor.Transmit),
                });
            }

            return nodes;
        }
    }
}
