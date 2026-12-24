using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    public class HomeNewsUnderDelayTests
    {
        private const double Delay = 60.0;
        private const double Death = 101.0;

        [Fact]
        public async Task ADeathInContactReachesTheHomeRosterOneDelayLaterAndNeverSooner()
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var news = new HomeNews();
            var aboard = new Dictionary<string, string> { ["Jeb"] = ScriptedContactGame.ActiveGuid };
            var shownDeadAt = double.NaN;

            for (var ut = 1.0; ut <= 300.0 && double.IsNaN(shownDeadAt); ut += 1.0)
            {
                world.Tick(ut);
                var row = new Dictionary<string, object?> { ["name"] = "Jeb", ["rosterStatusOrdinal"] = ut < Death ? 1 : 2 };
                var roster = news.CrewRoster(
                    new List<object?> { row },
                    ut < Death ? aboard : new Dictionary<string, string>(),
                    ut,
                    new HomeReach(_ => ut <= Death ? Delay : null, world.Uplink.Source.HomeViewOf, delayed: true));
                if ((int)((Dictionary<string, object?>)roster.Single()!)["rosterStatusOrdinal"]! == 2)
                {
                    shownDeadAt = ut;
                }
            }

            Assert.InRange(shownDeadAt, Death + Delay, Death + Delay + 3.0);
        }

        [Fact]
        public async Task ACrewLostWithACraftDestroyedInContactReachesTheHomeRosterOneDelayLater()
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay, TracksBySight = false };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var news = new HomeNews();
            var aboard = new Dictionary<string, string> { ["Jeb"] = ScriptedContactGame.ActiveGuid };
            var shownDeadAt = double.NaN;

            for (var ut = 1.0; ut <= 300.0 && double.IsNaN(shownDeadAt); ut += 1.0)
            {
                game.ActiveDestroyed = ut >= Death;
                world.Tick(ut);
                var row = new Dictionary<string, object?> { ["name"] = "Jeb", ["rosterStatusOrdinal"] = ut < Death ? 1 : 2 };
                var roster = news.CrewRoster(
                    new List<object?> { row },
                    ut < Death ? aboard : new Dictionary<string, string>(),
                    ut,
                    new HomeReach(_ => ut < Death ? Delay : null, world.Uplink.Source.HomeViewOf, delayed: true));
                if ((int)((Dictionary<string, object?>)roster.Single()!)["rosterStatusOrdinal"]! == 2)
                {
                    shownDeadAt = ut;
                }
            }

            Assert.InRange(shownDeadAt, Death + Delay, Death + Delay + 3.0);
        }
    }
}
