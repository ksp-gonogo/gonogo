using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /*
     * The game can move to the other half of a craft as it comes apart. Nobody chose
     * that, so a centre learns of it when the light of it arrives
     */
    public class DecouplingFocusTests
    {
        private const double Delay = 120.0;
        private const double Split = 1302.0;
        private const string Old = ScriptedContactGame.ActiveGuid;
        private const string New = ScriptedContactGame.SplitGuid;

        [Fact]
        public async Task TheCraftNamedAsFlownChangesWhenTheNewsArrives()
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay, ActiveLinkedToHomeSeconds = Delay };
            await using var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true);

            ComeApartAndRunOn(world, game, cameApart: true);
            await world.SettleAsync();

            var named = world.Home.Flown.Where(f => f.VesselId == New).ToList();
            Assert.NotEmpty(named);
            Assert.All(named, f => Assert.True(f.DeliveredAt >= Split + Delay - 1.0, "named at " + f.DeliveredAt));
            Assert.All(world.Home.TelemetryWithdrawals, at => Assert.True(at >= Split + Delay - 3.0, "withdrawn at " + at));
        }

        [Fact]
        public async Task ACraftThePlayerChoosesIsNamedAtOnce()
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay, ActiveLinkedToHomeSeconds = Delay };
            await using var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true);

            ComeApartAndRunOn(world, game, cameApart: false);
            await world.SettleAsync();

            Assert.Contains(world.Home.Flown, f => f.VesselId == New && f.DeliveredAt < Split + 5.0);
            Assert.Contains(world.Home.TelemetryWithdrawals, at => at < Split + 5.0);
        }

        [Fact]
        public async Task AChoiceMadeWhileTheNewsIsStillCrossingShowsAtOnceAndStays()
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay, ActiveLinkedToHomeSeconds = Delay };
            await using var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true);
            ComeApart(world, game, cameApart: true);
            for (var ut = Split + 2.0; ut < Split + 40.0; ut += 2.0)
            {
                world.Tick(ut);
            }

            game.CameApartFrom = null;
            game.ActiveNow = Old;
            for (var ut = Split + 40.0; ut < Split + 300.0; ut += 2.0)
            {
                world.Tick(ut);
            }
            await world.SettleAsync();

            Assert.Equal(Old, world.Home.Flown.Last().VesselId);
        }

        [Theory]
        [InlineData(false, true)]
        [InlineData(true, false)]
        public async Task ACraftThePlayerChoosesIsNamedAtOnceBeforeItCanBeHeard(bool connected, bool measured)
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay, ActiveLinkedToHomeSeconds = Delay };
            await using var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true);
            foreach (var ut in new[] { 1.0, 2.0, 700.0, 702.0 })
            {
                world.Tick(ut);
            }

            game.Split = true;
            game.CraftSeconds[New] = new Dictionary<string, double>();
            game.ActiveConnected = connected;
            game.ActivePathMeasured = measured;
            game.ActiveNow = New;
            world.Tick(Split);
            world.Tick(Split + 2.0);
            await world.SettleAsync();

            Assert.Contains(world.Home.Flown, f => f.VesselId == New && f.DeliveredAt < Split + 5.0);
        }

        private static void ComeApart(ReckonedVantageWorld world, ScriptedContactGame game, bool cameApart)
        {
            foreach (var ut in new[] { 1.0, 2.0, 700.0, 702.0 })
            {
                world.Tick(ut);
            }
            for (var ut = 1000.0; ut < Split; ut += 2.0)
            {
                game.ActiveValue = ut;
                world.Tick(ut);
            }
            var both = new Dictionary<string, double>
            {
                [ScriptedContactGame.Home] = Delay,
                [ScriptedContactGame.Far] = Delay,
            };
            game.Split = true;
            game.OldHalfConnected = true;
            game.CraftSeconds[New] = both;
            game.CraftSeconds[Old] = both;
            game.CameApartFrom = cameApart ? Old : null;
            game.ActiveNow = New;
            world.Tick(Split);
        }

        private static void ComeApartAndRunOn(ReckonedVantageWorld world, ScriptedContactGame game, bool cameApart)
        {
            ComeApart(world, game, cameApart);
            for (var ut = Split + 2.0; ut < Split + 300.0; ut += 2.0)
            {
                world.Tick(ut);
            }
        }
    }
}
