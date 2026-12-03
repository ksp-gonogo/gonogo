using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The editors stop the game clock. Driven the way <c>GonogoAddon.FixedUpdate</c>
    /// drives the engine, fifty physics ticks a real second through
    /// <see cref="SampleGate"/>: a second of Space Center at 1x, then an editor
    /// whose UT stands less than one interval past the last Space Center sample,
    /// which the UT gate alone never samples.
    /// </summary>
    public class StoppedClockDeliveryTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const double TickRealSec = 0.02;
        private const double SpaceCenterUt = 666.137;
        private const double EditorUt = 666.9;

        [Fact]
        public async Task EnteringTheEditorPublishesItsStateStampedWithTheUtTheClockStoppedAt()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new StoppedClockTestUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                foreach (var topic in StoppedClockTestUplink.Topics)
                {
                    await SubscribeAsync(client, topic, Timeout);
                }

                var game = new PhysicsLoop(engine);
                game.Run(1.0, realSec => SpaceCenterUt + realSec, "SpaceCenter");
                await DrainAllStreamDataAsync(client, TestBudgets.Quiet);

                game.Run(3.0, _ => EditorUt, "Editor");
                var frames = await DrainAllStreamDataAsync(client, TestBudgets.Quiet);

                foreach (var topic in StoppedClockTestUplink.Topics)
                {
                    var editorFrames = frames.Where(f => f.Topic == topic).ToList();
                    Assert.True(editorFrames.Count == 1, topic + " sent " + editorFrames.Count + " frames in the editor, not the one change");
                    Assert.Equal("Editor", editorFrames[0].Payload?.ToString());
                    Assert.Equal(EditorUt, editorFrames[0].Meta.ValidAt);
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task EnteringTheEditorPublishesItsStateWhileAnotherTopicIsAskedForFaster()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new StoppedClockTestUplink());
            engine.Cadence.SetDemand("vessel.flight", DataRateTierNames.Fast);
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                foreach (var topic in StoppedClockTestUplink.Topics)
                {
                    await SubscribeAsync(client, topic, Timeout);
                }

                var game = new PhysicsLoop(engine);
                game.Run(1.0, realSec => SpaceCenterUt + realSec, "SpaceCenter");
                await DrainAllStreamDataAsync(client, TestBudgets.Quiet);

                game.Run(4.0, _ => EditorUt, "Editor");
                var frames = await DrainAllStreamDataAsync(client, TestBudgets.Quiet);

                foreach (var topic in StoppedClockTestUplink.Topics)
                {
                    var editorFrames = frames.Where(f => f.Topic == topic).ToList();
                    Assert.True(editorFrames.Count == 1, topic + " sent " + editorFrames.Count + " frames in the editor, not the one change");
                    Assert.Equal("Editor", editorFrames[0].Payload?.ToString());
                    Assert.Equal(EditorUt, editorFrames[0].Meta.ValidAt);
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public void ATopicNobodyReadsIsStillBuiltInTheEditor()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new StoppedClockTestUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                var game = new PhysicsLoop(engine);
                game.Run(1.0, realSec => SpaceCenterUt + realSec, "SpaceCenter");
                var builtInTheSpaceCentre = uplink.DelayedBuilds;
                Assert.True(builtInTheSpaceCentre > 0);

                game.Run(4.0, _ => EditorUt, "Editor");

                Assert.True(uplink.DelayedBuilds > builtInTheSpaceCentre, "the unread topic was not built once in the editor");
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public void AZeroDelayOrderGivenInTheEditorExecutesAndConfirmsOnTheNextStoppedClockTick()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new StoppedClockTestUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                var game = new PhysicsLoop(engine);
                game.Run(1.0, realSec => SpaceCenterUt + realSec, "SpaceCenter");
                game.Run(0.5, _ => EditorUt, "Editor");

                object? confirmed = null;
                engine.DispatchCommandAndWait(
                    StoppedClockTestUplink.Command, "tool", "KSC",
                    result => confirmed = result,
                    Timeout);
                Assert.Equal(0, uplink.Executed);

                game.Run(2.0, _ => EditorUt, "Editor");

                Assert.Equal(1, uplink.Executed);
                Assert.Equal("done:tool", confirmed);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task PausingInFlightKeepsPublishingItsStateOnFrames()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new StoppedClockTestUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                foreach (var topic in StoppedClockTestUplink.Topics)
                {
                    await SubscribeAsync(client, topic, Timeout);
                }

                var game = new PhysicsLoop(engine);
                game.Run(1.0, realSec => SpaceCenterUt + realSec, "Flight");
                await DrainAllStreamDataAsync(client, TestBudgets.Quiet);

                game.RunPausedFrames(3.0, EditorUt, "Paused");
                var frames = await DrainAllStreamDataAsync(client, TestBudgets.Quiet);

                foreach (var topic in StoppedClockTestUplink.Topics)
                {
                    var pausedFrames = frames.Where(f => f.Topic == topic).ToList();
                    Assert.True(pausedFrames.Count == 1, topic + " sent " + pausedFrames.Count + " frames while paused, not the one change");
                    Assert.Equal("Paused", pausedFrames[0].Payload?.ToString());
                    Assert.Equal(EditorUt, pausedFrames[0].Meta.ValidAt);
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task AClientJoiningWhilePausedIsGivenTheStateTheGameIsInWithinAFewFrames()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new StoppedClockTestUplink());
            engine.Start();
            try
            {
                var game = new PhysicsLoop(engine);
                await using (var first = await TestClient.ConnectAsync(engine.BoundPort, Timeout))
                {
                    foreach (var topic in StoppedClockTestUplink.Topics)
                    {
                        await SubscribeAsync(first, topic, Timeout);
                    }
                    game.Run(1.0, realSec => SpaceCenterUt + realSec, "Pad");
                }

                game.Run(5.0, realSec => SpaceCenterUt + realSec, "Burning");
                var pausedUt = SpaceCenterUt + 6.0;
                game.RunPausedFrames(0.5, pausedUt, "Paused");

                await using var second = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                foreach (var topic in StoppedClockTestUplink.Topics)
                {
                    await SubscribeAsync(second, topic, Timeout);
                }
                game.RunPausedFrames(0.2, pausedUt, "Paused");
                var frames = await DrainAllStreamDataAsync(second, TestBudgets.Quiet);

                foreach (var topic in StoppedClockTestUplink.Topics)
                {
                    var last = frames.Where(f => f.Topic == topic).LastOrDefault();
                    Assert.NotNull(last);
                    Assert.Equal("Paused", last!.Payload?.ToString());
                    Assert.Equal(pausedUt, last.Meta.ValidAt);
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        [Theory]
        [InlineData(0.001)]
        [InlineData(2.0)]
        public async Task AClientJoiningWhilePausedIsGivenTheNewestCraftStateThatHasArrivedAcrossTheDelay(double delaySeconds)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: delaySeconds);
            engine.RegisterUplink(new StoppedClockTestUplink());
            engine.Start();
            try
            {
                var game = new PhysicsLoop(engine);
                game.Run(12.0, realSec => SpaceCenterUt + realSec, "Burning");
                var pausedUt = SpaceCenterUt + 12.0;
                game.RunPausedFrames(0.5, pausedUt, "Paused");

                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                foreach (var topic in StoppedClockTestUplink.Topics)
                {
                    await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));
                }
                game.RunPausedFrames(0.2, pausedUt, "Paused");
                var frames = await DrainAllStreamDataAsync(client, TestBudgets.Quiet);

                var held = frames.Where(f => f.Topic == StoppedClockTestUplink.HeldAtHomeTopic).LastOrDefault();
                Assert.NotNull(held);
                Assert.True(held!.Meta.ValidAt <= pausedUt);

                foreach (var topic in new[] { StoppedClockTestUplink.DelayedTopic })
                {
                    var frame = frames.Where(f => f.Topic == topic).LastOrDefault();
                    Assert.NotNull(frame);
                    Assert.True(
                        frame!.Meta.ValidAt <= pausedUt - delaySeconds,
                        topic + " was given a sample from UT " + frame.Meta.ValidAt + ", which has not arrived at UT " + pausedUt + " across " + delaySeconds + " s");
                    Assert.True(
                        frame.Meta.ValidAt >= pausedUt - delaySeconds - ChannelEngine.WarmIntervalUt - 0.1,
                        topic + " was given a sample from UT " + frame.Meta.ValidAt + ", older than the newest that had arrived");
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public void AZeroDelayOrderGivenWhilePausedExecutesAndConfirmsWithoutUnpausing()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new StoppedClockTestUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                var game = new PhysicsLoop(engine);
                game.Run(1.0, realSec => SpaceCenterUt + realSec, "Flight");
                game.RunPausedFrames(0.5, EditorUt, "Paused");

                object? confirmed = null;
                engine.DispatchCommandAndWait(
                    StoppedClockTestUplink.Command, "tool", "KSC",
                    result => confirmed = result,
                    Timeout);
                Assert.Equal(0, uplink.Executed);
                game.RunPausedFrames(2.0, EditorUt, "Paused");

                Assert.Equal(1, uplink.Executed);
                Assert.Equal("done:tool", confirmed);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>Fifty physics ticks a real second, ticking the engine only when the gate admits one.</summary>
        private sealed class PhysicsLoop
        {
            private readonly ChannelEngine _engine;
            private readonly SampleGate _gate = new SampleGate(StandingInSpaceCentre());
            private double _realSec;

            private static LoadState StandingInSpaceCentre()
            {
                var load = new LoadState();
                load.Seed("SPACECENTER");
                return load;
            }

            public PhysicsLoop(ChannelEngine engine)
            {
                _engine = engine;
            }

            /// <summary>Sixty frames a real second at time scale 0: no physics tick, the clock standing at <paramref name="ut"/>.</summary>
            public void RunPausedFrames(double seconds, double ut, string scene)
            {
                const double frameRealSec = 1.0 / 60;
                var end = _realSec + seconds;
                for (; _realSec < end - frameRealSec / 2; _realSec += frameRealSec)
                {
                    var admitted = _gate.AdmitFrame(ut, warpRate: 1.0, _realSec, timeScale: 0);
                    var requested = _engine.TakeSampleRequest();
                    if (!admitted && !(requested && _gate.TryForce(ut, _realSec)))
                    {
                        if (requested) _engine.RequestSample();
                        continue;
                    }
                    _engine.TickAndWait(ut, new KspSnapshot
                    {
                        Ut = ut,
                        Values = new Dictionary<string, object?> { ["scene"] = scene },
                    }, Timeout);
                }
            }

            public void Run(double seconds, Func<double, double> utAt, string scene)
            {
                var end = _realSec + seconds;
                for (; _realSec < end - TickRealSec / 2; _realSec += TickRealSec)
                {
                    var ut = utAt(_realSec);
                    if (!_gate.Admit(ut, warpRate: 1.0, _realSec)) continue;
                    _engine.TickAndWait(ut, new KspSnapshot
                    {
                        Ut = ut,
                        Values = new Dictionary<string, object?> { ["scene"] = scene },
                    }, Timeout);
                }
            }
        }

        /// <summary>One channel in each delay role, all reading the scene, and one delayed order.</summary>
        private sealed class StoppedClockTestUplink : ISitrepUplink
        {
            public const string TrueNowTopic = "stoppedclock.scene";
            public const string HeldAtHomeTopic = "stoppedclock.buildCost";
            public const string DelayedTopic = "stoppedclock.craft";
            public const string Command = "stoppedclock.toolAll";

            public static readonly string[] Topics = { TrueNowTopic, HeldAtHomeTopic, DelayedTopic };

            public int Executed;

            /// <summary>How many times <see cref="DelayedTopic"/> has been built.</summary>
            public int DelayedBuilds;

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "stopped-clock-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    Declare(TrueNowTopic, DelayRole.TrueNow),
                    Declare(HeldAtHomeTopic, DelayRole.Delayed, heldAtHome: true),
                    Declare(DelayedTopic, DelayRole.Delayed),
                },
                Commands = new List<CommandDeclaration>
                {
                    new CommandDeclaration { Command = Command, Delay = DelayRole.Delayed, Subject = HeldAtHomeTopic },
                },
            };

            private static ChannelDeclaration Declare(string topic, DelayRole delay, bool heldAtHome = false) =>
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = topic,
                    Requires = Requirement.None,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = delay,
                    HeldAtHome = heldAtHome,
                };

            public void Register(IUplinkHost host)
            {
                foreach (var topic in Topics)
                {
                    host.AddChannelSource(topic, snapshot =>
                    {
                        if (topic == DelayedTopic)
                        {
                            Interlocked.Increment(ref DelayedBuilds);
                        }
                        return snapshot?.Values["scene"];
                    });
                }
                host.AddCommandHandler<string, string>(Command, args =>
                {
                    Executed++;
                    return "done:" + args;
                });
            }
        }
    }
}
