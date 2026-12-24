using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Xunit;
using Xunit.Abstractions;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A delayed command whose own execution changes which craft is active, as
    /// an undock can, is still answered to the centre that sent it.
    /// </summary>
    public class CommandThatChangesCraftTests
    {
        private const string Other = "B";
        private const double Delay = 60.0;

        private readonly ITestOutputHelper _out;

        public CommandThatChangesCraftTests(ITestOutputHelper output) => _out = output;

        /// <summary>When the game first states a delay to the craft the command was sent to, as one of the other craft.</summary>
        public enum OldCraftTimed
        {
            Beforehand,
            FromTheSwitch,
            Never,
        }

        [Theory]
        [InlineData(false, OldCraftTimed.Never)]
        [InlineData(true, OldCraftTimed.Beforehand)]
        [InlineData(true, OldCraftTimed.FromTheSwitch)]
        [InlineData(true, OldCraftTimed.Never)]
        public async Task TheAnswerComesHomeOneDelayAfterTheCommandRan(bool changesCraft, OldCraftTimed timed)
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay, ActiveLinkedToHomeSeconds = Delay };
            void TimeTheOldCraft() => game.CraftSeconds[ScriptedContactGame.ActiveGuid] = new Dictionary<string, double>
            {
                [ScriptedContactGame.Home] = Delay,
                [ScriptedContactGame.Far] = Delay,
            };
            if (timed == OldCraftTimed.Beforehand)
            {
                TimeTheOldCraft();
            }
            var undock = new UndockUplink(() =>
            {
                if (!changesCraft)
                {
                    return;
                }
                game.Split = true;
                game.CraftSeconds[ScriptedContactGame.SplitGuid] = new Dictionary<string, double>
                {
                    [ScriptedContactGame.Home] = Delay,
                    [ScriptedContactGame.Far] = Delay,
                };
                game.ActiveNow = ScriptedContactGame.SplitGuid;
                if (timed == OldCraftTimed.FromTheSwitch)
                {
                    TimeTheOldCraft();
                }
            });
            await using var world = await ReckonedVantageWorld.StartAsync(game, beforeStart: engine => engine.RegisterUplink(undock));
            foreach (var ut in new[] { 1.0, 2.0, 700.0, 702.0, 1000.0 })
            {
                world.Tick(ut);
            }
            await world.SettleAsync();

            object? answer = null;
            var tickUt = 1000.0;
            double? answeredAt = null;
            world.Engine.DispatchCommandAndWait(UndockUplink.Command, "x", ScriptedContactGame.Home, r =>
            {
                answer = r;
                answeredAt = tickUt;
            }, TestBudgets.Op,
                onRefused: (code, why) => _out.WriteLine("refused " + code + " " + why),
                onWarned: why => _out.WriteLine("warned " + why));
            double? ranAt = null;
            for (tickUt = 1010.0; tickUt <= 1800.0; tickUt += 10.0)
            {
                world.Tick(tickUt);
                ranAt ??= undock.HandledCount > 0 ? tickUt : (double?)null;
                if (tickUt % 100.0 == 0.0 || tickUt == 1130.0)
                {
                    var queue = Assert.IsType<PendingUplinkQueue>(world.Engine.PayloadOf(ChannelEngine.UplinkPendingTopic));
                    _out.WriteLine("ut " + tickUt + ": pending [" + string.Join("; ", queue.Pending.Select(p =>
                        $"{p.Command} arrive {p.PredictedArrivalUt} reply {p.PredictedReplyUt} held {p.PredictedHeldAt} overdue {p.ReplyOverdueUt}")) + "] settled ["
                        + string.Join("; ", queue.Settled.Select(s => s.Outcome + " " + s.Reason)) + "]");
                }
            }

            var result = answer as CommandResult;
            _out.WriteLine($"ran at {ranAt}, answered at {answeredAt}: success {result?.Success} {result?.ErrorCode} {result?.Detail} {answer}");
            Assert.Equal(1, undock.HandledCount);
            Assert.NotNull(answeredAt);
            Assert.InRange(answeredAt!.Value - ranAt!.Value, Delay - 10.0, Delay + 10.0);
        }

        [Fact]
        public async Task AnAnswerAlreadyOnItsWayLandsThoughTheHalfThatSentItLosesItsLink()
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay, ActiveLinkedToHomeSeconds = Delay };
            var undock = new UndockUplink(() =>
            {
                game.Split = true;
                game.CraftSeconds[ScriptedContactGame.SplitGuid] = new Dictionary<string, double>
                {
                    [ScriptedContactGame.Home] = Delay,
                    [ScriptedContactGame.Far] = Delay,
                };
                game.OldHalfConnected = false;
                game.CraftSeconds[ScriptedContactGame.ActiveGuid] = new Dictionary<string, double>();
                game.ActiveNow = ScriptedContactGame.SplitGuid;
                game.ActiveLinkedToHomeSeconds = null;
            });
            await using var world = await ReckonedVantageWorld.StartAsync(game, beforeStart: engine => engine.RegisterUplink(undock));
            foreach (var ut in new[] { 1.0, 2.0, 700.0, 702.0, 1000.0 })
            {
                world.Tick(ut);
            }

            var tickUt = 1000.0;
            double? ranAt = null;
            double? answeredAt = null;
            world.Engine.DispatchCommandAndWait(UndockUplink.Command, "x", ScriptedContactGame.Home, _ => answeredAt = tickUt, TestBudgets.Op);
            for (tickUt = 1010.0; tickUt <= 2400.0; tickUt += 2.0)
            {
                world.Tick(tickUt);
                ranAt ??= undock.HandledCount > 0 ? tickUt : (double?)null;
            }

            Assert.NotNull(ranAt);
            Assert.NotNull(answeredAt);
            Assert.InRange(answeredAt!.Value, ranAt!.Value + Delay, ranAt.Value + Delay + 2.0);
        }

        /// <summary>The same command from a client on its own socket, which is answered there.</summary>
        [Fact]
        public async Task AClientOnItsOwnSocketIsAnswered()
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay };
            var undock = new UndockUplink(() =>
            {
                game.Split = true;
                game.CraftSeconds[ScriptedContactGame.SplitGuid] = new Dictionary<string, double>
                {
                    [ScriptedContactGame.Home] = Delay,
                    [ScriptedContactGame.Far] = Delay,
                };
                game.ActiveNow = ScriptedContactGame.SplitGuid;
                game.ActivePathMeasured = false;
            });
            await using var world = await ReckonedVantageWorld.StartAsync(game, beforeStart: engine => engine.RegisterUplink(undock));
            foreach (var ut in new[] { 1.0, 2.0, 700.0, 702.0, 1000.0 })
            {
                world.Tick(ut);
            }
            var (client, _) = await world.SitDownAtAsync(ScriptedContactGame.Home);
            await client.SendAsync(EnvelopeCodec.WriteCommandRequest(new CommandRequest<object?>
            {
                Type = "command-request",
                RequestId = "undock-1",
                Command = UndockUplink.Command,
                Args = "x",
            }));
            var response = WsTestHarness.ReceiveRawWhereAsync(client, TestBudgets.Op, "the command response", raw => raw.Contains("command-response"));
            await Task.Delay(500);
            for (var ut = 1010.0; ut <= 1300.0; ut += 10.0)
            {
                world.Tick(ut);
            }
            _out.WriteLine(await response);
            Assert.Equal(1, undock.HandledCount);
        }

        /// <summary>
        /// What is left of the command when the craft it went to has no route once
        /// the game has moved off it, so that its answer cannot come home.
        /// </summary>
        [Fact]
        public async Task AnAnswerThatCannotComeHomeLeavesTheQueueSaying()
        {
            var game = new ScriptedContactGame { ActiveSeconds = Delay };
            var undock = new UndockUplink(() =>
            {
                game.Split = true;
                game.CraftSeconds[ScriptedContactGame.SplitGuid] = new Dictionary<string, double>
                {
                    [ScriptedContactGame.Home] = Delay,
                    [ScriptedContactGame.Far] = Delay,
                };
                game.ActiveNow = ScriptedContactGame.SplitGuid;
                game.CraftSeconds[ScriptedContactGame.ActiveGuid] = new Dictionary<string, double>();
            });
            await using var world = await ReckonedVantageWorld.StartAsync(game, beforeStart: engine => engine.RegisterUplink(undock));
            foreach (var ut in new[] { 1.0, 2.0, 700.0, 702.0, 1000.0 })
            {
                world.Tick(ut);
            }
            object? answer = null;
            var tickUt = 1000.0;
            world.Engine.DispatchCommandAndWait(UndockUplink.Command, "x", ScriptedContactGame.Home, r =>
            {
                answer = r;
                _out.WriteLine("answered at " + tickUt);
            }, TestBudgets.Op, onRefused: (code, why) => _out.WriteLine("refused at " + tickUt + " " + code + " " + why));
            var last = "";
            for (tickUt = 1010.0; tickUt <= 6000.0; tickUt += 10.0)
            {
                world.Tick(tickUt);
                var queue = Assert.IsType<PendingUplinkQueue>(world.Engine.PayloadOf(ChannelEngine.UplinkPendingTopic));
                var now = "pending [" + string.Join("; ", queue.Pending.Select(p =>
                    $"arrive {p.PredictedArrivalUt} reply {p.PredictedReplyUt} held {p.PredictedHeldAt} overdue {p.ReplyOverdueUt} expires {p.ExpiresAtUt}")) + "] settled ["
                    + string.Join("; ", queue.Settled.Select(s => s.Outcome + " " + s.Reason)) + "]";
                if (now != last)
                {
                    _out.WriteLine("ut " + tickUt + ": " + now);
                    last = now;
                }
            }
            _out.WriteLine($"ran {undock.HandledCount}, answer {answer}");
        }

        private sealed class UndockUplink : ISitrepUplink
        {
            public const string Command = "undock.test";
            private readonly System.Action _undock;
            private int _handled;

            public UndockUplink(System.Action undock) => _undock = undock;

            public int HandledCount => System.Threading.Volatile.Read(ref _handled);

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "undock-test",
                Name = "undock test uplink",
                Version = "1.0.0",
                Commands = new List<CommandDeclaration>
                {
                    new CommandDeclaration { Command = Command, Delay = DelayRole.Delayed, Subject = ChannelEngine.ConnectivityMetaTopic },
                },
            };

            public void Register(IUplinkHost host) =>
                host.AddCommandHandler<string, string>(Command, args =>
                {
                    _undock();
                    System.Threading.Interlocked.Increment(ref _handled);
                    return "undocked";
                });
        }
    }
}
