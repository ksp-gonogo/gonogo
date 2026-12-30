using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The game keeps a destroyed craft as its active craft until the player leaves
    /// the scene. A command centre that has heard of its end is sent no route, path
    /// or delay of it, and lists it as ended with no link. A centre that has not still has it.
    /// </summary>
    public class WreckOutOfCommsTopicsTests
    {
        private const string Home = ScriptedContactGame.Home;
        private const string Craft = ScriptedContactGame.ActiveGuid;
        private const double Delay = 60.0;
        private const double Lost = 800.0;

        private static readonly string[] Topics =
        {
            ContactPlanSource.DelayTopic, ContactPlanSource.ActiveVesselDelayTopic, ContactPlanSource.CatalogTopic,
        };

        [Fact]
        public async Task ACentreThatHasHeardOfTheEndIsToldNothingMoreOfTheWrecksLink()
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay, TracksBySight = false };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var (client, view) = await world.SitDownAtAsync(Home, Topics);
            await using var seated = client;
            Run(world, 1.0, 3.0);
            Run(world, 700.0, Lost - 1.0);

            game.ActiveEnd = CraftEnd.Destroyed;
            game.ActiveDestroyed = true;
            Run(world, Lost, Lost + Delay - 5.0);
            await ReckonedVantageWorld.SettleAsync(client, view);

            Assert.Contains(ScriptedContactGame.Active, view.Latest(ContactPlanSource.RouteTopic));
            Assert.Equal(JsonValueKind.True, Linked(view));

            Run(world, Lost + Delay - 4.0, Lost + Delay + 70.0);
            await ReckonedVantageWorld.SettleAsync(client, view);

            Assert.NotEqual(JsonValueKind.Null, view.Vessel(Craft)!.Value.GetProperty("endedUt").ValueKind);
            Assert.Equal(JsonValueKind.False, Linked(view));
            Assert.Empty(Listed(view, ContactPlanSource.RouteTopic, "routes"));
            Assert.Empty(Listed(view, ContactPlanSource.PathTopic, "hops"));
            Assert.Empty(Listed(view, ContactPlanSource.NetworkTopic, "nodes"));
            Assert.Empty(Listed(view, ContactPlanSource.ActiveVesselDelayTopic, "centres"));
            using var delay = JsonDocument.Parse(view.Latest(ContactPlanSource.DelayTopic)!);
            Assert.Equal(JsonValueKind.Null, delay.RootElement.GetProperty("oneWaySeconds").ValueKind);
        }

        private static string[] Listed(CentreView view, string topic, string list)
        {
            using var payload = JsonDocument.Parse(view.Latest(topic)!);
            return payload.RootElement.GetProperty(list).EnumerateArray().Select(row => row.GetRawText()).ToArray();
        }

        private static JsonValueKind Linked(CentreView view) => view.Vessel(Craft)!.Value.GetProperty("commsConnected").ValueKind;

        private static void Run(ReckonedVantageWorld world, double from, double to)
        {
            for (var ut = from; ut <= to; ut += 1.0)
            {
                world.Tick(ut);
            }
        }
    }
}
