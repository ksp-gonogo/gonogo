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
    /// What a craft's controls, holds and planned burns show at a switch to it: the newest its
    /// light has brought, at once, and a change made inside the last delay only
    /// once that change has crossed.
    /// </summary>
    public class CraftControlAndInventoryAtASwitchTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const string VesselA = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string VesselB = "bbbbbbbb-0000-0000-0000-000000000000";
        private const double Delay = 100.0;

        private sealed record Frame(JsonElement Payload, double ValidAt, double DeliveredAt);

        private static object? Burn(string id, double burnUt) => new Dictionary<string, object?>
        {
            ["id"] = id,
            ["ut"] = burnUt,
            ["dvPrograde"] = 40.0,
            ["dvTotal"] = 40.0,
            ["frame"] = "RadialNormalPrograde",
            ["patches"] = new List<object?>(),
        };

        /// <summary>A craft with its gear up has a second burn planned; one whose planner cannot be read says so.</summary>
        private static void AddPlan(Dictionary<string, object?> vessel, bool gear, bool planRead)
        {
            if (!planRead)
            {
                vessel["maneuverPlanUnread"] = true;
                return;
            }
            vessel["maneuverPlanner"] = "stock-patched-conic";
            vessel["maneuverNodes"] = gear
                ? new List<object?> { Burn("first", 5000.0) }
                : new List<object?> { Burn("first", 5000.0), Burn("second", 6000.0) };
        }

        private static KspSnapshot Craft(double ut, string vessel, bool gear, int kits, bool active, bool planRead = true)
        {
            var snapshot = WithoutPlan(ut, vessel, gear, kits, active);
            AddPlan((Dictionary<string, object?>)snapshot.Values["vessel"]!, gear, planRead);
            return snapshot;
        }

        private static KspSnapshot WithoutPlan(double ut, string vessel, bool gear, int kits, bool active)
        {
            var control = new Dictionary<string, object?> { ["gear"] = gear, ["sas"] = true };
            if (active)
            {
                control["speedMode"] = "Orbit";
                control["precisionControl"] = false;
            }
            return new KspSnapshot
            {
                Ut = ut,
                Values = new Dictionary<string, object?>
                {
                    ["vessel"] = new Dictionary<string, object?>
                    {
                        ["identity"] = new Dictionary<string, object?> { ["id"] = vessel, ["name"] = vessel },
                        ["control"] = control,
                        ["inventories"] = new Dictionary<string, object?>
                        {
                            ["stores"] = new List<object?>
                            {
                                new Dictionary<string, object?>
                                {
                                    ["partId"] = "1",
                                    ["partName"] = "Hold of " + vessel,
                                    ["carrying"] = new List<object?>
                                    {
                                        new Dictionary<string, object?> { ["name"] = "evaRepairKit", ["quantity"] = kits },
                                    },
                                },
                            },
                        },
                    },
                    ["delay"] = active ? Delay : (double?)null,
                },
            };
        }

        /// <summary>B retracts its gear and uses a repair kit at 1050, half a delay before the switch to it at 1101.</summary>
        private static async Task<(List<Frame> AtSwitch, List<Frame> After)> SwitchToB(string topic, bool planRead = true)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new OneTopicUplink(topic));
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, topic, Timeout);
                for (var ut = 1000.0; ut <= 1100.0; ut += 1.0)
                {
                    if (ut == 1000.0 || ut % 30 == 0)
                    {
                        engine.SetVesselDelay(VesselB, Delay);
                        engine.WriteCraftSnapshot(VesselB, Craft(ut, VesselB, gear: ut < 1050, kits: ut < 1050 ? 3 : 2, active: false, planRead: planRead));
                    }
                    Active(engine, ut, Craft(ut, VesselA, gear: false, kits: 9, active: true));
                }
                await Frames(engine, client, topic);

                Active(engine, 1101.0, Craft(1101.0, VesselB, gear: false, kits: 2, active: true));
                var atSwitch = await Frames(engine, client, topic);
                for (var ut = 1102.0; ut <= 1230.0; ut += 1.0)
                {
                    Active(engine, ut, Craft(ut, VesselB, gear: false, kits: 2, active: true));
                }
                return (atSwitch, await Frames(engine, client, topic));
            }
            finally
            {
                engine.Stop();
            }
        }

        private static void Active(ChannelEngine engine, double ut, KspSnapshot snapshot) =>
            TickAndWaitForOutboxes(engine, ut, snapshot, Timeout);

        private static async Task<List<Frame>> Frames(ChannelEngine engine, TestClient client, string topic) =>
            (await DrainAllStreamDataAsync(engine, client))
            .Where(frame => frame.Topic == topic && frame.Payload != null)
            .Select(frame => new Frame(JsonDocument.Parse(JsonSerializer.Serialize(frame.Payload)).RootElement.Clone(), frame.Meta.ValidAt, frame.Meta.DeliveredAt))
            .ToList();

        [Fact]
        public async Task TheNewCraftsControlsAreShownAtTheSwitchAsItsLightHasBroughtThem()
        {
            var (atSwitch, after) = await SwitchToB(VesselViewProvider.ControlTopic);

            Assert.NotEmpty(atSwitch);
            Assert.All(atSwitch, f => Assert.Contains(VesselB, f.Payload.GetProperty("meta").GetProperty("source").GetString()));
            Assert.All(atSwitch, f => Assert.True(f.Payload.GetProperty("gear").GetBoolean()));
            Assert.All(atSwitch, f => Assert.Equal(JsonValueKind.Null, f.Payload.GetProperty("precisionControl").ValueKind));
            Assert.All(atSwitch.Concat(after), f => Assert.True(f.DeliveredAt - f.ValidAt >= Delay - 0.01));
            Assert.Equal(1050.0, after.First(f => !f.Payload.GetProperty("gear").GetBoolean()).ValidAt);
        }

        [Fact]
        public async Task TheNewCraftsHoldsAreShownAtTheSwitchAsItsLightHasBroughtThem()
        {
            var (atSwitch, after) = await SwitchToB(VesselViewProvider.InventoryTopic);

            static JsonElement Store(Frame f) => f.Payload.GetProperty("stores")[0];
            static int Kits(Frame f) => Store(f).GetProperty("items")[0].GetProperty("quantity").GetInt32();

            Assert.NotEmpty(atSwitch);
            Assert.All(atSwitch, f => Assert.Equal("Hold of " + VesselB, Store(f).GetProperty("partName").GetString()));
            Assert.All(atSwitch, f => Assert.Equal(3, Kits(f)));
            Assert.All(atSwitch.Concat(after), f => Assert.True(f.DeliveredAt - f.ValidAt >= Delay - 0.01));
            Assert.Equal(1050.0, after.First(f => Kits(f) == 2).ValidAt);
        }

        [Fact]
        public async Task TheNewCraftsPlannedBurnsAreShownAtTheSwitchAsItsLightHasBroughtThem()
        {
            var (atSwitch, after) = await SwitchToB(VesselViewProvider.ManeuverTopic);

            static string?[] Burns(Frame f) => f.Payload.GetProperty("nodes").EnumerateArray().Select(n => n.GetProperty("id").GetString()).ToArray();

            Assert.NotEmpty(atSwitch);
            Assert.All(atSwitch, f => Assert.Contains(VesselB, f.Payload.GetProperty("meta").GetProperty("source").GetString()));
            Assert.All(atSwitch, f => Assert.Equal(new[] { "first" }, Burns(f)));
            Assert.All(atSwitch.Concat(after), f => Assert.True(f.DeliveredAt - f.ValidAt >= Delay - 0.01));
            Assert.Equal(1050.0, after.First(f => Burns(f).Length == 2).ValidAt);
        }

        [Fact]
        public async Task ACraftWhosePlanCannotBeReadIsNeverSaidToHaveNoPlanner()
        {
            var (atSwitch, after) = await SwitchToB(VesselViewProvider.ManeuverTopic, planRead: false);

            Assert.Empty(atSwitch);
            Assert.NotEmpty(after);
            Assert.All(after, f => Assert.Equal("stock-patched-conic", f.Payload.GetProperty("planner").GetString()));
        }

        private sealed class OneTopicUplink : ISitrepUplink
        {
            private readonly string _topic;

            public OneTopicUplink(string topic)
            {
                _topic = topic;
                Manifest = new UplinkManifest
                {
                    Id = "craft-one-topic-test",
                    Version = "1.0.0",
                    Channels = new List<ChannelDeclaration>
                    {
                        new ChannelDeclaration
                        {
                            Kind = SampleKind.Discrete,
                            Topic = topic,
                            Delivery = Delivery.LossyLatest,
                            Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                            Delay = DelayRole.Delayed,
                            Recordable = true,
                        },
                    },
                };
            }

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; }

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(_topic, _topic switch
                {
                    VesselViewProvider.ControlTopic => VesselViewProvider.BuildControlWire,
                    VesselViewProvider.ManeuverTopic => VesselViewProvider.BuildManeuverWire,
                    _ => VesselViewProvider.BuildInventoryWire,
                });
                foreach (var topic in VesselViewProvider.LaneTopics.Where(t => t == _topic))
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
