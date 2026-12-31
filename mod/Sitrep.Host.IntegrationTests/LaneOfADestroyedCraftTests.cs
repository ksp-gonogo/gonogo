using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A destroyed craft's own lane says the craft is gone when its centre hears
    /// of the end, so a screen shown that lane afterwards reads no craft however
    /// it came to be bound there. The screens here read the lane by its own name.
    /// </summary>
    public class LaneOfADestroyedCraftTests
    {
        private const string Craft = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string Flight = "lane-end.flight";
        private const double Delay = 30.0;
        private const double Start = 1000.0;
        private const double EndedAt = 1101.0;
        private static readonly string Lane = ChannelEngine.LaneTopic(Craft, Flight);

        public enum Game
        {
            Flying,
            OutOfContact,
            Destroyed,
            DestroyedWithAShorterRoute,
            NoCraftInFlight,
            AtTheSpaceCenter,
        }

        private static KspSnapshot Snapshot(double ut, Game game)
        {
            var flying = game == Game.Flying || game == Game.OutOfContact;
            var values = new Dictionary<string, object?> { ["scene"] = game == Game.AtTheSpaceCenter ? "SPACECENTER" : "FLIGHT" };
            if (game == Game.Destroyed || game == Game.DestroyedWithAShorterRoute)
            {
                values[VesselViewProvider.DestroyedActiveVesselKey] = Craft;
            }
            if (game == Game.DestroyedWithAShorterRoute)
            {
                values["delay"] = Delay / 3;
                values["connected"] = true;
            }
            if (!flying)
            {
                return new KspSnapshot { Ut = ut, Values = values };
            }
            values["vessel"] = new Dictionary<string, object?>
            {
                ["identity"] = new Dictionary<string, object?> { ["id"] = Craft, ["name"] = "Probe" },
                ["reading"] = ut,
            };
            values["activeVessel"] = new Dictionary<string, object?> { ["vesselId"] = Craft, ["name"] = "Probe" };
            values["delay"] = game == Game.Flying ? Delay : (double?)null;
            values["connected"] = game == Game.Flying;
            return new KspSnapshot { Ut = ut, Values = values };
        }

        private static void Ticks(ChannelEngine engine, double from, double to, Game game)
        {
            for (var ut = from; ut <= to; ut += 1.0)
            {
                TickAndWaitForOutboxes(engine, ut, Snapshot(ut, game), TestBudgets.Op);
            }
        }

        private static async Task<TestClient> ReadTheLane(ChannelEngine engine)
        {
            var client = await TestClient.ConnectAsync(engine.BoundPort, TestBudgets.Op);
            await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = Lane }));
            return client;
        }

        private static async Task<List<StreamData<object?>>> Frames(ChannelEngine engine, TestClient client) =>
            (await DrainAllStreamDataAsync(engine, client)).Where(frame => frame.Topic == Lane).ToList();

        private static ChannelEngine Started()
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new Up());
            engine.Start();
            return engine;
        }

        [Fact]
        public async Task ScreensBoundBeforeAtAndAfterTheEndIsHeardAllReadNoCraftFromThen()
        {
            using var engine = Started();
            try
            {
                Ticks(engine, Start, Start + 50.0, Game.Flying);
                await using var before = await ReadTheLane(engine);
                Ticks(engine, Start + 51.0, EndedAt - 1.0, Game.Flying);
                Ticks(engine, EndedAt, EndedAt + Delay - 2.0, Game.Destroyed);

                var early = await Frames(engine, before);
                Assert.NotEmpty(early);
                Assert.DoesNotContain(early, frame => frame.Payload == null);

                Ticks(engine, EndedAt + Delay - 1.0, EndedAt + Delay, Game.Destroyed);
                await using var atTheEnd = await ReadTheLane(engine);
                Ticks(engine, EndedAt + Delay + 1.0, EndedAt + Delay + 20.0, Game.Destroyed);
                await using var after = await ReadTheLane(engine);
                Ticks(engine, EndedAt + Delay + 21.0, EndedAt + (3 * Delay), Game.Destroyed);

                var heard = (await Frames(engine, before)).First(frame => frame.Payload == null);
                Assert.Equal(EndedAt + Delay, heard.Meta.DeliveredAt, 0);
                foreach (var screen in new[] { atTheEnd, after })
                {
                    var frames = await Frames(engine, screen);
                    Assert.NotEmpty(frames);
                    Assert.Null(frames[^1].Payload);
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        public enum Reported
        {
            CrashFirst,
            NoCraftFirst,
        }

        [Theory]
        [InlineData(Reported.CrashFirst)]
        [InlineData(Reported.NoCraftFirst)]
        public async Task TheEndIsHeardOnceOneDelayAfterItWhateverOrderTheGameReportsItIn(Reported reported)
        {
            using var engine = Started();
            try
            {
                Ticks(engine, Start, Start + 50.0, Game.Flying);
                await using var lane = await ReadTheLane(engine);
                await using var topic = await TestClient.ConnectAsync(engine.BoundPort, TestBudgets.Op);
                await topic.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = Flight }));
                Ticks(engine, Start + 51.0, EndedAt - 1.0, Game.Flying);
                var first = reported == Reported.CrashFirst ? Game.Destroyed : Game.NoCraftInFlight;
                Ticks(engine, EndedAt, EndedAt, first);
                Ticks(engine, EndedAt + 1.0, EndedAt + 4.0, Game.Destroyed);
                Ticks(engine, EndedAt + 5.0, EndedAt + (3 * Delay), Game.NoCraftInFlight);

                var onTheLane = await Frames(engine, lane);
                var onTheTopic = (await DrainAllStreamDataAsync(engine, topic)).Where(frame => frame.Topic == Flight).ToList();
                foreach (var frames in new[] { onTheLane, onTheTopic })
                {
                    var heard = frames.First(frame => frame.Payload == null);
                    Assert.Equal(EndedAt + Delay, heard.Meta.DeliveredAt, 0);
                    Assert.DoesNotContain(frames, frame => frame.Payload != null && frame.Meta.DeliveredAt > heard.Meta.DeliveredAt);
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ATickThatNamesNoCraftAndNoWreckLeavesALivingCraftsLaneAlone()
        {
            using var engine = Started();
            try
            {
                Ticks(engine, Start, Start + 50.0, Game.Flying);
                await using var lane = await ReadTheLane(engine);
                Ticks(engine, Start + 51.0, EndedAt - 1.0, Game.Flying);
                Ticks(engine, EndedAt, EndedAt, Game.NoCraftInFlight);
                Ticks(engine, EndedAt + 1.0, EndedAt + (3 * Delay), Game.Flying);

                var frames = await Frames(engine, lane);
                Assert.NotEmpty(frames);
                Assert.DoesNotContain(frames, frame => frame.Payload == null);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ARouteThatShortensAfterTheEndDoesNotBringTheNewsEarly()
        {
            using var engine = Started();
            try
            {
                Ticks(engine, Start, Start + 50.0, Game.Flying);
                await using var topic = await TestClient.ConnectAsync(engine.BoundPort, TestBudgets.Op);
                await topic.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = Flight }));
                Ticks(engine, Start + 51.0, EndedAt - 1.0, Game.Flying);
                Ticks(engine, EndedAt, EndedAt + 4.0, Game.DestroyedWithAShorterRoute);
                Ticks(engine, EndedAt + 5.0, EndedAt + (3 * Delay), Game.NoCraftInFlight);

                var frames = (await DrainAllStreamDataAsync(engine, topic)).Where(frame => frame.Topic == Flight).ToList();
                var heard = frames.First(frame => frame.Payload == null);
                Assert.Equal(EndedAt + Delay, heard.Meta.DeliveredAt, 0);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ACentreTheEndNeverReachesKeepsTheLanesLastReading()
        {
            using var engine = Started();
            try
            {
                Ticks(engine, Start, Start + 50.0, Game.Flying);
                await using var before = await ReadTheLane(engine);
                Ticks(engine, Start + 51.0, EndedAt - 20.0, Game.Flying);
                Ticks(engine, EndedAt - 19.0, EndedAt - 1.0, Game.OutOfContact);
                Ticks(engine, EndedAt, EndedAt + (3 * Delay), Game.Destroyed);
                await using var after = await ReadTheLane(engine);
                Ticks(engine, EndedAt + (3 * Delay) + 1.0, EndedAt + (4 * Delay), Game.Destroyed);

                Assert.DoesNotContain(await Frames(engine, before), frame => frame.Payload == null);
                var late = await Frames(engine, after);
                Assert.NotEmpty(late);
                Assert.DoesNotContain(late, frame => frame.Payload == null);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ACraftLeftForTheSpaceCenterKeepsItsLane()
        {
            using var engine = Started();
            try
            {
                Ticks(engine, Start, EndedAt - 1.0, Game.Flying);
                engine.SetGameState(GamePhase.Loading, "SPACECENTER");
                Ticks(engine, EndedAt, EndedAt + 3.0, Game.AtTheSpaceCenter);
                engine.SetGameState(GamePhase.Ready, "SPACECENTER");
                Ticks(engine, EndedAt + 4.0, EndedAt + (3 * Delay), Game.AtTheSpaceCenter);
                await using var after = await ReadTheLane(engine);
                Ticks(engine, EndedAt + (3 * Delay) + 1.0, EndedAt + (3 * Delay) + 5.0, Game.AtTheSpaceCenter);

                var frames = await Frames(engine, after);
                Assert.NotEmpty(frames);
                Assert.DoesNotContain(frames, frame => frame.Payload == null);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ALoadFromBeforeTheEndBringsTheCraftsLaneBack()
        {
            using var engine = Started();
            try
            {
                Ticks(engine, Start, EndedAt - 1.0, Game.Flying);
                Ticks(engine, EndedAt, EndedAt + Delay + 10.0, Game.Destroyed);
                await using var screen = await ReadTheLane(engine);
                Ticks(engine, EndedAt + Delay + 11.0, EndedAt + Delay + 12.0, Game.Destroyed);
                Assert.Null((await Frames(engine, screen))[^1].Payload);

                const double loadedAt = Start + 40.0;
                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Ticks(engine, loadedAt, loadedAt + 2.0, Game.Flying);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Ticks(engine, loadedAt + 3.0, loadedAt + (2 * Delay), Game.Flying);

                var frames = await Frames(engine, screen);
                Assert.NotEmpty(frames);
                Assert.NotNull(frames[^1].Payload);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>One reading kept in the craft's lane, with the delay and link the game measures while the craft flies.</summary>
        private sealed class Up : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "lane-end-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Continuous,
                        Topic = Flight,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 10, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.Delayed,
                        Recordable = true,
                        FollowsActiveCraft = true,
                    },
                },
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(Flight, snapshot =>
                    snapshot != null && snapshot.Values.TryGetValue("vessel", out var vessel) && vessel is Dictionary<string, object?> entry
                        ? entry["reading"]
                        : null);
                host.SetSignalDelaySource(snapshot => new CommsDelay
                {
                    OneWaySeconds = snapshot != null && snapshot.Values.TryGetValue("delay", out var raw) && raw != null ? Convert.ToDouble(raw) : (double?)null,
                    Source = CommsDelaySource.SignalDelay,
                });
                host.SetConnectivitySource(snapshot =>
                    snapshot != null && snapshot.Values.TryGetValue("connected", out var raw) && raw != null ? Convert.ToBoolean(raw) : (bool?)null);
            }
        }
    }
}
