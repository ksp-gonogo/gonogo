using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Host.Comms;
using Sitrep.Propagation.Contacts;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// How long a craft's recording takes to reach the screens after a loss of
    /// contact, in a save with many command centres and a screen at two of them.
    /// </summary>
    public class BackFillPaceTests
    {
        private const double LostAt = 10;
        private const double BackAt = LostAt + 900;
        private const int Topics = 16;
        private const int EmptyCentres = 8;

        private static string Topic(int i) => "pace.reading" + i;

        private static IEnumerable<string> Empty => Enumerable.Range(1, EmptyCentres).Select(i => "ground:Empty" + i);

        private static ContactPlan Plan()
        {
            const double horizon = 100_000.0;
            var meters = 1.0 / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight;
            var pairs = new[] { ScriptedContactGame.Home, ScriptedContactGame.Far }.Concat(Empty).Select(centre => new PairPlan(
                ScriptedContactGame.Active, centre, horizon, new[] { new ContactWindow(BackAt, null) },
                0.0, 1000.0, Enumerable.Repeat(meters, 101).ToArray())).ToList();
            return new ContactPlan(0.0, horizon, 1000.0, pairs, 0, 0);
        }

        [Fact]
        public async Task AFifteenMinuteLossIsFilledInWithinHalfAMinuteHoweverManyCentresHaveNoScreen()
        {
            var game = new ScriptedContactGame { ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false, ActiveLinkedAlongsideHome = Empty.Append(ScriptedContactGame.Far).ToArray() };
            await using var world = await ReckonedVantageWorld.StartAsync(game, beforeStart: engine =>
            {
                engine.RegisterCommandCentreSource(new Grounds());
                engine.RegisterUplink(new Readings());
            });
            var now = 0.0;
            world.Engine.SetReleaseClockForTests(() => now);
            var plan = Plan();
            world.Engine.SetCentrePlans(_ => plan, () => 1);
            var watched = Enumerable.Range(0, 6).Select(Topic).ToArray();
            var home = await world.SitDownAtAsync(ScriptedContactGame.Home, watched);
            await using var _ = home.Client;
            var far = await world.SitDownAtAsync(ScriptedContactGame.Far, watched);
            await using var __ = far.Client;

            for (now = 1; now < BackAt + 35; now++)
            {
                game.ActiveConnected = now < LostAt || now >= BackAt;
                game.ActiveLinkedToHomeSeconds = now >= BackAt ? 1.0 : (double?)null;
                world.Tick(now);
                if (now == BackAt + 30)
                {
                    // Nothing is left waiting at the centres with no screen either.
                    Assert.Empty(world.Engine.ArrivedForTests());
                }
            }

            foreach (var client in new[] { home.Client, far.Client })
            {
                var arrived = await ArrivalsAsync(client);
                foreach (var topic in watched)
                {
                    var dark = arrived[topic].Where(a => a.ValidAt >= LostAt && a.ValidAt < BackAt).ToList();
                    Assert.Equal(Enumerable.Range((int)LostAt, 900).Select(ut => (double)ut), dark.Select(a => a.ValidAt));
                    Assert.All(dark, a => Assert.InRange(a.DeliveredAt, BackAt, BackAt + 30));
                }
            }
        }

        private static async Task<Dictionary<string, List<(double ValidAt, double DeliveredAt)>>> ArrivalsAsync(TestClient client)
        {
            var arrived = new Dictionary<string, List<(double, double)>>();
            while (true)
            {
                string raw;
                try
                {
                    raw = await client.ReceiveAsync(TestBudgets.Quiet);
                }
                catch (OperationCanceledException)
                {
                    return arrived;
                }
                using var doc = JsonDocument.Parse(raw);
                if (doc.RootElement.GetProperty("type").GetString() != "stream-data")
                {
                    continue;
                }
                var topic = doc.RootElement.GetProperty("topic").GetString()!;
                var meta = doc.RootElement.GetProperty("meta");
                if (!arrived.TryGetValue(topic, out var list))
                {
                    arrived[topic] = list = new List<(double, double)>();
                }
                list.Add((meta.GetProperty("validAt").GetDouble(), meta.GetProperty("deliveredAt").GetDouble()));
            }
        }

        /// <summary>Command centres nobody has a screen at.</summary>
        private sealed class Grounds : ICommandCentreSource
        {
            public string ProviderId => "pace-test";

            public IEnumerable<ICommandCentre> Enumerate() => Empty.Select(id => (ICommandCentre)new Ground(id));

            private sealed class Ground : ICommandCentre
            {
                public Ground(string id) => Id = id;

                public string Id { get; }

                public string DisplayName => Id;

                public CommandCentreKind Kind => CommandCentreKind.GroundStation;

                public int? BodyIndex => null;

                public double? Latitude => null;

                public double? Longitude => null;

                public bool IsActiveNow() => true;
            }
        }

        /// <summary>Topics that change every second, each reading about a kilobyte: together what a craft of the size a player flies records.</summary>
        private sealed class Readings : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "pace",
                Version = "1.0.0",
                Channels = Enumerable.Range(0, Topics).Select(i => new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Topic = Topic(i),
                    Delivery = Delivery.LossyLatest,
                    Recordable = true,
                    Delay = DelayRole.Delayed,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                }).ToList(),
            };

            public void Register(IUplinkHost host)
            {
                for (var i = 0; i < Topics; i++)
                {
                    var topic = Topic(i);
                    host.AddChannelSource(topic, snapshot => snapshot == null ? null : Reading(snapshot.Ut));
                }
            }

            private static object Reading(double ut) =>
                Enumerable.Range(0, 40).ToDictionary(i => "figure" + i, i => (object?)(ut + i / 7.0));
        }
    }
}
