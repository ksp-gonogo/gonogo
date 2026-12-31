using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Sitrep.Contract;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A command declared <see cref="CommandDeclaration.OffMainThread"/> runs on
    /// the engine's worker thread and is answered without the game's main
    /// thread running anything, and a channel declared
    /// <see cref="ChannelDeclaration.SentAtOnce"/> reaches its screens without
    /// the clock being advanced. Each test that shows something leaving early
    /// has a twin without the opt-in that shows it waiting, so a test that
    /// could not see the wait fails.
    /// </summary>
    public class OffMainThreadCommandTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;

        /* Long enough for a frame that was going to arrive to have arrived. */
        private static readonly TimeSpan Quiet = TestBudgets.Quiet;

        private static ChannelEngine Started(SimUplink uplink, bool mainThread = true, params ISitrepUplink[] others)
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0", executeCommandsOnMainThread: mainThread);
            foreach (var other in others)
            {
                engine.RegisterUplink(other);
            }
            engine.RegisterUplink(uplink);
            engine.Start();
            return engine;
        }

        /// <summary>An engine <paramref name="uplink"/> was registered with, stopped again: its availability is settled at registration.</summary>
        private static ChannelEngine Refused(SimUplink uplink)
        {
            var engine = Started(uplink, mainThread: false);
            engine.Stop();
            return engine;
        }

        [Fact]
        public void BothOptInsDefaultToOff()
        {
            Assert.False(new CommandDeclaration().OffMainThread);
            Assert.False(new ChannelDeclaration { Kind = SampleKind.Event }.SentAtOnce);
        }

        [Fact]
        public void AnOptedInCommandIsAnsweredWithNothingPumpingTheMainThread_AndOneNotOptedInWaitsForThePump()
        {
            var uplink = new SimUplink();
            using var engine = Started(uplink);
            try
            {
                using var stepped = new ManualResetEventSlim(false);
                object? result = null;
                engine.DispatchCommand(SimUplink.Step, 7, "vantage-1", r =>
                {
                    result = r;
                    stepped.Set();
                });
                Assert.True(stepped.Wait(Timeout), "the opted-in command waited for the main thread");
                Assert.Equal(7, result);

                using var plain = new ManualResetEventSlim(false);
                engine.DispatchCommand(SimUplink.PlainStep, 8, "vantage-1", _ => plain.Set());
                Assert.False(plain.Wait(Quiet), "a command that is not opted in ran without the main thread");
                engine.RunPendingCommands();
                Assert.True(plain.Wait(Timeout));
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public void OptedInCommandsRunOnOneWorkerThreadInTheOrderTheyArrived()
        {
            var uplink = new SimUplink();
            using var engine = Started(uplink);
            try
            {
                const int burst = 64;
                var answers = new List<int>();
                using var all = new CountdownEvent(burst);
                var caller = Thread.CurrentThread.ManagedThreadId;
                for (var i = 0; i < burst; i++)
                {
                    engine.DispatchCommand(SimUplink.Step, i, "vantage-1", r =>
                    {
                        lock (answers) answers.Add((int)r!);
                        all.Signal();
                    });
                }
                Assert.True(all.Wait(Timeout));

                Assert.Equal(Enumerable.Range(0, burst), uplink.Ran);
                Assert.Equal(Enumerable.Range(0, burst), answers);
                var thread = Assert.Single(uplink.HandlerThreads.Distinct());
                Assert.NotEqual(caller, thread);
                Assert.Equal("Sitrep-ChannelEngine-CommandWorker", uplink.HandlerThreadName);
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public void AHandlerThatThrowsIsRefusedThroughTheFaultPath_AndTheWorkerAndTheHostLiveOn()
        {
            var uplink = new SimUplink();
            using var engine = Started(uplink);
            try
            {
                using var thrown = new ManualResetEventSlim(false);
                FaultCode? code = null;
                string? reason = null;
                engine.DispatchCommand(SimUplink.Throws, null, "vantage-1", _ => thrown.Set(),
                    onRefused: (c, r) =>
                    {
                        code = c;
                        reason = r;
                        thrown.Set();
                    });
                Assert.True(thrown.Wait(Timeout));
                Assert.Equal(FaultCode.CommandUnavailable, code);
                Assert.Equal("command \"" + SimUplink.Throws + "\" failed: its handler threw: " + SimUplink.Failure, reason);

                using var after = new ManualResetEventSlim(false);
                object? result = null;
                engine.DispatchCommand(SimUplink.Step, 3, "vantage-1", r =>
                {
                    result = r;
                    after.Set();
                });
                Assert.True(after.Wait(Timeout), "the worker did not survive a handler that threw");
                Assert.Equal(3, result);
                Assert.True(engine.CommandWorkerAliveForTests);
                Assert.True(engine.AvailabilityOf(SimUplink.UplinkId).IsAvailable);
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public void StopRefusesWhatIsQueuedAndEndsTheWorker()
        {
            var uplink = new SimUplink();
            var engine = Started(uplink);
            engine.CommandWorkerStopDeadline = Timeout;
            using var release = new ManualResetEventSlim(false);
            uplink.BlockOn = release;
            try
            {
                engine.DispatchCommand(SimUplink.Step, 0, "vantage-1", _ => { });
                Assert.True(uplink.Running.Wait(Timeout));

                const int queued = 3;
                var reasons = new List<string>();
                using var refused = new CountdownEvent(queued);
                for (var i = 1; i <= queued; i++)
                {
                    engine.DispatchCommand(SimUplink.Step, i, "vantage-1", _ => { },
                        onRefused: (_, reason) =>
                        {
                            lock (reasons) reasons.Add(reason);
                            refused.Signal();
                        });
                }
                /* Returns once the Courier has handed all three to the worker's queue. */
                engine.WaitForTicksForTests(Timeout);

                var stopping = Task.Run(engine.Stop);
                Assert.True(refused.Wait(Timeout), "the queued commands were not refused at the stop");
                Assert.All(reasons, reason => Assert.Contains("stopped before the command executed", reason));
                Assert.Equal(new[] { 0 }, uplink.Ran);

                release.Set();
                Assert.True(stopping.Wait(Timeout));
                Assert.False(engine.CommandWorkerAliveForTests);
                Assert.Empty(engine.StopFailures);
            }
            finally
            {
                release.Set();
                engine.Dispose();
            }
        }

        [Fact]
        public void TheLoadingHoldStillComesBeforeTheHandOff()
        {
            var uplink = new SimUplink();
            using var engine = Started(uplink);
            try
            {
                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                using var stepped = new ManualResetEventSlim(false);
                engine.DispatchCommand(SimUplink.Step, 1, "vantage-1", _ => stepped.Set());
                Assert.False(stepped.Wait(Quiet), "the command ran during the load");
                Assert.Empty(uplink.Ran);

                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Assert.True(stepped.Wait(Timeout));
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public void ARequirementIsStillJudgedOnTheMainThread_AndCostsItsFrame()
        {
            var uplink = new SimUplink();
            using var engine = Started(uplink);
            try
            {
                using var stepped = new ManualResetEventSlim(false);
                engine.DispatchCommand(SimUplink.GatedStep, 5, "vantage-1", _ => stepped.Set());
                Assert.False(stepped.Wait(Quiet), "the requirement was judged without the main thread");
                Assert.Empty(uplink.Ran);

                var pump = Thread.CurrentThread.ManagedThreadId;
                var deadline = DateTime.UtcNow + Timeout;
                while (!stepped.IsSet && DateTime.UtcNow < deadline)
                {
                    engine.RunPendingCommands();
                    Thread.Sleep(1);
                }
                Assert.True(stepped.IsSet);
                Assert.Equal(pump, uplink.GateThread);
                Assert.NotEqual(pump, Assert.Single(uplink.HandlerThreads));
            }
            finally { engine.Stop(); }
        }

        public static IEnumerable<object[]> CommandsThatCannotLeaveTheMainThread() => new[]
        {
            new object[] { new CommandDeclaration { Command = "test.bad", OffMainThread = true } },
            new object[] { new CommandDeclaration { Command = "test.bad", OffMainThread = true, Delay = DelayRole.TrueNow, Subject = SimUplink.Answer } },
            new object[] { new CommandDeclaration { Command = "test.bad", OffMainThread = true, Delay = DelayRole.TrueNow, FollowsActiveVessel = true } },
        };

        [Theory]
        [MemberData(nameof(CommandsThatCannotLeaveTheMainThread))]
        public void AnOptedInCommandThatIsDelayedOrNamesASubjectOrFollowsTheActiveVesselRefusesItsUplink(CommandDeclaration bad)
        {
            var uplink = new SimUplink { ExtraCommand = bad };
            using var engine = Refused(uplink);

            var availability = engine.AvailabilityOf(SimUplink.UplinkId);
            Assert.False(availability.IsAvailable);
            Assert.Contains("declares OffMainThread", availability.Reason);
            Assert.False(uplink.Registered, "a refused Uplink was still registered");
        }

        public static IEnumerable<object[]> ChannelsThatCannotBeSentAtOnce()
        {
            ChannelDeclaration Bad(Action<ChannelDeclaration> with)
            {
                var channel = SimUplink.Channel("test.sim.bad", sentAtOnce: true);
                with(channel);
                return channel;
            }
            yield return new object[] { Bad(c => c.Delay = DelayRole.Delayed) };
            yield return new object[] { Bad(c => c.PerVesselNode = true) };
            yield return new object[] { Bad(c => { c.PerLensNode = true; c.LensSiteForKey = _ => null; }) };
            yield return new object[] { Bad(c => c.FollowsActiveCraft = true) };
            yield return new object[] { Bad(c => c.HeldAtHome = true) };
            yield return new object[] { Bad(c => c.KeptAtHome = true) };
            yield return new object[] { Bad(c => c.Addressed = true) };
        }

        [Theory]
        [MemberData(nameof(ChannelsThatCannotBeSentAtOnce))]
        public void AChannelSentAtOnceThatIsDelayedOrOnANodeOfItsOwnRefusesItsUplink(ChannelDeclaration bad)
        {
            var uplink = new SimUplink { ExtraChannel = bad };
            using var engine = Refused(uplink);

            var availability = engine.AvailabilityOf(SimUplink.UplinkId);
            Assert.False(availability.IsAvailable);
            Assert.False(uplink.Registered, "a refused Uplink was still registered");
        }

        [Theory]
        [MemberData(nameof(ChannelsThatCannotBeSentAtOnce))]
        public void ANamespaceSentAtOnceThatIsDelayedOrOnANodeOfItsOwnRefusesItsUplink(ChannelDeclaration bad)
        {
            var uplink = new SimUplink { Namespace = bad };
            using var engine = Refused(uplink);

            Assert.False(engine.AvailabilityOf(SimUplink.UplinkId).IsAvailable);
        }

        [Fact]
        public async Task AValuePublishedFromAnotherThreadOnAChannelSentAtOnceArrivesWithNoTickAndNoAdvance()
        {
            var uplink = new SimUplink();
            using var engine = Started(uplink, mainThread: false);
            try
            {
                engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, SimUplink.Answer, Timeout);
                await SubscribeAsync(client, SimUplink.Other, Timeout);

                /* The twin first: published the same way, it stays on the clock. */
                uplink.PublishFromItsOwnThread(SimUplink.Other, 100);
                uplink.PublishFromItsOwnThread(SimUplink.Answer, 1);
                uplink.PublishFromItsOwnThread(SimUplink.Answer, 2);

                var early = await DrainAllStreamDataAsync(engine, client);
                Assert.Equal(new[] { 1, 2 }, early.Where(f => f.Topic == SimUplink.Answer).Select(IdOf));
                Assert.DoesNotContain(early, f => f.Topic == SimUplink.Other);

                engine.AdvanceDue(1.0);
                var late = await DrainAllStreamDataAsync(engine, client);
                Assert.Equal(new[] { 100 }, late.Where(f => f.Topic == SimUplink.Other).Select(IdOf));
                Assert.DoesNotContain(late, f => f.Topic == SimUplink.Answer);
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public async Task ATopicUnderANamespaceSentAtOnceArrivesWithNoTickAndNoAdvance()
        {
            var uplink = new SimUplink { Namespace = SimUplink.Channel("", sentAtOnce: true) };
            using var engine = Started(uplink, mainThread: false);
            try
            {
                engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                var topic = SimUplink.NamespacePrefix + "a";
                await SubscribeAsync(client, topic, Timeout);

                uplink.PublishUnderNamespace("a", 9);

                var frame = await ReceiveStreamDataAsync(client, Timeout);
                Assert.Equal(topic, frame.Topic);
                Assert.Equal(9, IdOf(frame));
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public async Task ADelayedCraftSampleStillInFlightDoesNotLeaveWithAValueSentAtOnce()
        {
            var uplink = new SimUplink();
            using var engine = Started(uplink, mainThread: false, new ProdShapeCommsRevealUplink());
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, ProdShapeCommsRevealUplink.DelayedTopic, Timeout);
                await SubscribeAsync(client, SimUplink.Answer, Timeout);

                engine.TickAndWait(0.0, ProdShapeCommsRevealUplink.Snapshot(0.0, delay: 4.0), Timeout);
                engine.TickAndWait(1.0, ProdShapeCommsRevealUplink.Snapshot(1.0, delay: 4.0, delayed: 10.0), Timeout);

                /* The craft's sample of UT 1 is four seconds from arriving. */
                uplink.PublishFromItsOwnThread(SimUplink.Answer, 1);
                var early = await DrainAllStreamDataAsync(engine, client);
                Assert.Contains(early, f => f.Topic == SimUplink.Answer);
                Assert.DoesNotContain(early, f => f.Topic == ProdShapeCommsRevealUplink.DelayedTopic);

                foreach (var ut in new[] { 2.0, 3.0, 4.0 })
                {
                    engine.TickAndWait(ut, ProdShapeCommsRevealUplink.Snapshot(ut, delay: 4.0, delayed: 10.0), Timeout);
                    uplink.PublishFromItsOwnThread(SimUplink.Answer, (int)ut);
                }
                var before = await DrainAllStreamDataAsync(engine, client);
                Assert.Equal(new[] { 2, 3, 4 }, before.Where(f => f.Topic == SimUplink.Answer).Select(IdOf));
                Assert.DoesNotContain(before, f => f.Topic == ProdShapeCommsRevealUplink.DelayedTopic);

                engine.TickAndWait(5.0, ProdShapeCommsRevealUplink.Snapshot(5.0, delay: 4.0, delayed: 10.0), Timeout);
                var arrived = await DrainAllStreamDataAsync(engine, client);
                var craft = arrived.Last(f => f.Topic == ProdShapeCommsRevealUplink.DelayedTopic);
                Assert.Equal(1.0, craft.Meta.ValidAt);
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public async Task AValueSentAtOnceTakesItsSeqAndEpochAtDeliveryLikeAnyOther()
        {
            var uplink = new SimUplink();
            using var engine = Started(uplink, mainThread: false);
            try
            {
                engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                var hello = await client.HelloAsync(Timeout);
                await SubscribeAsync(client, SimUplink.Answer, Timeout);
                await SubscribeAsync(client, SimUplink.Other, Timeout);

                uplink.PublishFromItsOwnThread(SimUplink.Answer, 1);
                var first = await ReceiveStreamDataAsync(client, Timeout);
                uplink.PublishFromItsOwnThread(SimUplink.Other, 2);
                engine.TickAndWait(2.0, new KspSnapshot { Ut = 2.0 }, Timeout);
                var ticked = await ReceiveStreamDataAsync(client, Timeout);
                uplink.PublishFromItsOwnThread(SimUplink.Answer, 3);
                var last = await ReceiveStreamDataAsync(client, Timeout);

                Assert.Equal(new[] { SimUplink.Answer, SimUplink.Other, SimUplink.Answer }, new[] { first.Topic, ticked.Topic, last.Topic });
                Assert.True(first.Meta.Seq < ticked.Meta.Seq && ticked.Meta.Seq < last.Meta.Seq,
                    "seq " + first.Meta.Seq + ", " + ticked.Meta.Seq + ", " + last.Meta.Seq + " is not the order the frames were delivered in");
                Assert.All(new[] { first, ticked, last }, f => Assert.Equal(hello.TimelineEpoch, f.Meta.TimelineEpoch));
                Assert.Equal(1.0, first.Meta.ValidAt);
                Assert.Equal(1.0, first.Meta.DeliveredAt);
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public async Task AReplyAndItsPublishedAnswerWrittenBackToBackBothArriveWithoutWaitingOnThePeersAcknowledgement()
        {
            var uplink = new SimUplink();
            using var engine = Started(uplink, mainThread: false);
            try
            {
                engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, SimUplink.Answer, Timeout);

                /*
                 * The second of two small writes is held by the socket until the peer acknowledges
                 * the first, which a peer puts off for 40 ms or more. The fastest of several round
                 * trips is under half of that only when the connection no longer holds it.
                 */
                var fastest = double.PositiveInfinity;
                for (var i = 0; i < 20; i++)
                {
                    var started = System.Diagnostics.Stopwatch.GetTimestamp();
                    await client.SendAsync(Sitrep.Contract.Serialization.EnvelopeCodec.WriteCommandRequest(new CommandRequest<object?>
                    {
                        Type = "command-request",
                        RequestId = "r" + i,
                        Command = SimUplink.StepAndAnswer,
                        Args = i,
                        SentAt = 0.0,
                    }));
                    var replied = false;
                    var answered = false;
                    while (!replied || !answered)
                    {
                        var message = Sitrep.Contract.Serialization.EnvelopeCodec.ParseServerMessage(await client.ReceiveAsync(Timeout));
                        replied |= message is CommandResponse<object?> response && response.RequestId == "r" + i;
                        answered |= message is StreamData<object?> data && data.Topic == SimUplink.Answer && IdOf(data) == i;
                    }
                    fastest = Math.Min(fastest, (System.Diagnostics.Stopwatch.GetTimestamp() - started) * 1000.0 / System.Diagnostics.Stopwatch.Frequency);
                }

                Assert.True(fastest < 20.0, "the fastest round trip took " + fastest.ToString("F1") + " ms");
            }
            finally { engine.Stop(); }
        }

        private static int IdOf(StreamData<object?> frame) =>
            Convert.ToInt32(((IDictionary<string, object?>)frame.Payload!)["id"]);

        /// <summary>
        /// An Uplink shaped like one that steps a simulation of its own: a
        /// command its handler answers without touching the game, and an answer
        /// channel a thread of its own publishes on.
        /// </summary>
        internal sealed class SimUplink : ISitrepUplink
        {
            public const string UplinkId = "test-sim";
            public const string Step = "test.sim.step";
            public const string PlainStep = "test.sim.plainStep";
            public const string GatedStep = "test.sim.gatedStep";
            public const string Throws = "test.sim.throws";
            public const string StepAndAnswer = "test.sim.stepAndAnswer";
            public const string Answer = "test.sim.answer";
            public const string Other = "test.sim.other";
            public const string NamespacePrefix = "test.sim.session.";
            public const string Failure = "the simulation is not loaded";
            private const string GateKind = "test.sim.ready";

            private readonly Dictionary<string, IChannelPublisher> _publishers = new Dictionary<string, IChannelPublisher>();
            private IDynamicChannelSource? _namespace;
            private IUplinkHost? _host;

            public readonly List<int> Ran = new List<int>();
            public readonly List<int> HandlerThreads = new List<int>();
            public readonly ManualResetEventSlim Running = new ManualResetEventSlim(false);
            public string? HandlerThreadName;
            public int GateThread;
            public bool Registered;

            /// <summary>When set, the step handler waits on it before it returns.</summary>
            public ManualResetEventSlim? BlockOn;

            /// <summary>When set, registered as a dynamic namespace under <see cref="NamespacePrefix"/>.</summary>
            public ChannelDeclaration? Namespace;

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public static ChannelDeclaration Channel(string topic, bool sentAtOnce) => new ChannelDeclaration
            {
                Kind = SampleKind.Event,
                Topic = topic,
                Delivery = Delivery.ReliableOrdered,
                Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.TrueNow,
                Requires = Requirement.None,
                SentAtOnce = sentAtOnce,
            };

            /// <summary>When set before the Uplink registers, declared beside its own commands.</summary>
            public CommandDeclaration? ExtraCommand;

            /// <summary>When set before the Uplink registers, declared beside its own channels.</summary>
            public ChannelDeclaration? ExtraChannel;

            private UplinkManifest? _manifest;

            public UplinkManifest Manifest => _manifest ??= BuildManifest();

            private UplinkManifest BuildManifest()
            {
                var channels = new List<ChannelDeclaration>
                {
                    Channel(Answer, sentAtOnce: true),
                    Channel(Other, sentAtOnce: false),
                };
                if (ExtraChannel != null)
                {
                    channels.Add(ExtraChannel);
                }
                var commands = OwnCommands();
                if (ExtraCommand != null)
                {
                    commands.Add(ExtraCommand);
                }
                return new UplinkManifest { Id = UplinkId, Version = "1.0.0", Channels = channels, Commands = commands };
            }

            private static List<CommandDeclaration> OwnCommands() => new List<CommandDeclaration>
            {
                    new CommandDeclaration { Command = Step, Delay = DelayRole.TrueNow, OffMainThread = true },
                    new CommandDeclaration { Command = PlainStep, Delay = DelayRole.TrueNow },
                    new CommandDeclaration { Command = Throws, Delay = DelayRole.TrueNow, OffMainThread = true },
                new CommandDeclaration { Command = StepAndAnswer, Delay = DelayRole.TrueNow, OffMainThread = true },
                    new CommandDeclaration
                    {
                        Command = GatedStep,
                        Delay = DelayRole.TrueNow,
                        OffMainThread = true,
                        Requires = new[] { new CommandRequirement { Kind = GateKind } },
                    },
            };

            public void Register(IUplinkHost host)
            {
                Registered = true;
                _host = host;
                _publishers[Answer] = host.Publisher(Answer);
                _publishers[Other] = host.Publisher(Other);
                if (Namespace != null)
                {
                    _namespace = host.RegisterDynamicNamespace(NamespacePrefix, Namespace);
                }
                host.AddGateEvaluator(new ReadyGate(this));
                host.AddCommandHandler<int, int>(Step, Run);
                host.AddCommandHandler<int, int>(PlainStep, n => n);
                host.AddCommandHandler<int, int>(GatedStep, Run);
                host.AddCommandHandler<object?, string>(Throws, _ => throw new InvalidOperationException(Failure));
                host.AddCommandHandler<int, int>(StepAndAnswer, n =>
                {
                    _publishers[Answer].Publish(new Dictionary<string, object?> { ["id"] = n }, host.NowUt());
                    return n;
                });
            }

            private int Run(int n)
            {
                lock (Ran)
                {
                    Ran.Add(n);
                    HandlerThreads.Add(Thread.CurrentThread.ManagedThreadId);
                    HandlerThreadName = Thread.CurrentThread.Name;
                }
                Running.Set();
                BlockOn?.Wait();
                return n;
            }

            /// <summary>Publishes on a thread that is neither the Courier's nor the caller's, and returns once it has.</summary>
            public void PublishFromItsOwnThread(string topic, int id)
            {
                var thread = new Thread(() => _publishers[topic].Publish(new Dictionary<string, object?> { ["id"] = id }, _host!.NowUt()));
                thread.Start();
                thread.Join();
            }

            public void PublishUnderNamespace(string subTopic, int id)
            {
                var thread = new Thread(() => _namespace!.Publisher(subTopic).Publish(new Dictionary<string, object?> { ["id"] = id }, _host!.NowUt()));
                thread.Start();
                thread.Join();
            }

            private sealed class ReadyGate : ICommandGateEvaluator
            {
                private readonly SimUplink _owner;

                public ReadyGate(SimUplink owner) => _owner = owner;

                public string Kind => GateKind;

                public GateVerdict Evaluate(CommandRequirement requirement, IGateArguments arguments)
                {
                    _owner.GateThread = Thread.CurrentThread.ManagedThreadId;
                    return GateVerdict.Pass();
                }
            }
        }
    }
}
