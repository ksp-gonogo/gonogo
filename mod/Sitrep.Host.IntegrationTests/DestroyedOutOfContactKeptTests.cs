using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A craft destroyed where neither word nor sight of it can reach home stays
    /// on home's list as home last heard it: silent, then lost once home's wait
    /// for it has run out. That the game no longer has it changes nothing, nor
    /// does the next launch.
    ///
    /// <para>The craft loses its link at 1000, is destroyed at 1800, and is given until 2000 to be heard again.</para>
    /// </summary>
    public class DestroyedOutOfContactKeptTests
    {
        /// <summary>The station the engine has home at.</summary>
        private const string Home = ScriptedContactGame.Far;
        private const string Active = ScriptedContactGame.ActiveGuid;
        private const string Relay = ScriptedContactGame.RelayGuid;

        private static readonly CraftCapability Airborne = new CraftCapability(null, null, 200.0, false);

        public enum Place
        {
            OnACourse,
            Landed,
            InTheAir,
        }

        private static string CraftAt(Place place) => place == Place.Landed ? Active : Relay;

        private static ScriptedContactGame GameWith(Place place)
        {
            var game = new ScriptedContactGame { RelayCapability = place == Place.InTheAir ? Airborne : null, TracksBySight = false };
            return game;
        }

        private static void Destroy(ScriptedContactGame game, Place place, CraftEnd? how = CraftEnd.Destroyed)
        {
            if (place == Place.Landed)
            {
                game.ActiveEnd = how;
                game.ActiveDestroyed = true;
                return;
            }
            game.DestroyRelay(how);
        }

        private static void Ticks(ReckonedVantageWorld world, params double[] uts)
        {
            foreach (var ut in uts)
            {
                world.Tick(ut);
            }
        }

        private static async Task<ReckonedVantageWorld> DestroyedOutOfContactAsync(Place place, bool forecast = true)
        {
            var game = GameWith(place);
            var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1, 2, 700, 702);
            if (place == Place.Landed)
            {
                game.ActiveConnected = false;
                game.ActiveOffTheGround = true;
                game.Unroutable.Add((Home, Active));
                game.Unroutable.Add((ScriptedContactGame.Home, Active));
            }
            else
            {
                game.RelayConnected = false;
            }
            if (forecast)
            {
                game.Forecasts[CraftAt(place)] = ScriptedContactGame.Forecast(CraftAt(place), 1000.0, 2000.0);
            }
            Ticks(world, 1000, 1002, 1700, 1702);
            Destroy(game, place);
            Ticks(world, 1800, 1802);
            return world;
        }

        private static HeardSnapshot Saved(ReckonedVantageWorld world) =>
            HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(world.Engine.HeardSnapshotNow()!))!;

        /// <summary>The contact home's list gives the craft, which has to be on it.</summary>
        private static async Task<CatalogContact> ListedAsync(ReckonedVantageWorld world, string craft, double ut)
        {
            var (client, view) = await world.SitDownAtAsync(Home, SystemViewProvider.CatalogTopic);
            await using var seated = client;
            Ticks(world, ut, ut + 1.0);
            await world.SettleAsync(client, view);
            Assert.True(view.Vessel(ScriptedContactGame.NextGuid) != null, "home's list does not have the new launch");
            var row = view.Vessel(craft);
            Assert.True(row != null, "home's list no longer has the craft");
            return (CatalogContact)row!.Value.GetProperty("contact").GetInt32();
        }

        [Theory]
        [InlineData(Place.OnACourse)]
        [InlineData(Place.Landed)]
        [InlineData(Place.InTheAir)]
        public async Task ItStaysSilentThenLostThroughALaunchBeforeItIsLost(Place place)
        {
            await using var world = await DestroyedOutOfContactAsync(place);

            world.Game.LaunchNext();
            Ticks(world, 1850, 1852);

            Assert.Equal(CatalogContact.Silent, await ListedAsync(world, CraftAt(place), 1900));
            Ticks(world, 2700, 2701, 2702);
            Assert.Equal(CatalogContact.Lost, await ListedAsync(world, CraftAt(place), 2703));
            Assert.Equal(1, world.Uplink.HomeView(CraftAt(place))?.LostSeq);
        }

        [Theory]
        [InlineData(Place.OnACourse)]
        [InlineData(Place.Landed)]
        [InlineData(Place.InTheAir)]
        public async Task ItStaysLostThroughALaunchAfterItIsLost(Place place)
        {
            await using var world = await DestroyedOutOfContactAsync(place);
            Ticks(world, 2700, 2701, 2702);

            world.Game.LaunchNext();
            Ticks(world, 2800, 2802, 4000, 4002);

            Assert.Equal(CatalogContact.Lost, await ListedAsync(world, CraftAt(place), 4003));
            Assert.Equal(1, world.Uplink.HomeView(CraftAt(place))?.LostSeq);
        }

        [Theory]
        [InlineData(Place.OnACourse, false)]
        [InlineData(Place.Landed, false)]
        [InlineData(Place.InTheAir, false)]
        [InlineData(Place.OnACourse, true)]
        [InlineData(Place.Landed, true)]
        [InlineData(Place.InTheAir, true)]
        public async Task ItStaysThroughALoadOrARestartAndALaunchAfterIt(Place place, bool restart)
        {
            var world = await DestroyedOutOfContactAsync(place);
            var saved = Saved(world);
            if (restart)
            {
                await world.DisposeAsync();
                var game = GameWith(place);
                Destroy(game, place, how: null);
                world = await ReckonedVantageWorld.StartAsync(game);
            }
            await using var loaded = world;
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), saved, 1802.0);
            Ticks(world, 1803, 1804);

            world.Game.LaunchNext();
            Ticks(world, 1850, 1852);

            Assert.Equal(CatalogContact.Silent, await ListedAsync(world, CraftAt(place), 1900));
            Ticks(world, 2700, 2701, 2702);
            Assert.Equal(CatalogContact.Lost, await ListedAsync(world, CraftAt(place), 2703));
        }

        [Theory]
        [InlineData(Place.OnACourse)]
        [InlineData(Place.InTheAir)]
        public async Task WithNoReturnForecastItStaysSilent(Place place)
        {
            await using var world = await DestroyedOutOfContactAsync(place, forecast: false);

            world.Game.LaunchNext();
            Ticks(world, 1850, 1852);

            Assert.Equal(CatalogContact.Silent, await ListedAsync(world, CraftAt(place), 1900));
            Assert.Contains(Saved(world).Centres.Single(c => c.Centre == Home).States, s => s.Id == "vessel:" + CraftAt(place));
        }
    }
}
