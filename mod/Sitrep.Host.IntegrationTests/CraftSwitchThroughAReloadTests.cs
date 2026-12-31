using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A switch to a craft out of physics range, and Fly from the Tracking
    /// Station: the game saves, loads that same save and puts the other craft
    /// under control. Nobody loaded an older game, so the craft flown next is
    /// shown at once from what it has been sending. Under time warp the clock can
    /// come back a little behind the last tick before the save was loaded.
    /// </summary>
    public class CraftSwitchThroughAReloadTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const string VesselA = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string VesselB = "bbbbbbbb-0000-0000-0000-000000000000";
        private const string Topic = "craft-reload-test.flight";
        private const double Delay = 100.0;
        private const double OnRailsStep = 30.0;
        private const double BaseB = 1_000_000;

        private static double Reading(string craft, double ut) => craft == VesselB ? BaseB + ut : ut;

        private static KspSnapshot Of(string craft, double ut, bool flown)
        {
            var values = new Dictionary<string, object?>
            {
                ["vessel"] = new Dictionary<string, object?>
                {
                    ["identity"] = new Dictionary<string, object?> { ["id"] = craft, ["name"] = craft },
                    ["reading"] = Reading(craft, ut),
                },
            };
            if (flown)
            {
                values["activeVessel"] = new Dictionary<string, object?> { ["vesselId"] = craft, ["name"] = craft };
                values["delay"] = Delay;
                values["scene"] = "FLIGHT";
            }
            return new KspSnapshot { Ut = ut, Values = values };
        }

        private static KspSnapshot NoCraft(double ut, string scene) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?> { ["delay"] = null, ["scene"] = scene },
        };

        private static void OnRails(ChannelEngine engine, double ut, params string[] craft)
        {
            if (ut % OnRailsStep != 0)
            {
                return;
            }
            foreach (var id in craft)
            {
                engine.SetVesselDelay(id, Delay);
                engine.WriteCraftSnapshot(id, Of(id, ut, flown: false));
            }
        }

        private static void Fly(ChannelEngine engine, string craft, string other, double from, double to)
        {
            for (var ut = from; ut <= to; ut += 1.0)
            {
                OnRails(engine, ut, other);
                TickAndWaitForOutboxes(engine, ut, Of(craft, ut, flown: true), Timeout);
            }
        }

        private static async Task<List<(double Value, double ValidAt, double DeliveredAt)>> Frames(ChannelEngine engine, TestClient client) =>
            (await DrainAllStreamDataAsync(engine, client))
                .Where(f => f.Topic == Topic && f.Payload != null)
                .Select(f => (Convert.ToDouble(f.Payload), f.Meta.ValidAt, f.Meta.DeliveredAt))
                .ToList();

        /// <summary>
        /// The game's own scene change: it saves at <paramref name="ut"/>, a last tick
        /// may run <paramref name="ranOn"/> seconds past the save, and the next scene
        /// loads that save.
        /// </summary>
        private static void ChangeScene(ChannelEngine engine, double ut, double ranOn, string scene, Func<double, KspSnapshot> before)
        {
            var token = "scene-" + ut;
            var delivery = engine.DeliverySnapshotNow();
            engine.NoteSaved(delivery, null, ut, token: token);
            if (ranOn > 0)
            {
                TickAndWaitForOutboxes(engine, ut + ranOn, before(ut + ranOn), Timeout);
            }
            engine.SetGameState(GamePhase.Loading, scene);
            engine.NoteSaveReloaded(delivery, null, ut, token: token);
            TickAndWaitForOutboxes(engine, ut, NoCraft(ut, scene), Timeout);
            engine.SetGameState(GamePhase.Ready, scene);
        }

        [Theory]
        [InlineData(0.0)]
        [InlineData(5.0)]
        public async Task ASwitchToAFarCraftShowsItAtOnce(double ranOn)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new ReadingUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, Topic, Timeout);
                Fly(engine, VesselA, VesselB, 1000.0, 1300.0);
                await Frames(engine, client);

                ChangeScene(engine, 1300.0, ranOn, "FLIGHT", ut => Of(VesselA, ut, flown: true));
                Fly(engine, VesselB, VesselA, 1301.0, 1303.0);
                ShownAtOnce(await Frames(engine, client), 1303.0);

                Fly(engine, VesselB, VesselA, 1304.0, 1450.0);
                Unbroken(await Frames(engine, client), 1450.0);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Theory]
        [InlineData(0.0)]
        [InlineData(5.0)]
        public async Task FlyFromTheTrackingStationShowsTheCraftAtOnce(double ranOn)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new ReadingUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, Topic, Timeout);
                Fly(engine, VesselA, VesselB, 1000.0, 1300.0);

                ChangeScene(engine, 1300.0, ranOn, "TRACKSTATION", ut => Of(VesselA, ut, flown: true));
                for (var ut = 1301.0; ut <= 1800.0; ut += 1.0)
                {
                    OnRails(engine, ut, VesselA, VesselB);
                    TickAndWaitForOutboxes(engine, ut, NoCraft(ut, "TRACKSTATION"), Timeout);
                }
                var whileNoneFlown = await Frames(engine, client);
                NoneEarly(whileNoneFlown);
                Assert.All(whileNoneFlown, f => Assert.True(
                    f.Value <= 1300.0 + ranOn,
                    "a reading of a craft nobody was flying was shown as the flown craft's, of UT " + f.ValidAt));

                ChangeScene(engine, 1800.0, ranOn, "FLIGHT", ut => NoCraft(ut, "TRACKSTATION"));
                Fly(engine, VesselB, VesselA, 1801.0, 1803.0);
                ShownAtOnce(await Frames(engine, client), 1803.0);

                Fly(engine, VesselB, VesselA, 1804.0, 1950.0);
                Unbroken(await Frames(engine, client), 1950.0);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>A save from another game is no history of this one, so the craft it holds starts blank.</summary>
        [Fact]
        public async Task ALoadOfAnotherSaveStillShowsNothingFromBeforeIt()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new ReadingUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, Topic, Timeout);
                Fly(engine, VesselA, VesselB, 1000.0, 1300.0);
                await Frames(engine, client);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                engine.NoteLoadStarted();
                engine.NoteGameLoaded(new DeliverySnapshot(), savedUt: 1300.0, token: "another-save");
                TickAndWaitForOutboxes(engine, 1300.0, NoCraft(1300.0, "FLIGHT"), Timeout);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Fly(engine, VesselB, VesselA, 1301.0, 1380.0);

                Assert.Empty(await Frames(engine, client));
            }
            finally
            {
                engine.Stop();
            }
        }

        private static void ShownAtOnce(List<(double Value, double ValidAt, double DeliveredAt)> frames, double now)
        {
            var ofB = frames.Where(f => f.Value >= BaseB).ToList();
            Assert.True(ofB.Count > 0, "the switch showed nothing of the new craft, though its lane held readings that had arrived");
            Assert.True(
                ofB.Max(f => f.ValidAt) >= now - Delay - OnRailsStep - 3.0,
                "the new craft was shown only as of UT " + ofB.Max(f => f.ValidAt) + " at UT " + now);
            NoneEarly(frames);
        }

        private static void Unbroken(List<(double Value, double ValidAt, double DeliveredAt)> frames, double now)
        {
            Assert.All(frames, f => Assert.True(f.Value >= BaseB, "the craft left behind was shown again"));
            NoneEarly(frames);
            var seen = frames.Select(f => f.ValidAt).OrderBy(ut => ut).ToList();
            Assert.True(seen.Count > 0 && seen[^1] >= now - Delay - 1.0, "the new craft stopped arriving");
            for (var i = 1; i < seen.Count; i++)
            {
                Assert.True(seen[i] - seen[i - 1] <= OnRailsStep + 3.0, "nothing was shown between " + seen[i - 1] + " and " + seen[i]);
            }
        }

        private static void NoneEarly(List<(double Value, double ValidAt, double DeliveredAt)> frames) =>
            Assert.All(frames, f => Assert.True(
                f.DeliveredAt - f.ValidAt >= Delay - 0.01,
                "a reading of " + f.ValidAt + " reached the screen at " + f.DeliveredAt));

        private sealed class ReadingUplink : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "craft-reload-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Continuous,
                        Topic = Topic,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.Delayed,
                    },
                },
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(Topic, snapshot =>
                    snapshot != null && snapshot.Values.TryGetValue("vessel", out var raw) && raw is Dictionary<string, object?> vessel
                        ? vessel["reading"]
                        : null);
                ((ICraftLaneHost)host).FollowActiveCraft(Topic);
                host.SetSignalDelaySource(snapshot => new CommsDelay
                {
                    OneWaySeconds = snapshot != null && snapshot.Values.TryGetValue("delay", out var raw) ? (double?)raw : null,
                    Source = CommsDelaySource.SignalDelay,
                });
            }
        }
    }
}
