using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using Sitrep.Contract;
using Sitrep.Host.CommandCentres;
using Sitrep.Host.Commcast;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// Commcast's commands in an engine that runs commands on the game's main
    /// thread, as the game's own engine does. Sending a message writes the
    /// engine's uplink queue, which every sampled source reads on the Courier
    /// thread, so the handler has to run there too.
    /// </summary>
    public class CommcastCommandThreadTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;

        private const string A = "ground:a";
        private const string B = "ground:b";
        private const string C = "ground:c";

        [Fact]
        public void AMessageIsSentWithoutWaitingForTheGamesMainThread()
        {
            using var engine = NewEngine(out _);
            engine.Start();
            try
            {
                engine.TickAndWait(0, null, Timeout);
                using var opened = new ManualResetEventSlim(false);
                engine.DispatchCommand(CommcastUplink.OpenCommand, Open("g1", B, C), A, _ => opened.Set());

                /* Nothing pumps the main thread here. */
                Assert.True(opened.Wait(Timeout), "the command waited for the game's main thread");
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public void SendingMessagesNeverChangesTheUplinkQueueUnderASourceReadingIt()
        {
            using var engine = NewEngine(out var reader);
            engine.Start();
            try
            {
                engine.TickAndWait(0, null, Timeout);
                using var opened = new ManualResetEventSlim(false);
                engine.DispatchCommand(CommcastUplink.OpenCommand, Open("g1", B, C), A, _ => opened.Set());
                PumpUntil(engine, opened);

                const int messages = 300;
                var answered = 0;
                for (var i = 0; i < messages; i++)
                {
                    engine.DispatchCommand(CommcastUplink.SendCommand, Send("m" + i, "g1", "hello"), A, _ => Interlocked.Increment(ref answered));
                }
                /* Until the Courier has taken every dispatch off its queue: answered, or handed to a main thread nothing pumps yet. */
                var taken = DateTime.UtcNow + TestBudgets.FinalDrain;
                while (Volatile.Read(ref answered) < messages && DateTime.UtcNow < taken)
                {
                    Thread.Sleep(1);
                }

                reader.Reading = true;
                engine.Tick(1.0, null);
                Assert.True(reader.Started.Wait(Timeout), "the reading source never ran");
                var deadline = DateTime.UtcNow + Timeout;
                while (Volatile.Read(ref answered) < messages && reader.Thrown == null && DateTime.UtcNow < deadline)
                {
                    engine.RunPendingCommands();
                    Thread.Yield();
                }
                reader.Reading = false;
                var pumped = DateTime.UtcNow + Timeout;
                while (Volatile.Read(ref answered) < messages && DateTime.UtcNow < pumped)
                {
                    engine.RunPendingCommands();
                    Thread.Sleep(1);
                }

                Assert.Null(reader.Thrown);
                Assert.Equal(messages, Volatile.Read(ref answered));
            }
            finally
            {
                reader.Reading = false;
                engine.Stop();
            }
        }

        private static ChannelEngine NewEngine(out ReaderUplink reader)
        {
            var engine = new ChannelEngine(
                "ws://127.0.0.1:0",
                executeCommandsOnMainThread: true,
                /* Longer than either test runs, so no command is given up on. */
                mainThreadCommandTimeoutSeconds: TestBudgets.Op.TotalSeconds * 4);
            foreach (var id in new[] { A, B, C })
            {
                engine.RegisterCommandCentreSource(new StaticSource(id));
            }
            engine.RegisterUplink(new RoutesUplink());
            engine.RegisterUplink(new CommcastUplink());
            reader = new ReaderUplink();
            engine.RegisterUplink(reader);
            return engine;
        }

        private static void PumpUntil(ChannelEngine engine, ManualResetEventSlim done)
        {
            var deadline = DateTime.UtcNow + Timeout;
            while (!done.IsSet && DateTime.UtcNow < deadline)
            {
                engine.RunPendingCommands();
                Thread.Sleep(1);
            }
            Assert.True(done.IsSet, "the command was never answered");
        }

        private static Dictionary<string, object?> Open(string groupId, params string[] members) => new()
        {
            ["groupId"] = groupId,
            ["members"] = members.Cast<object?>().ToList(),
        };

        private static Dictionary<string, object?> Send(string id, string groupId, string body) => new()
        {
            ["id"] = id,
            ["groupId"] = groupId,
            ["body"] = body,
        };

        /// <summary>A sampled source that reads which centres have a command out, over and over while <see cref="Reading"/>, as the contact plan does once a pass.</summary>
        private sealed class ReaderUplink : ISitrepUplink
        {
            public volatile bool Reading;
            public volatile Exception? Thrown;
            public ManualResetEventSlim Started { get; } = new ManualResetEventSlim(false);

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest { Id = "test-reader", Version = "1.0.0" };

            public void Register(IUplinkHost host)
            {
                var craft = (ChannelEngine)host;
                host.AddSampledSource(_ => null, _ =>
                {
                    if (!Reading)
                    {
                        return;
                    }
                    Started.Set();
                    try
                    {
                        while (Reading)
                        {
                            craft.PlanningCentres();
                        }
                    }
                    catch (Exception ex)
                    {
                        Thrown = ex;
                        throw;
                    }
                });
            }
        }

        private sealed class RoutesUplink : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest { Id = "test-routes", Version = "1.0.0" };

            public void Register(IUplinkHost host)
            {
                host.AddSampledSource(_ => null, _ =>
                {
                    var routes = new Dictionary<string, IReadOnlyCollection<string>>();
                    foreach (var from in new[] { A, B, C })
                    {
                        foreach (var to in new[] { A, B, C })
                        {
                            host.SetCentreDelay(from, to, from == to ? 0 : 5);
                        }
                        routes[from] = new List<string> { A, B, C };
                    }
                    ((ICentreRouteWriter)host).SetCentreRoutes(routes);
                });
            }
        }

        private sealed class StaticSource : ICommandCentreSource
        {
            private readonly ICommandCentre _centre;

            public StaticSource(string id) => _centre = new Centre(id);

            public string ProviderId => "static-test";

            public IEnumerable<ICommandCentre> Enumerate()
            {
                yield return _centre;
            }

            private sealed class Centre : ICommandCentre
            {
                public Centre(string id) => Id = id;

                public string Id { get; }
                public string DisplayName => Id;
                public CommandCentreKind Kind => CommandCentreKind.GroundStation;
                public int? BodyIndex => null;
                public double? Latitude => null;
                public double? Longitude => null;
                public bool IsActiveNow() => true;
            }
        }
    }
}
