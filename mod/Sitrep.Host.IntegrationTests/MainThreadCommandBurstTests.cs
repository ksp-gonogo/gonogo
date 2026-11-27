using System;
using System.Collections.Generic;
using System.Threading;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// Commands that run on the game's main thread, sent many at once, as
    /// Planning asks where every body is. The Courier hands each to the main
    /// thread and goes on, so a burst runs in one pass of the pump and the
    /// telemetry ticks keep flowing while a command waits for the game.
    /// </summary>
    public class MainThreadCommandBurstTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;

        /* What one pass of the game's frame gives the Courier to answer before the next, in real time. */
        private static readonly TimeSpan Frame = TestBudgets.FinalDrain;

        [Fact]
        public void ABurstOfCommandsIsAnsweredWithinTwoPassesOfThePump()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", executeCommandsOnMainThread: true);
            engine.RegisterUplink(new ReadUplink());
            engine.Start();
            try
            {
                const int burst = 32;
                var answered = 0;
                var order = new List<int>();
                for (var i = 0; i < burst; i++)
                {
                    var n = i;
                    engine.DispatchCommand(ReadUplink.Read, n, "vantage-1", r =>
                    {
                        lock (order) order.Add((int)r!);
                        Interlocked.Increment(ref answered);
                    });
                }
                Thread.Sleep(Frame);

                var passes = 0;
                while (Volatile.Read(ref answered) < burst && passes < burst + 4)
                {
                    engine.RunPendingCommands();
                    passes++;
                    Thread.Sleep(Frame);
                }

                Assert.Equal(burst, Volatile.Read(ref answered));
                Assert.True(passes <= 2, "the burst took " + passes + " passes of the pump");
                /* One caller's answers come back in the order it asked. */
                Assert.Equal(System.Linq.Enumerable.Range(0, burst), order);
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public void TicksAreProcessedWhileACommandWaitsForTheMainThread()
        {
            using var engine = new ChannelEngine(
                "ws://127.0.0.1:0",
                executeCommandsOnMainThread: true,
                /* Longer than the tick may take, so a tick held up behind the command fails here. */
                mainThreadCommandTimeoutSeconds: TestBudgets.Op.TotalSeconds * 4);
            engine.RegisterUplink(new ReadUplink());
            engine.Start();
            try
            {
                using var answered = new ManualResetEventSlim(false);
                engine.DispatchCommand(ReadUplink.Read, 7, "vantage-1", _ => answered.Set());
                Thread.Sleep(Frame);

                /* Nothing has pumped the main thread, and the tick is still processed. */
                engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);
                Assert.False(answered.IsSet);

                engine.RunPendingCommands();
                Assert.True(answered.Wait(Timeout));
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public void ACommandThatThrowsOnTheMainThreadIsRefusedAsBefore_AndOneTheGameNeverRunsTimesOut()
        {
            /* Longer than a frame, so the command that throws is run before it is given up on. */
            var givenUpAfter = Frame.TotalSeconds * 2;
            using var engine = new ChannelEngine(
                "ws://127.0.0.1:0",
                executeCommandsOnMainThread: true,
                mainThreadCommandTimeoutSeconds: givenUpAfter);
            engine.RegisterUplink(new ReadUplink());
            engine.Start();
            try
            {
                using var thrown = new ManualResetEventSlim(false);
                FaultCode? thrownCode = null;
                string? thrownReason = null;
                engine.DispatchCommand(ReadUplink.Throws, null, "vantage-1", _ => thrown.Set(),
                    onRefused: (code, reason) =>
                    {
                        thrownCode = code;
                        thrownReason = reason;
                        thrown.Set();
                    });
                Thread.Sleep(Frame);
                engine.RunPendingCommands();
                Assert.True(thrown.Wait(Timeout));
                Assert.Equal(FaultCode.CommandUnavailable, thrownCode);
                Assert.Equal("command \"" + ReadUplink.Throws + "\" failed: its handler threw: " + ReadUplink.Failure, thrownReason);

                using var late = new ManualResetEventSlim(false);
                FaultCode? lateCode = null;
                string? lateReason = null;
                engine.DispatchCommand(ReadUplink.Read, 1, "vantage-1", _ => late.Set(),
                    onRefused: (code, reason) =>
                    {
                        lateCode = code;
                        lateReason = reason;
                        late.Set();
                    });
                Assert.True(late.Wait(Timeout));
                Assert.Equal(FaultCode.MainThreadTimeout, lateCode);
                Assert.Equal("the game's main thread did not run the command within " + givenUpAfter + "s", lateReason);
            }
            finally { engine.Stop(); }
        }

        private sealed class ReadUplink : ISitrepUplink
        {
            public const string UplinkId = "test-main-thread-reads";
            public const string Read = "test.read";
            public const string Throws = "test.readThrows";
            public const string Failure = "no body to place";

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = UplinkId,
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>(),
                Commands = new List<CommandDeclaration>
                {
                    new CommandDeclaration { Command = Read, Delay = DelayRole.TrueNow },
                    new CommandDeclaration { Command = Throws, Delay = DelayRole.TrueNow },
                },
            };

            public void Register(IUplinkHost host)
            {
                host.AddCommandHandler<int, int>(Read, n => n);
                host.AddCommandHandler<object?, string>(Throws, _ => throw new InvalidOperationException(Failure));
            }
        }
    }
}
