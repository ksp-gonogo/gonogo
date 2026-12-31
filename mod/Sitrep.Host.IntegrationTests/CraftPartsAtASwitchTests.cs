using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The part tree at a craft switch, through its real source: the craft
    /// switched to has been sending its parts all along, so a screen is shown the
    /// newest tree its light has brought at once, and a change made inside the
    /// last delay only once that change has crossed.
    /// </summary>
    public class CraftPartsAtASwitchTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const string VesselA = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string VesselB = "bbbbbbbb-0000-0000-0000-000000000000";
        private const string Topic = VesselPartsViewProvider.PartsTopic;
        private const double Delay = 100.0;

        /// <summary>One frame of the part tree: the craft it says it is of, how many parts, and the first part's temperature.</summary>
        private sealed record Tree(string Craft, int Parts, double? Temp, double ValidAt, double DeliveredAt);

        private static KspSnapshot Craft(double ut, string vessel, int parts, double? temp, bool active) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?>
            {
                ["vessel"] = new Dictionary<string, object?>
                {
                    ["identity"] = new Dictionary<string, object?> { ["id"] = vessel, ["name"] = vessel },
                    ["topology"] = Enumerable.Range(1, parts).Select(i => (object?)new Dictionary<string, object?>
                    {
                        ["id"] = i.ToString(),
                        ["name"] = "fuelTank",
                        ["currentTemp"] = temp,
                    }).ToList(),
                },
                ["delay"] = active ? Delay : (double?)null,
            },
        };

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
                var parts = json.RootElement.GetProperty("parts");
                var temp = parts[0].GetProperty("currentTemp");
                trees.Add(new Tree(
                    json.RootElement.GetProperty("meta").GetProperty("source").GetString()!.Replace("vessel:", ""),
                    parts.GetArrayLength(),
                    temp.ValueKind == JsonValueKind.Null ? null : temp.GetDouble(),
                    frame.Meta.ValidAt,
                    frame.Meta.DeliveredAt));
            }
            return trees;
        }

        private static void Other(ChannelEngine engine, double ut, string vessel, int parts, double? temp)
        {
            engine.SetVesselDelay(vessel, Delay);
            engine.WriteCraftSnapshot(vessel, Craft(ut, vessel, parts, temp, active: false));
        }

        private static void Active(ChannelEngine engine, double ut, string vessel, int parts, double? temp) =>
            TickAndWaitForOutboxes(engine, ut, Craft(ut, vessel, parts, temp, active: true), Timeout);

        [Fact]
        public async Task TheNewCraftsPartsAreShownAtTheSwitchAndALaterChangeOnlyOnceItHasCrossed()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new PartsUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, Topic, Timeout);

                // B is on rails, read each 30 s; it drops a part at 1060, well inside the last delay.
                for (var ut = 1000.0; ut <= 1100.0; ut += 1.0)
                {
                    if (ut % 30 == 0 || ut == 1000.0)
                    {
                        Other(engine, ut, VesselB, ut < 1050 ? 3 : 2, null);
                    }
                    Active(engine, ut, VesselA, 5, 290 + 2 * (ut - 1000));
                }
                Assert.All(await Trees(engine, client), t => Assert.Equal(VesselA, t.Craft));

                Active(engine, 1101.0, VesselB, 2, 300);
                var atSwitch = (await Trees(engine, client)).Where(t => t.Craft == VesselB).ToList();
                Assert.True(atSwitch.Count > 0, "the switch showed no parts of the new craft, though its lane held a tree its light had brought");
                Assert.All(atSwitch, t => Assert.Equal(3, t.Parts));
                Assert.All(atSwitch, t => Assert.Null(t.Temp));

                for (var ut = 1102.0; ut <= 1230.0; ut += 1.0)
                {
                    Active(engine, ut, VesselB, 2, 300);
                }
                var after = await Trees(engine, client);
                Assert.All(atSwitch.Concat(after), t => Assert.True(
                    t.DeliveredAt - t.ValidAt >= Delay - 0.01,
                    "the parts at " + t.ValidAt + " reached the screen at " + t.DeliveredAt));
                Assert.All(after, t => Assert.Equal(VesselB, t.Craft));
                // The first reading with the part gone is the one of 1050, and its light lands at 1150.
                var firstWithout = after.First(t => t.Parts == 2);
                Assert.Equal(1050.0, firstWithout.ValidAt);
                Assert.All(after.Where(t => t.DeliveredAt < 1150.0), t => Assert.Equal(3, t.Parts));
                Assert.Contains(after, t => t.Temp == 300 && t.ValidAt == 1101.0);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task PartsAlreadyShownAreKeptThinlyAndForTenMinutes()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new PartsUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, Topic, Timeout);

                // A is flown and watched, warming 2 K a second, so every reading is a new tree.
                for (var ut = 1000.0; ut <= 1200.0; ut += 1.0)
                {
                    Active(engine, ut, VesselA, 5, 2 * ut);
                }
                // Then B, for longer than a part tree is kept; A goes on warming.
                for (var ut = 1201.0; ut <= 2400.0; ut += 1.0)
                {
                    Other(engine, ut, VesselA, 5, 2 * ut);
                    Active(engine, ut, VesselB, 2, 300);
                }
                await Trees(engine, client);

                Active(engine, 2401.0, VesselA, 5, 2 * 2401.0);
                var back = (await Trees(engine, client)).Where(t => t.Craft == VesselA).Select(t => t.ValidAt).Distinct().OrderBy(ut => ut).ToList();

                Assert.True(back.Count > 0, "the switch back showed no parts");
                Assert.True(back[^1] >= 2400.0 - Delay, "the parts shown are of " + back[^1]);
                Assert.True(back[0] >= 2400.0 - Delay - 600.0 - 60.0, "parts from " + back[0] + " were still kept");
                var shown = back.Where(ut => ut < 2400.0 - Delay - 30.0).ToList();
                Assert.InRange(shown.Count, 15, 25);
                for (var i = 1; i < shown.Count; i++)
                {
                    Assert.True(shown[i] - shown[i - 1] >= 30.0, "parts of " + shown[i - 1] + " and " + shown[i] + " were both kept");
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        private sealed class PartsUplink : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "craft-parts-test",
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
                host.AddChannelSource(Topic, new VesselPartsHold().BuildWire);
                foreach (var topic in VesselViewProvider.LaneTopics.Where(t => t == Topic))
                {
                    ((ICraftLaneHost)host).FollowActiveCraft(topic);
                }
                host.SetSignalDelaySource(snapshot => new CommsDelay
                {
                    OneWaySeconds = snapshot != null && snapshot.Values.TryGetValue("delay", out var raw) ? (double?)raw : null,
                    Source = CommsDelaySource.SignalDelay,
                });
            }
        }
    }
}
