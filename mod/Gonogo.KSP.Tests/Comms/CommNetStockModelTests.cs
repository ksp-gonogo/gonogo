using System.Collections.Generic;
using System.Linq;
using Gonogo.KSP;
using Sitrep.Contract;
using Xunit;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// The <c>comms.stockModel</c> payload's building rules: which pairs the stock
    /// network tries to link, and what each carries. The live reads (the nodes, the
    /// range model, the occluders) are the backend's and are checked on the Deck.
    /// </summary>
    public class CommNetStockModelTests
    {
        private static readonly CommsStockCurveKey[] Curve =
        {
            new CommsStockCurveKey { Time = 0, Value = 0 },
            new CommsStockCurveKey { Time = 1, Value = 1 },
        };

        private static StockNodeFacts Node(string id, double relay, double transmit, bool home = false, double offset = 0) =>
            new StockNodeFacts
            {
                Id = id,
                IsHome = home,
                RelayPower = relay,
                TransmitPower = transmit,
                DistanceOffset = offset,
                RelayCurve = relay > 0 ? Curve : null,
                TransmitCurve = transmit > 0 ? Curve : null,
            };

        private static CommsStockModel Build(params StockNodeFacts[] nodes) =>
            CommNetStockModel.Build(nodes, (a, b) => a * b, (a, b) => 1.0, new List<CommsStockOccluder>());

        [Fact]
        public void EachMatchingGetsTheGamesRangeOfItsTwoPowers()
        {
            var model = Build(Node("ground:KSC", 0, 4, home: true), Node("vessel:a", 3, 2));
            var pair = Assert.Single(model.Pairs);
            Assert.Equal("ground:KSC", pair.First);
            Assert.Equal("vessel:a", pair.Second);
            Assert.Null(pair.RelayRelayRange);
            Assert.Null(pair.FirstRelaySecondTransmitRange);
            Assert.Equal(12.0, pair.SecondRelayFirstTransmitRange);
        }

        [Fact]
        public void TheFirstNodeIsTheLesserIdWhateverOrderTheyWereGivenIn()
        {
            var forward = Build(Node("vessel:a", 5, 0), Node("vessel:b", 7, 2));
            var reversed = Build(Node("vessel:b", 7, 2), Node("vessel:a", 5, 0));
            Assert.True(CommNetStockModel.Same(forward, reversed));
            Assert.Equal("vessel:a", forward.Pairs[0].First);
            Assert.Equal(35.0, forward.Pairs[0].RelayRelayRange);
            Assert.Equal(10.0, forward.Pairs[0].FirstRelaySecondTransmitRange);
            Assert.Null(forward.Pairs[0].SecondRelayFirstTransmitRange);
        }

        [Fact]
        public void TwoHomesNeverLink()
        {
            var model = Build(Node("ground:A", 2, 2, home: true), Node("ground:B", 2, 2, home: true));
            Assert.Empty(model.Pairs);
        }

        [Fact]
        public void ANodeWithNoPowerAtAllIsInNoPair()
        {
            var model = Build(Node("vessel:a", 0, 0), Node("vessel:b", 3, 3));
            Assert.Empty(model.Pairs);
            Assert.Equal(new[] { "vessel:b" }, model.Nodes.Select(n => n.Id).ToArray());
        }

        [Fact]
        public void APoweredStationIsDescribedEvenWithNothingToLinkTo()
        {
            var model = Build(Node("ground:KSC", 5, 5, home: true));
            Assert.Empty(model.Pairs);
            Assert.Equal("ground:KSC", Assert.Single(model.Nodes).Id);
        }

        [Fact]
        public void EveryNodeInAPairCarriesItsCurvesAndOffset()
        {
            var model = Build(Node("vessel:a", 3, 0, offset: 150), Node("vessel:b", 2, 2));
            Assert.Equal(new[] { "vessel:a", "vessel:b" }, model.Nodes.Select(n => n.Id).ToArray());
            Assert.Equal(150.0, model.Nodes[0].DistanceOffset);
            Assert.NotNull(model.Nodes[0].RelayCurve);
            Assert.Null(model.Nodes[0].TransmitCurve);
            Assert.NotNull(model.Nodes[1].TransmitCurve);
        }

        [Fact]
        public void ThePairsSignalMultiplierIsTheGamesNotOne()
        {
            var model = CommNetStockModel.Build(
                new[] { Node("vessel:a", 3, 0), Node("vessel:b", 2, 2) },
                (a, b) => a * b,
                (a, b) => 0.25,
                new List<CommsStockOccluder>());
            Assert.Equal(0.25, model.Pairs[0].SignalMultiplier);
        }

        [Fact]
        public void OccludersPassThroughAsGiven()
        {
            var occluders = new List<CommsStockOccluder> { new CommsStockOccluder { BodyIndex = 1, RadiusX = 5, RadiusY = 5, RadiusZ = 0 } };
            var model = CommNetStockModel.Build(new[] { Node("vessel:a", 3, 0), Node("vessel:b", 2, 2) }, (a, b) => a * b, (a, b) => 1.0, occluders);
            Assert.Equal(0.0, Assert.Single(model.Occluders).RadiusZ);
        }

        [Fact]
        public void AnUnchangedNetworkIsTheSameAndAChangedRangeIsNot()
        {
            var a = Build(Node("vessel:a", 3, 0), Node("vessel:b", 2, 2));
            var b = Build(Node("vessel:a", 3, 0), Node("vessel:b", 2, 2));
            var longer = Build(Node("vessel:a", 3, 0), Node("vessel:b", 2, 3));
            Assert.True(CommNetStockModel.Same(a, b));
            Assert.False(CommNetStockModel.Same(a, longer));
        }

        [Fact]
        public void AChangedCurveIsNotTheSame()
        {
            var a = Build(Node("vessel:a", 3, 0), Node("vessel:b", 2, 2));
            var b = Build(Node("vessel:a", 3, 0), Node("vessel:b", 2, 2));
            b.Nodes[0].RelayCurve = new[] { new CommsStockCurveKey { Time = 0, Value = 0.5 }, Curve[1] };
            Assert.False(CommNetStockModel.Same(a, b));
        }
    }
}
