using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// What each part draws, across the time its craft spends on rails. The game then
    /// holds the craft only as saved, with no flow for any part, and the delayed view
    /// of a craft flown again covers that time a whole delay later.
    /// </summary>
    public class CraftFlowsOnRailsTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const string VesselA = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string VesselB = "bbbbbbbb-0000-0000-0000-000000000000";
        private const string Topic = VesselPartsViewProvider.PartsTopic;
        private const double Delay = 60.0;
        private const double DrawOfA = -0.03;
        private const double DrawOfB = -0.5;

        private sealed record Tree(string Craft, double? Draw, double ValidAt);

        private static double DrawOf(string craft) => craft == VesselA ? DrawOfA : DrawOfB;

        /// <summary>The saved charge differs from the flown one, so each reading taken on rails is sent and can be looked for.</summary>
        private static KspSnapshot Of(string craft, double ut, bool flown)
        {
            var charge = new Dictionary<string, object?> { ["amount"] = flown ? 150.0 : 140.0, ["maxAmount"] = 200.0 };
            var vessel = new Dictionary<string, object?>
            {
                ["identity"] = new Dictionary<string, object?> { ["id"] = craft, ["name"] = craft },
                ["topology"] = new List<object?>
                {
                    new Dictionary<string, object?>
                    {
                        ["id"] = "1",
                        ["name"] = "probeCore",
                        ["resources"] = new Dictionary<string, object?> { ["ElectricCharge"] = charge },
                    },
                },
            };
            if (flown)
            {
                charge["flow"] = DrawOf(craft);
            }
            else
            {
                vessel[VesselPartsHold.FromSaveKey] = true;
            }
            return new KspSnapshot
            {
                Ut = ut,
                Values = new Dictionary<string, object?> { ["vessel"] = vessel, ["delay"] = flown ? Delay : (double?)null },
            };
        }

        /// <summary>Flies <paramref name="craft"/> while the other is on rails, read as saved on the first second and each 30 after.</summary>
        private static void Fly(ChannelEngine engine, string craft, double from, double to)
        {
            var other = craft == VesselA ? VesselB : VesselA;
            for (var ut = from; ut <= to; ut += 1.0)
            {
                if ((ut - from) % 30 == 0)
                {
                    engine.SetVesselDelay(other, Delay);
                    engine.WriteCraftSnapshot(other, Of(other, ut, flown: false));
                }
                TickAndWaitForOutboxes(engine, ut, Of(craft, ut, flown: true), Timeout);
            }
        }

        private static async Task<List<Tree>> Trees(ChannelEngine engine, TestClient client)
        {
            var trees = new List<Tree>();
            foreach (var frame in await DrainAllStreamDataAsync(engine, client))
            {
                if (frame.Topic != Topic || frame.Payload == null)
                {
                    continue;
                }
                using var json = JsonDocument.Parse(JsonSerializer.Serialize(frame.Payload));
                var flow = json.RootElement.GetProperty("parts")[0].GetProperty("resources").GetProperty("ElectricCharge").GetProperty("flow");
                trees.Add(new Tree(
                    json.RootElement.GetProperty("meta").GetProperty("source").GetString()!.Replace("vessel:", ""),
                    flow.ValueKind == JsonValueKind.Null ? null : flow.GetDouble(),
                    frame.Meta.ValidAt));
            }
            return trees;
        }

        private static async Task With(Func<ChannelEngine, TestClient, Task> run)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new FlowsUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, Topic, Timeout);
                await run(engine, client);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// A flown, B flown for four minutes, A for four, B for 45 s, then A again, so the
        /// view of A runs from its last flight on to the 45 s it was on rails.
        /// </summary>
        [Fact]
        public Task ACraftsFlowsAreShownThroughTheTimeItWasOnRails() => With(async (engine, client) =>
        {
            Fly(engine, VesselA, 1000, 1100);
            Fly(engine, VesselB, 1101, 1340);
            await Trees(engine, client);

            Fly(engine, VesselA, 1341, 1580);
            var firstReturn = (await Trees(engine, client)).Where(t => t.Craft == VesselA).ToList();
            Assert.Contains(firstReturn, t => t.ValidAt is >= 1101 and <= 1340);
            Assert.All(firstReturn, t => Assert.True(t.Draw == DrawOfA, "at " + t.ValidAt + " the draw shown was " + (t.Draw?.ToString() ?? "none")));

            Fly(engine, VesselB, 1581, 1625);
            await Trees(engine, client);
            Fly(engine, VesselA, 1626, 1760);
            var lastReturn = (await Trees(engine, client)).Where(t => t.Craft == VesselA).ToList();
            Assert.Contains(lastReturn, t => t.ValidAt is >= 1581 and <= 1625);
            Assert.All(lastReturn, t => Assert.True(t.Draw == DrawOfA, "at " + t.ValidAt + " the draw shown was " + (t.Draw?.ToString() ?? "none")));
        });

        /// <summary>A save from another game says nothing of what a craft drew in this one, even when its clock is ahead.</summary>
        [Fact]
        public Task ALoadOfAnotherSaveCarriesNoFlowOver() => With(async (engine, client) =>
        {
            Fly(engine, VesselB, 1000, 1100);
            Fly(engine, VesselA, 1101, 1130);
            await Trees(engine, client);

            engine.SetGameState(GamePhase.Loading, "FLIGHT");
            engine.NoteLoadStarted();
            engine.NoteGameLoaded(new DeliverySnapshot(), savedUt: 5000.0, token: "another-save");
            TickAndWaitForOutboxes(engine, 5000.0, new KspSnapshot { Ut = 5000.0, Values = new Dictionary<string, object?> { ["delay"] = null } }, Timeout);
            engine.SetGameState(GamePhase.Ready, "FLIGHT");
            Fly(engine, VesselA, 5001, 5100);
            Fly(engine, VesselB, 5101, 5110);

            var ofB = (await Trees(engine, client)).Where(t => t.Craft == VesselB).ToList();
            Assert.NotEmpty(ofB);
            Assert.All(ofB, t => Assert.Null(t.Draw));
        });

        private sealed class FlowsUplink : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "craft-flows-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Discrete,
                        Topic = Topic,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.Delayed,
                        Recordable = true,
                    },
                },
            };

            public void Register(IUplinkHost host)
            {
                VesselPartsHold.AddTo(host);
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
