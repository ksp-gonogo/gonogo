using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    public class CraftRouteTests
    {
        private static CommsRouteHop Relayed() => new CommsRouteHop(1000.0, false);

        private static CommsRouteHop Home() => new CommsRouteHop(1000.0, true);

        [Fact]
        public void ARouteStraightToAGroundStationIsOneHop() =>
            Assert.Equal(1, CraftRoute.HopsHome(new[] { Home() }));

        [Fact]
        public void ARouteThroughARelayCountsEveryHop() =>
            Assert.Equal(2, CraftRoute.HopsHome(new[] { Relayed(), Home() }));

        [Fact]
        public void NoRouteAndARouteWithNoHopsSayNothing()
        {
            Assert.Null(CraftRoute.HopsHome(null));
            Assert.Null(CraftRoute.HopsHome(Array.Empty<CommsRouteHop>()));
        }

        [Fact]
        public void ARouteThatEndsShortOfTheGroundSaysNothing() =>
            Assert.Null(CraftRoute.HopsHome(new[] { Relayed() }));

        [Fact]
        public void TheHopsACentreHeardComeBackFromASaveAsAWholeNumber()
        {
            var heard = CraftState.WithoutARadio("vessel:a", 1.0, new Dictionary<string, object?> { ["vesselId"] = "a", ["commsRouteHops"] = 2 });
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[]
            {
                new HeardAtCentre("ground:ksc", new[] { heard }, new Dictionary<string, bool>()),
            }));

            var back = HeardSnapshotCodec.Decode(encoded)!.Centres.Single().States.Single();

            Assert.Equal(2, back.Roster!["commsRouteHops"]);
        }
    }
}
