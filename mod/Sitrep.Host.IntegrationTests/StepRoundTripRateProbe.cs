using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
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
    /// Measures how many step round trips a second a screen gets from an
    /// Uplink that steps a simulation of its own, over a real socket, against
    /// a game modelled as a main thread that runs 25 frames a second: with
    /// both opt-ins off, the path every other command and channel takes, and
    /// with both on. A round trip is one command sent, its reply received and
    /// the answer its Uplink's own thread published received.
    ///
    /// <para>It measures and asserts only that the opted-in path is not the
    /// slower one. It runs when <c>SITREP_MEASURE_ROUNDTRIPS</c> names a file
    /// to write the figures to, and does nothing otherwise.</para>
    /// </summary>
    public class StepRoundTripRateProbe
    {
        private const double FramesPerSecond = 25.0;
        private const double MeasuredSeconds = 5;
        /// <summary>How long each case is measured for: a measurement window, not a deadline.</summary>
        private static TimeSpan Measured => TimeSpan.FromSeconds(MeasuredSeconds);

        [Fact]
        public void RoundTripsASecondWithAndWithoutTheOptIns()
        {
            var output = Environment.GetEnvironmentVariable("SITREP_MEASURE_ROUNDTRIPS");
            if (string.IsNullOrEmpty(output))
            {
                return;
            }

            var lines = new List<string>
            {
                "step round trips a second, headless host, real socket, main thread modelled at " + FramesPerSecond + " frames a second, "
                + Measured.TotalSeconds + " s each, load " + File.ReadAllText("/proc/loadavg").Trim(),
            };
            var rates = new Dictionary<string, double>();
            foreach (var optedIn in new[] { false, true })
            {
                foreach (var clients in new[] { 1, 32 })
                {
                    var (trips, p50, p95, reply50, answer50) = Measure(optedIn, clients);
                    var rate = trips / Measured.TotalSeconds;
                    rates[optedIn + ":" + clients] = rate;
                    lines.Add((optedIn ? "opted in " : "today    ") + " clients " + clients.ToString().PadLeft(2)
                        + "  total " + rate.ToString("F1", CultureInfo.InvariantCulture).PadLeft(8) + " /s"
                        + "  per client " + (rate / clients).ToString("F1", CultureInfo.InvariantCulture).PadLeft(8) + " /s"
                        + "  round trip p50 " + p50.ToString("F2", CultureInfo.InvariantCulture) + " ms p95 " + p95.ToString("F2", CultureInfo.InvariantCulture) + " ms"
                        + "  reply p50 " + reply50.ToString("F2", CultureInfo.InvariantCulture) + " ms  published answer p50 " + answer50.ToString("F2", CultureInfo.InvariantCulture) + " ms");
                }
            }
            File.WriteAllLines(output, lines);

            Assert.True(rates["True:1"] > rates["False:1"], string.Join("\n", lines));
            Assert.True(rates["True:32"] > rates["False:32"], string.Join("\n", lines));
        }

        private static (int Trips, double P50Ms, double P95Ms, double ReplyP50Ms, double AnswerP50Ms) Measure(bool optedIn, int clients)
        {
            var uplink = new StepUplink(optedIn);
            using var engine = new ChannelEngine("ws://127.0.0.1:0", executeCommandsOnMainThread: true);
            engine.RegisterUplink(uplink);
            engine.Start();
            engine.SetGameState(GamePhase.Ready, "FLIGHT");
            var stop = false;
            var game = new Thread(() =>
            {
                var clock = Stopwatch.StartNew();
                var frame = 0L;
                var ut = 1000.0;
                while (!Volatile.Read(ref stop))
                {
                    engine.RunPendingCommands();
                    engine.NoteGameUt(ut);
                    engine.AdvanceDue(ut);
                    if (frame % (long)FramesPerSecond == 0)
                    {
                        engine.Tick(ut, new KspSnapshot { Ut = ut });
                    }
                    frame++;
                    ut += 1.0 / FramesPerSecond;
                    var next = TimeSpan.FromSeconds(frame / FramesPerSecond);
                    var wait = next - clock.Elapsed;
                    if (wait > TimeSpan.Zero)
                    {
                        Thread.Sleep(wait);
                    }
                }
            }) { IsBackground = true, Name = "probe-game-main-thread" };
            game.Start();
            try
            {
                var times = new List<double>[clients];
                var replies = new List<double>();
                var answers = new List<double>();
                using var ready = new CountdownEvent(clients);
                using var go = new ManualResetEventSlim(false);
                var threads = new Thread[clients];
                var failures = new List<Exception>();
                for (var n = 0; n < clients; n++)
                {
                    var session = n;
                    times[session] = new List<double>();
                    threads[session] = new Thread(() =>
                    {
                        try
                        {
                            RunClient(engine.BoundPort, session, ready, go, times[session], replies, answers).GetAwaiter().GetResult();
                        }
                        catch (Exception ex)
                        {
                            lock (failures) failures.Add(ex);
                            if (!ready.IsSet)
                            {
                                ready.Signal();
                            }
                        }
                    }) { IsBackground = true, Name = "probe-client-" + session };
                    threads[session].Start();
                }
                Assert.True(ready.Wait(TestBudgets.Op), "the clients did not connect");
                go.Set();
                foreach (var thread in threads)
                {
                    Assert.True(thread.Join(Measured + TestBudgets.Op), "a client did not finish");
                }
                Assert.Empty(failures);

                var all = times.SelectMany(t => t).OrderBy(t => t).ToList();
                replies.Sort();
                answers.Sort();
                return (all.Count, all[all.Count / 2], all[(int)(all.Count * 0.95)], replies[replies.Count / 2], answers[answers.Count / 2]);
            }
            finally
            {
                Volatile.Write(ref stop, true);
                game.Join();
                engine.Stop();
                uplink.Stop();
            }
        }

        private static async Task RunClient(int port, int session, CountdownEvent ready, ManualResetEventSlim go, List<double> times, List<double> replies, List<double> answers)
        {
            await using var client = await TestClient.ConnectAsync(port, TestBudgets.Op);
            var topic = StepUplink.AnswerPrefix + session;
            await SubscribeAsync(client, topic, TestBudgets.Op);
            ready.Signal();
            go.Wait();

            var run = Stopwatch.StartNew();
            for (var i = 0; run.Elapsed < Measured; i++)
            {
                var id = session + ":" + i;
                var sent = Stopwatch.GetTimestamp();
                await client.SendAsync(EnvelopeCodec.WriteCommandRequest(new CommandRequest<object?>
                {
                    Type = "command-request",
                    RequestId = id,
                    Command = StepUplink.Step,
                    Args = id,
                    SentAt = 0.0,
                }));
                var replied = false;
                var answered = false;
                while (!replied || !answered)
                {
                    var message = EnvelopeCodec.ParseServerMessage(await client.ReceiveAsync(TestBudgets.Op));
                    if (message is ErrorMsg error)
                    {
                        throw new InvalidOperationException("step " + id + " was refused: " + error.Message);
                    }
                    if (message is CommandResponse<object?> response && response.RequestId == id)
                    {
                        replied = true;
                        lock (replies) replies.Add((Stopwatch.GetTimestamp() - sent) * 1000.0 / Stopwatch.Frequency);
                        continue;
                    }
                    if (message is StreamData<object?> data && data.Topic == topic && (string?)data.Payload == id)
                    {
                        answered = true;
                        lock (answers) answers.Add((Stopwatch.GetTimestamp() - sent) * 1000.0 / Stopwatch.Frequency);
                    }
                }
                times.Add((Stopwatch.GetTimestamp() - sent) * 1000.0 / Stopwatch.Frequency);
            }
        }

        /// <summary>
        /// Steps nothing, in the shape of an Uplink that steps a simulation of
        /// its own: the handler takes a lock, queues the step and pulses the
        /// Uplink's own thread, which publishes the answer on the session's
        /// topic.
        /// </summary>
        private sealed class StepUplink : ISitrepUplink
        {
            public const string Step = "probe.sim.step";
            public const string AnswerPrefix = "probe.sim.answer.";

            private readonly bool _optedIn;
            private readonly object _gate = new object();
            private readonly Queue<string> _steps = new Queue<string>();
            private readonly Thread _thread;
            private IDynamicChannelSource? _answers;
            private IUplinkHost? _host;
            private bool _stopping;

            public StepUplink(bool optedIn)
            {
                _optedIn = optedIn;
                _thread = new Thread(Simulate) { IsBackground = true, Name = "probe-sim" };
            }

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest => new UplinkManifest
            {
                Id = "probe-sim",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>(),
                Commands = new List<CommandDeclaration>
                {
                    new CommandDeclaration { Command = Step, Delay = DelayRole.TrueNow, OffMainThread = _optedIn },
                },
            };

            public void Register(IUplinkHost host)
            {
                _host = host;
                _answers = host.RegisterDynamicNamespace(AnswerPrefix, new ChannelDeclaration
                {
                    Kind = SampleKind.Event,
                    Delivery = Delivery.ReliableOrdered,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                    Requires = Requirement.None,
                    SentAtOnce = _optedIn,
                });
                host.AddCommandHandler<string, bool>(Step, id =>
                {
                    lock (_gate)
                    {
                        _steps.Enqueue(id);
                        Monitor.Pulse(_gate);
                    }
                    return true;
                });
                _thread.Start();
            }

            public void Stop()
            {
                lock (_gate)
                {
                    _stopping = true;
                    Monitor.PulseAll(_gate);
                }
                _thread.Join();
            }

            private void Simulate()
            {
                while (true)
                {
                    string id;
                    lock (_gate)
                    {
                        while (_steps.Count == 0 && !_stopping)
                        {
                            Monitor.Wait(_gate);
                        }
                        if (_stopping)
                        {
                            return;
                        }
                        id = _steps.Dequeue();
                    }
                    var session = id.Substring(0, id.IndexOf(':'));
                    _answers!.Publisher(session).Publish(id, _host!.NowUt());
                }
            }
        }
    }
}
