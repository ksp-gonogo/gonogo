using System.Collections.Generic;
using System.Text.Json;
using Sitrep.Contract;
using System.Threading.Tasks;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The active craft is destroyed while it has no link. The game drops it at
    /// once, but what a centre learns of a craft is what light carries from it,
    /// so the centre's link, path and delay stay as they were and its loss
    /// stays a loss.
    /// </summary>
    public class CraftDestroyedInALossTests
    {
        private const string Home = ScriptedContactGame.Home;

        private static readonly string[] Topics =
        {
            ContactPlanSource.DelayTopic, ContactPlanSource.NextLossTopic,
        };

        private static string Basis(CentreView view)
        {
            using var doc = JsonDocument.Parse(view.Latest(ContactPlanSource.NextLossTopic)!);
            return doc.RootElement.GetProperty("basis").ToString();
        }

        private static string Hops(CentreView view)
        {
            using var doc = JsonDocument.Parse(view.Path!);
            return string.Join(",", System.Linq.Enumerable.Select(
                doc.RootElement.GetProperty("hops").EnumerateArray(),
                h => h.GetProperty("from").GetString() + ">" + h.GetProperty("to").GetString()));
        }

        private static double Seconds(string delay)
        {
            using var doc = JsonDocument.Parse(delay);
            var seconds = doc.RootElement.GetProperty("oneWaySeconds");
            return seconds.ValueKind == JsonValueKind.Null ? double.NaN : seconds.GetDouble();
        }

        [Fact]
        public async Task ACraftDestroyedDuringALossLeavesTheCentresLinkReadingsAsTheyWere()
        {
            await using var world = await ReckonedVantageWorld.StartAsync();
            world.Game.TracksBySight = false;
            var (client, view) = await world.SitDownAtAsync(Home, Topics);
            await using var seated = client;
            foreach (var ut in new[] { 1.0, 2.0, 700.0, 702.0 })
            {
                world.Tick(ut);
            }
            world.Game.ActiveConnected = false;
            world.Game.ActiveListedLink = false;
            world.Game.Radio = new ContactRadio(
                ScriptedContactGame.Active,
                false,
                0.0,
                new CommsDegrade { ModelId = "test", ModelName = "Test grading", Level = 1.0 },
                new RadioHop[0]);
            foreach (var ut in new[] { 703.0, 704.0, 705.0, 706.0 })
            {
                world.Tick(ut);
            }
            await ReckonedVantageWorld.SettleAsync(client, view);

            var before = (
                Delay: view.Latest(ContactPlanSource.DelayTopic),
                Hops: Hops(view),
                Centre: view.CommandCentre,
                Basis: Basis(view));

            world.Game.ActiveDestroyed = true;
            foreach (var ut in new[] { 707.0, 708.0, 709.0, 710.0 })
            {
                world.Tick(ut);
            }
            await ReckonedVantageWorld.SettleAsync(client, view);

            Assert.Equal(Seconds(before.Delay!), Seconds(view.Latest(ContactPlanSource.DelayTopic)!), 0);
            Assert.Equal(before.Hops, Hops(view));
            Assert.Equal(before.Centre, view.CommandCentre);
            Assert.Equal(before.Basis, Basis(view));
        }

        private const double Delay = 243.0;
        private const string FlightCurrent = "flight.current";

        /// <summary>The readings of the craft itself: two of its own, and one an Uplink takes from it.</summary>
        private static readonly string[] CraftTopics =
        {
            VesselViewProvider.IdentityTopic, FlightCurrent, CraftReadingsUplink.Topic,
        };

        [Fact]
        public async Task ACraftDestroyedOutOfContactTellsTheGroundNothing()
        {
            await using var world = await StartWithCraftReadings(sight: false);
            var (client, view) = await world.SitDownAtAsync(Home, CraftTopics);
            await using var seated = client;
            Fly(world, 1.0, 400.0);
            LoseTheLink(world);
            Fly(world, 401.0, 520.0);
            await ReckonedVantageWorld.SettleAsync(client, view);
            var before = Readings(view);
            Assert.DoesNotContain("null", before);

            world.Game.ActiveDestroyed = true;
            Fly(world, 521.0, 521.0 + 3 * Delay);
            await ReckonedVantageWorld.SettleAsync(client, view);

            Assert.Equal(before, Readings(view));
        }

        [Fact]
        public async Task AScreenJoiningAfterAnUnheardEndIsNotToldOfItEither()
        {
            await using var world = await StartWithCraftReadings(sight: false);
            Fly(world, 1.0, 400.0);
            LoseTheLink(world);
            Fly(world, 401.0, 520.0);
            world.Game.ActiveDestroyed = true;
            Fly(world, 521.0, 521.0 + 3 * Delay);

            var (client, view) = await world.SitDownAtAsync(Home, CraftTopics);
            await using var seated = client;
            Fly(world, 1251.0, 1260.0);
            await ReckonedVantageWorld.SettleAsync(client, view);

            Assert.Equal(new[] { "\"lander\"", "\"flying\"", "\"aboard\"" }, Readings(view));
        }

        /// <summary>Sight places a craft and reports its end in the roster. It carries none of the craft's own readings, so those stay as they were.</summary>
        [Fact]
        public async Task ACraftDestroyedOutOfContactInPlainSightKeepsItsLastReadings()
        {
            await using var world = await StartWithCraftReadings(sight: true);
            var (client, view) = await world.SitDownAtAsync(Home, CraftTopics);
            await using var seated = client;
            Fly(world, 1.0, 400.0);
            LoseTheLink(world);
            Fly(world, 401.0, 520.0);
            await ReckonedVantageWorld.SettleAsync(client, view);
            var before = Readings(view);

            world.Game.ActiveDestroyed = true;
            Fly(world, 521.0, 521.0 + 3 * Delay);
            await ReckonedVantageWorld.SettleAsync(client, view);

            Assert.Equal(before, Readings(view));
        }

        [Fact]
        public async Task ACraftDestroyedInContactEndsOneDelayLater()
        {
            await using var world = await StartWithCraftReadings(sight: false);
            var (client, view) = await world.SitDownAtAsync(Home, CraftTopics);
            await using var seated = client;
            Fly(world, 1.0, 400.0);
            world.Game.ActiveDestroyed = true;
            Fly(world, 401.0, 401.0 + Delay - 20.0);
            await ReckonedVantageWorld.SettleAsync(client, view);
            Assert.DoesNotContain("null", Readings(view));

            Fly(world, 401.0 + Delay - 19.0, 401.0 + Delay + 20.0);
            await ReckonedVantageWorld.SettleAsync(client, view);

            Assert.Equal(new[] { "null", "null", "null" }, Readings(view));
        }

        [Fact]
        public async Task LeavingTheFlightAfterAnUnheardEndClearsTheCraftsReadings()
        {
            await using var world = await StartWithCraftReadings(sight: false);
            var (client, view) = await world.SitDownAtAsync(Home, CraftTopics);
            await using var seated = client;
            Fly(world, 1.0, 400.0);
            LoseTheLink(world);
            Fly(world, 401.0, 520.0);
            world.Game.ActiveDestroyed = true;
            Fly(world, 521.0, 521.0 + 2 * Delay);

            world.Game.LeftFlight = true;
            Fly(world, 1008.0, 1008.0 + Delay + 20.0);
            await ReckonedVantageWorld.SettleAsync(client, view);

            Assert.Equal(new[] { "null", "null", "null" }, Readings(view));
        }

        private static Task<ReckonedVantageWorld> StartWithCraftReadings(bool sight)
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay, TracksBySight = sight };
            return ReckonedVantageWorld.StartAsync(game, beforeStart: engine => engine.RegisterUplink(new CraftReadingsUplink()));
        }

        private static void Fly(ReckonedVantageWorld world, double from, double until)
        {
            for (var ut = from; ut <= until; ut += 1.0)
            {
                world.Tick(ut);
            }
        }

        private static void LoseTheLink(ReckonedVantageWorld world)
        {
            world.Game.ActiveConnected = false;
            world.Game.ActiveListedLink = false;
            world.Game.Radio = new ContactRadio(
                ScriptedContactGame.Active,
                false,
                0.0,
                new CommsDegrade { ModelId = "test", ModelName = "Test grading", Level = 1.0 },
                new RadioHop[0]);
        }

        /// <summary>What the centre holds for each reading of the craft, "null" where it was told there is none.</summary>
        private static List<string> Readings(CentreView view)
        {
            var readings = new List<string>();
            foreach (var topic in CraftTopics)
            {
                var payload = view.Latest(topic);
                readings.Add(string.IsNullOrEmpty(payload) ? "null" : payload!);
            }
            return readings;
        }

        /// <summary>Readings taken from the active craft, declared as the game's own Uplinks declare them.</summary>
        private sealed class CraftReadingsUplink : ISitrepUplink
        {
            public const string Topic = "other.craft.reading";

            public UplinkHealth Health() => UplinkHealth.Healthy;

            private static ChannelDeclaration Channel(string topic, SampleKind kind) => new ChannelDeclaration
            {
                Kind = kind,
                Topic = topic,
                Requires = Requirement.None,
                Delivery = Delivery.LossyLatest,
                Delay = DelayRole.Delayed,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
            };

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "craft-readings-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    Channel(VesselViewProvider.IdentityTopic, SampleKind.Continuous),
                    Channel(FlightCurrent, SampleKind.Discrete),
                    Channel(Topic, SampleKind.Continuous),
                },
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(VesselViewProvider.IdentityTopic, snapshot => Flying(snapshot) ? "lander" : null);
                host.AddChannelSource(FlightCurrent, snapshot => Flying(snapshot) ? "flying" : null);
                host.AddChannelSource(Topic, snapshot => Flying(snapshot) ? "aboard" : null);
            }

            private static bool Flying(KspSnapshot? snapshot) => snapshot != null && snapshot.Values.ContainsKey("vessel");
        }
    }
}
