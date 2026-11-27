using System.Collections.Generic;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// The save's other craft as stock CommNet reads them in the vehicle editor:
    /// each as a node of the stock model, and the editor craft's ranges to each.
    /// </summary>
    public class CommNetSavedCraftTests
    {
        private static double Geometric(double a, double b) => System.Math.Sqrt(a * b);

        private static CommNetSavedCraft.Craft Relay(string id, double relay, double transmit) => new CommNetSavedCraft.Craft
        {
            Id = id,
            Name = "Relay " + id,
            Sum = new CommNetAntennaPower.Sum(transmit, relay),
        };

        [Fact]
        public void ASavedCraftIsANodeWithItsSummedPowersAndNoGameNodeBehindIt()
        {
            var node = CommNetSavedCraft.Node(Relay("vessel:a", 4e9, 9e9));

            Assert.Equal("vessel:a", node.Id);
            Assert.False(node.IsHome);
            Assert.Equal(4e9, node.RelayPower);
            Assert.Equal(9e9, node.TransmitPower);
            Assert.Equal(0.0, node.DistanceOffset);
            Assert.Null(node.Source);
            Assert.Null(node.LinkOrder);
        }

        [Fact]
        public void TheEditorCraftsRangesToEachSavedCraftAreTheGamesRangeOfEachPairing()
        {
            var editor = new CommNetAntennaPower.Sum(transmit: 1e6, relay: 16e6);
            var links = CommNetSavedCraft.EditorLinks(editor, new[] { Relay("vessel:b", 4e6, 9e6), Relay("vessel:a", 0.0, 9e6) }, Geometric);

            Assert.Equal(new[] { "vessel:a", "vessel:b" }, new[] { links[0].Id, links[1].Id });
            var b = links[1];
            Assert.Equal("Relay vessel:b", b.Name);
            Assert.Equal(Geometric(16e6, 4e6), b.RelayRelayRange);
            Assert.Equal(Geometric(16e6, 9e6), b.CraftRelayStationTransmitRange);
            Assert.Equal(Geometric(4e6, 1e6), b.StationRelayCraftTransmitRange);
            Assert.Equal(Geometric(16e6, 9e6), b.ReachMeters);
            /* A craft with no relay antenna pairs only its transmit antenna with the editor craft's relay. */
            var a = links[0];
            Assert.Null(a.RelayRelayRange);
            Assert.Null(a.StationRelayCraftTransmitRange);
            Assert.Equal(Geometric(16e6, 9e6), a.CraftRelayStationTransmitRange);
        }

        [Fact]
        public void ACraftNeitherAntennaReachesHasAReachOfNothingAndOneWithNoPowerIsLeftOut()
        {
            var links = CommNetSavedCraft.EditorLinks(
                new CommNetAntennaPower.Sum(transmit: 1e6, relay: 0.0),
                new[] { Relay("vessel:a", 0.0, 9e6), Relay("vessel:none", 0.0, 0.0) },
                Geometric);

            var only = Assert.Single(links);
            Assert.Equal("vessel:a", only.Id);
            Assert.Equal(0.0, only.ReachMeters);
        }

        [Fact]
        public void ASavedCraftsPairsAreBuiltLikeAnyOtherNodes()
        {
            var home = new StockNodeFacts { Id = "ground:KSC", IsHome = true, RelayPower = 2e9, Source = new object() };
            var model = CommNetStockModel.Build(
                new List<StockNodeFacts> { home, CommNetSavedCraft.Node(Relay("vessel:a", 4e9, 9e9)) },
                Geometric,
                (x, y) => CommNetSavedCraft.Multiplier(x, y, (p, q) => 0.5),
                new List<Sitrep.Contract.CommsStockOccluder>());

            var pair = Assert.Single(model.Pairs);
            Assert.Equal(Geometric(2e9, 4e9), pair.RelayRelayRange);
            /* A pair with a craft the game has built no node for is asked of nothing and scales its signal by 1. */
            Assert.Equal(1.0, pair.SignalMultiplier);
            Assert.Contains(model.Nodes, n => n.Id == "vessel:a");
        }
    }
}
