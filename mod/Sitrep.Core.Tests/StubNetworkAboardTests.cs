using System.Collections.Generic;
using Sitrep.Core;
using Xunit;

namespace Sitrep.Core.Tests
{
    public class StubNetworkAboardTests
    {
        private static StubNetwork Network()
        {
            var network = new StubNetwork(delay: double.PositiveInfinity);
            network.SetCentres(new[] { "ground:Home" });
            network.SetFallbackVantages(new[] { "ground:Home" });
            network.SetNodeDelay("fleet.b", 5.0);
            network.SetAboard(node => node == "fleet.b" ? "vessel:b" : null);
            return network;
        }

        [Fact]
        public void WhoeverIsAboardHasNoDelayToAStampTakenBeforeTheyStoodThere()
        {
            var network = Network();
            var taken = network.StampFor("fleet.b");

            network.SetCentres(new[] { "ground:Home", "vessel:b" });

            Assert.Equal(0.0, taken.For("vessel:b"));
        }

        [Fact]
        public void TheGroundAndEveryOtherSeatReadTheStampAsBefore()
        {
            var taken = Network().StampFor("fleet.b");

            Assert.Equal(5.0, taken.For("ground:Home"));
            Assert.Equal(double.PositiveInfinity, taken.For("vessel:a"));
            Assert.Equal(double.PositiveInfinity, Network().StampFor("fleet.a").For("vessel:a"));
        }
    }
}
