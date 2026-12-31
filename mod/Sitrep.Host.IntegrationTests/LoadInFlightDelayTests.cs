using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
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
    /// A save loaded in flight: the game gives ticks with no craft while it
    /// loads, then the craft again, and no reading may arrive ahead of its delay.
    /// </summary>
    public class LoadInFlightDelayTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const string Craft = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string Topic = StageDeltaVViewProvider.SummaryTopic;
        private const double Delay = 100.0;
        private const double SaveUt = 1102.0;

        /* The fleet read writes every craft's delay, the flown one among them: on each tick while a screen watches it, else once per 30 UT and after the clock steps back. */
        public enum NetworkView { Watched, Unwatched }

        private sealed record Frame(double ValidAt, double DeliveredAt, double DeltaV);

        private static KspSnapshot Flying(double ut, double? delay) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?>
            {
                ["vessel"] = new Dictionary<string, object?>
                {
                    ["identity"] = new Dictionary<string, object?> { ["id"] = Craft, ["name"] = Craft },
                    ["deltaV"] = new Dictionary<string, object?>
                    {
                        ["stages"] = new List<object?> { new Dictionary<string, object?> { ["stage"] = 0, ["dvVac"] = ut } },
                        ["summary"] = new Dictionary<string, object?> { ["stageCount"] = 1, ["totalDvVac"] = ut },
                    },
                },
                ["delay"] = delay,
            },
        };

        private static KspSnapshot Loading(double ut) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?> { ["delay"] = null },
        };

        [Theory]
        [InlineData(NetworkView.Watched, 1102.0, 100.0)]
        [InlineData(NetworkView.Watched, 1102.0, null)]
        [InlineData(NetworkView.Unwatched, 1102.0, 100.0)]
        [InlineData(NetworkView.Unwatched, 1102.0, null)]
        [InlineData(NetworkView.Watched, 1050.0, 100.0)]
        [InlineData(NetworkView.Unwatched, 1050.0, 100.0)]
        [InlineData(NetworkView.Unwatched, 1050.0, null)]
        public async Task NothingReadAfterALoadArrivesAheadOfItsDelay(NetworkView view, double savedUt, double? firstMeasure)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new LoadUplink(view));
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, Topic, Timeout);
                for (var ut = 1000.0; ut <= SaveUt; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Flying(ut, Delay), Timeout);
                    if (ut == savedUt)
                    {
                        engine.NoteSaved(new DeliverySnapshot(), null, savedUt, token: "own-save");
                    }
                }
                await Frames(engine, client);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                engine.NoteLoadStarted();
                engine.NoteGameLoaded(new DeliverySnapshot(), savedUt: savedUt, token: "own-save");
                for (var i = 0; i < 3; i++)
                {
                    TickAndWaitForOutboxes(engine, savedUt, Loading(savedUt), Timeout);
                }
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                var first = savedUt + 0.5;
                TickAndWaitForOutboxes(engine, first, Flying(first, firstMeasure), Timeout);
                for (var ut = savedUt + 1.5; ut <= savedUt + 130.0; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Flying(ut, Delay), Timeout);
                }
                var after = await Frames(engine, client);

                var early = after.Where(f => f.DeliveredAt - f.ValidAt < Delay - 0.01).ToList();
                Assert.True(early.Count == 0, early.Count + " early: " + string.Join("; ", early.Take(5).Select(f => f.ValidAt + " at " + f.DeliveredAt)));
                // Read before the save and still on its way at the load.
                Assert.Contains(after, f => f.ValidAt == savedUt - 1.0);
                Assert.Contains(after, f => f.ValidAt > savedUt);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>A scene the game reloads without loading a save, as on a switch to a craft far away.</summary>
        [Theory]
        [InlineData(NetworkView.Watched)]
        [InlineData(NetworkView.Unwatched)]
        public async Task NothingReadAfterASceneReloadArrivesAheadOfItsDelay(NetworkView view)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new LoadUplink(view));
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, Topic, Timeout);
                for (var ut = 1000.0; ut <= SaveUt; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Flying(ut, Delay), Timeout);
                }
                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                for (var i = 0; i < 3; i++)
                {
                    TickAndWaitForOutboxes(engine, SaveUt, Loading(SaveUt), Timeout);
                }
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                for (var ut = SaveUt + 0.5; ut <= SaveUt + 130.0; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Flying(ut, Delay), Timeout);
                }
                var frames = await Frames(engine, client);

                Assert.All(frames, f => Assert.True(f.DeliveredAt - f.ValidAt >= Delay - 0.01, f.ValidAt + " at " + f.DeliveredAt));
                // Read before the reload and still on its way through it.
                Assert.Contains(frames, f => f.ValidAt == SaveUt - 1.0);
                Assert.Contains(frames, f => f.ValidAt > SaveUt);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>A save loaded from the menu, where no craft was flying before it.</summary>
        [Theory]
        [InlineData(NetworkView.Watched, 100.0)]
        [InlineData(NetworkView.Watched, null)]
        [InlineData(NetworkView.Unwatched, 100.0)]
        [InlineData(NetworkView.Unwatched, null)]
        public async Task NothingReadOnTheFirstLoadIntoFlightArrivesAheadOfItsDelay(NetworkView view, double? firstMeasure)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new LoadUplink(view));
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, Topic, Timeout);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                engine.NoteLoadStarted();
                engine.NoteGameLoaded(new DeliverySnapshot(), savedUt: SaveUt, token: "own-save");
                for (var i = 0; i < 3; i++)
                {
                    TickAndWaitForOutboxes(engine, SaveUt, Loading(SaveUt), Timeout);
                }
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                TickAndWaitForOutboxes(engine, SaveUt + 0.5, Flying(SaveUt + 0.5, firstMeasure), Timeout);
                for (var ut = SaveUt + 1.5; ut <= SaveUt + 130.0; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Flying(ut, Delay), Timeout);
                }
                var frames = await Frames(engine, client);

                Assert.All(frames, f => Assert.True(f.DeliveredAt - f.ValidAt >= Delay - 0.01, f.ValidAt + " at " + f.DeliveredAt));
                Assert.Contains(frames, f => f.ValidAt > SaveUt);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static async Task<List<Frame>> Frames(ChannelEngine engine, TestClient client) =>
            (await DrainAllStreamDataAsync(engine, client))
            .Where(frame => frame.Topic == Topic)
            .Select(frame => (frame.Meta, Payload: JsonDocument.Parse(JsonSerializer.Serialize(frame.Payload)).RootElement))
            .Where(frame => frame.Payload.ValueKind == JsonValueKind.Object)
            .Select(frame => new Frame(frame.Meta.ValidAt, frame.Meta.DeliveredAt, frame.Payload.GetProperty("totalDvVac").GetDouble()))
            .ToList();

        private sealed class LoadUplink : ISitrepUplink
        {
            private readonly NetworkView _view;
            private double _lastReadUt = double.NegativeInfinity;

            public LoadUplink(NetworkView view) => _view = view;

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "load-in-flight-test",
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
                        Recordable = true,
                        AbsenceIsData = true,
                    },
                },
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(Topic, StageDeltaVViewProvider.BuildSummary);
                VesselViewProvider.FollowInLanes((ICraftLaneHost)host, topic => topic == Topic);
                host.SetSignalDelaySource(snapshot => new CommsDelay
                {
                    OneWaySeconds = snapshot != null && snapshot.Values.TryGetValue("delay", out var raw) ? (double?)raw : null,
                    Source = CommsDelaySource.SignalDelay,
                });
                host.AddSampledSource(Read, value =>
                {
                    if (value is double delay)
                    {
                        host.SetVesselDelay(Craft, delay);
                    }
                });
            }

            private object? Read(KspSnapshot? snapshot)
            {
                if (snapshot == null || !snapshot.Values.TryGetValue("vessel", out _) || snapshot.Values["delay"] is not double delay)
                {
                    return null;
                }
                if (_view == NetworkView.Unwatched && snapshot.Ut >= _lastReadUt && snapshot.Ut - _lastReadUt < 30.0)
                {
                    return null;
                }
                _lastReadUt = snapshot.Ut;
                return delay;
            }
        }
    }
}
