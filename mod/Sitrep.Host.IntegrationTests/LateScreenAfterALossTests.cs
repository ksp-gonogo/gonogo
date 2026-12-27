using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A screen opened after a craft was lost out of contact is shown the last reading the
    /// craft sent to that screen's command centre, at home and far from it, and the newest
    /// of the readings that home keeps itself.
    /// </summary>
    public class LateScreenAfterALossTests
    {
        private const string Home = ScriptedContactGame.Home;
        private const string Far = ScriptedContactGame.Far;
        private const double Lost = 400.0;
        private const double End = 520.0;

        /// <summary>The delay to each centre, in seconds, from the craft.</summary>
        private static readonly Dictionary<string, double> FromCraft = new Dictionary<string, double> { [Home] = 243.0, [Far] = 600.0 };

        /// <summary>The delay to each centre, in seconds, from the home command.</summary>
        private static readonly Dictionary<string, double> FromHome = new Dictionary<string, double> { [Home] = 0.0, [Far] = 600.0 };

        /// <summary>A topic every craft has its own copy of.</summary>
        private const string PerCraft = "flight.current";

        private const string OfTheActiveCraft = "other.craft.reading";

        private const string HeldAtHome = "home.kept";

        private static readonly string[] Topics = { PerCraft, OfTheActiveCraft, HeldAtHome };

        [Theory]
        [InlineData(Home, true, false)]
        [InlineData(Far, true, false)]
        [InlineData(Home, false, false)]
        [InlineData(Far, false, false)]
        [InlineData(Home, true, true)]
        [InlineData(Far, true, true)]
        [InlineData(Home, false, true)]
        [InlineData(Far, false, true)]
        public async Task ItIsShownTheLastReadingSentThere(string centre, bool destroyed, bool pilotWatches)
        {
            var game = new ScriptedContactGame { TracksBySight = false };
            game.CraftSeconds[ScriptedContactGame.ActiveGuid] = FromCraft;
            await using var world = await ReckonedVantageWorld.StartAsync(game, beforeStart: engine => engine.RegisterUplink(new Readings()));
            var pilot = pilotWatches ? await world.SitDownAtAsync(ScriptedContactGame.Active, Topics) : default;
            await using var aboard = pilot.Client;
            Fly(world, 1.0, Lost);
            world.Game.ActiveConnected = false;
            world.Game.ActiveListedLink = false;
            world.Game.Radio = new ContactRadio(
                ScriptedContactGame.Active,
                false,
                0.0,
                new CommsDegrade { ModelId = "test", ModelName = "Test grading", Level = 1.0 },
                new RadioHop[0]);
            Fly(world, Lost + 1.0, End);
            world.Game.ActiveDestroyed = destroyed;
            Fly(world, End + 1.0, 1300.0);

            var (client, view) = await world.SitDownAtAsync(centre, Topics);
            await using var seated = client;
            Fly(world, 1301.0, 1305.0);
            await ReckonedVantageWorld.SettleAsync(client, view);

            Assert.InRange(Shown(view, PerCraft), Lost - 1.0, Lost);
            Assert.InRange(Shown(view, OfTheActiveCraft), Lost - 1.0, Lost);
            Assert.InRange(Shown(view, HeldAtHome), 1300.0 - FromHome[centre], 1305.0 - FromHome[centre]);
        }

        /// <summary>The instant the reading on screen was taken at, or -1 with none shown.</summary>
        private static double Shown(CentreView view, string topic)
        {
            var payload = view.Latest(topic);
            if (string.IsNullOrEmpty(payload))
            {
                return -1.0;
            }
            using var doc = JsonDocument.Parse(payload!);
            return doc.RootElement.ValueKind == JsonValueKind.Number ? doc.RootElement.GetDouble() : -1.0;
        }

        private static void Fly(ReckonedVantageWorld world, double from, double until)
        {
            for (var ut = from; ut <= until; ut += 1.0)
            {
                world.Engine.SetHomeCommandDelays(FromHome);
                world.Tick(ut);
            }
        }

        /// <summary>The instant itself, as a reading of the active craft and as one that home keeps.</summary>
        private sealed class Readings : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "late-screen-test",
                Version = "1.0.0",
                Channels = Topics.Select(topic => new ChannelDeclaration
                {
                    Kind = SampleKind.Continuous,
                    Topic = topic,
                    Delivery = Delivery.LossyLatest,
                    Delay = DelayRole.Delayed,
                    HeldAtHome = topic == HeldAtHome,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                }).ToList(),
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(PerCraft, snapshot => Flying(snapshot) ? snapshot!.Ut : (object?)null);
                host.AddChannelSource(OfTheActiveCraft, snapshot => Flying(snapshot) ? snapshot!.Ut : (object?)null);
                host.AddChannelSource(HeldAtHome, snapshot => snapshot?.Ut);
            }

            private static bool Flying(KspSnapshot? snapshot) => snapshot != null && snapshot.Values.ContainsKey("vessel");
        }
    }
}
