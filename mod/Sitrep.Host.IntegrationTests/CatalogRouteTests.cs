using System.Text.Json;
using System.Threading.Tasks;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// Each command centre's catalog lists the hops of a craft's route home as
    /// that centre has heard it, and none once the centre knows of no link.
    /// </summary>
    public class CatalogRouteTests
    {
        private const string Far = ScriptedContactGame.Far;
        private const string Relay = ScriptedContactGame.RelayGuid;

        private sealed class Seated : System.IAsyncDisposable
        {
            public ReckonedVantageWorld World = null!;
            public TestClient Client = null!;
            public CentreView View = null!;

            public async Task TickAsync(params double[] uts)
            {
                foreach (var ut in uts)
                {
                    World.Tick(ut);
                }
                await ReckonedVantageWorld.SettleAsync(Client, View);
            }

            public async ValueTask DisposeAsync()
            {
                await Client.DisposeAsync();
                await World.DisposeAsync();
            }
        }

        private static async Task<Seated> AtFarAsync(int? hops)
        {
            var world = await ReckonedVantageWorld.StartAsync(new ScriptedContactGame { RelayRouteHops = hops });
            var (client, view) = await world.SitDownAtAsync(Far, SystemViewProvider.CatalogTopic);
            return new Seated { World = world, Client = client, View = view };
        }

        private static int? Hops(CentreView view)
        {
            var field = view.Vessel(Relay)!.Value.GetProperty("commsRouteHops");
            return field.ValueKind == JsonValueKind.Null ? null : field.GetInt32();
        }

        [Fact]
        public async Task ACentreListsTheHopsOfTheCraftsRouteHome()
        {
            await using var seated = await AtFarAsync(2);
            await seated.TickAsync(1, 300, 301, 302);

            Assert.Equal(2, Hops(seated.View));
        }

        /// <summary>A route that changes is read again, and reaches the far station three hundred seconds later.</summary>
        [Fact]
        public async Task AChangedRouteReachesTheCentreAfterItsSignalDelay()
        {
            await using var seated = await AtFarAsync(1);
            await seated.TickAsync(1, 300, 700, 701);

            seated.World.Game.RelayRouteHops = 3;
            await seated.TickAsync(1000, 1299);
            Assert.Equal(1, Hops(seated.View));

            await seated.TickAsync(1300, 1301);
            Assert.Equal(3, Hops(seated.View));
        }

        [Fact]
        public async Task ACraftWhoseLinkTheCentreKnowsIsGoneListsNoRoute()
        {
            await using var seated = await AtFarAsync(2);
            await seated.TickAsync(1, 300, 700, 701);

            seated.World.Game.RelayConnected = false;
            await seated.TickAsync(1000, 1300, 1301);

            Assert.Null(Hops(seated.View));
        }
    }
}
