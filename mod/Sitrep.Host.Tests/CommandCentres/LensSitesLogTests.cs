using System.Collections.Generic;
using Sitrep.Host.CommandCentres;
using Xunit;

namespace Sitrep.Host.Tests.CommandCentres
{
    public class LensSitesLogTests
    {
        private static readonly NamedGroundStation[] Stations =
        {
            new NamedGroundStation("ground:West", "West", 1, 0, -90),
            new NamedGroundStation("ground:East", "East", 1, 0, 90),
        };

        [Fact]
        public void APlaceThatMoves_IsLoggedOnceForEachNewNearestStation()
        {
            var lines = new List<string>();
            var engine = new ChannelEngine("ws://127.0.0.1:0");
            var sites = new LensSitesSource(engine, () => Stations, lines.Add);

            Assert.Equal("ground:West", sites.GroundStationNear(1, 0, -80));
            Assert.Equal("ground:West", sites.GroundStationNear(1, 0.5, -79));
            Assert.Equal("ground:West", sites.GroundStationNear(1, 1, -78));
            Assert.Single(lines);
            Assert.EndsWith("pick=ground:West", lines[0]);

            Assert.Equal("ground:East", sites.GroundStationNear(1, 0, 80));
            Assert.Equal(2, lines.Count);
            Assert.EndsWith("pick=ground:East", lines[1]);
        }
    }
}
