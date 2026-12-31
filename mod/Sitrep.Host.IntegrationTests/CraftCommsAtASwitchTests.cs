using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// What <c>vessel.comms</c> says across a switch: the new craft's own last
    /// reading, and nothing at all while the game has not worked out its link,
    /// which is neither a lost signal nor a craft with no radio.
    /// </summary>
    public class CraftCommsAtASwitchTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const string VesselA = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string VesselB = "bbbbbbbb-0000-0000-0000-000000000000";
        private const double Delay = 100.0;
        private const double SwitchUt = 1101.0;

        private sealed record Frame(JsonElement? Payload, double ValidAt, double DeliveredAt)
        {
            public double Strength => Payload!.Value.GetProperty("signalStrength").GetDouble();
            public ControlState Control => (ControlState)Payload!.Value.GetProperty("controlState").GetInt32();
            public string Source => Payload!.Value.GetProperty("meta").GetProperty("source").GetString()!;
        }

        /// <summary>A craft whose link reads <paramref name="strength"/>, or one the game has not worked out yet when there is none.</summary>
        private static KspSnapshot Craft(double ut, string vessel, double? strength, bool active)
        {
            var entry = new Dictionary<string, object?>
            {
                ["identity"] = new Dictionary<string, object?> { ["id"] = vessel, ["name"] = vessel },
            };
            if (strength is { } read)
            {
                entry["comms"] = new Dictionary<string, object?>
                {
                    ["connected"] = read > 0,
                    ["signalStrength"] = read,
                    ["controlState"] = read > 0 ? "Full" : "None",
                };
            }
            else
            {
                entry["commsUnread"] = true;
            }
            return new KspSnapshot
            {
                Ut = ut,
                Values = new Dictionary<string, object?> { ["vessel"] = entry, ["delay"] = active ? Delay : (double?)null },
            };
        }

        /// <summary>
        /// A is flown to the switch with B reporting into its lane, then B is flown,
        /// reading <paramref name="afterSwitch"/> at each second from the switch.
        /// </summary>
        private static async Task<List<Frame>> SwitchToB(double? beforeSwitch, Func<double, double?> afterSwitch)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new CommsUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, VesselViewProvider.CommsTopic, Timeout);
                for (var ut = 1000.0; ut < SwitchUt; ut += 1.0)
                {
                    if (ut == 1000.0 || ut % 30 == 0)
                    {
                        engine.SetVesselDelay(VesselB, Delay);
                        engine.WriteCraftSnapshot(VesselB, Craft(ut, VesselB, beforeSwitch, active: false));
                    }
                    Tick(engine, ut, Craft(ut, VesselA, 0.98, active: true));
                }
                await Frames(engine, client);

                for (var ut = SwitchUt; ut <= SwitchUt + 130.0; ut += 1.0)
                {
                    Tick(engine, ut, Craft(ut, VesselB, afterSwitch(ut - SwitchUt), active: true));
                }
                return await Frames(engine, client);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static void Tick(ChannelEngine engine, double ut, KspSnapshot snapshot) =>
            TickAndWaitForOutboxes(engine, ut, snapshot, Timeout);

        private static async Task<List<Frame>> Frames(ChannelEngine engine, TestClient client) =>
            (await DrainAllStreamDataAsync(engine, client))
            .Where(frame => frame.Topic == VesselViewProvider.CommsTopic)
            .Select(frame => new Frame(
                frame.Payload == null ? null : JsonDocument.Parse(JsonSerializer.Serialize(frame.Payload)).RootElement.Clone(),
                frame.Meta.ValidAt,
                frame.Meta.DeliveredAt))
            .ToList();

        [Fact]
        public async Task ACraftReportedBeforeKeepsItsOwnReadingWhileItsLinkIsNotWorkedOut()
        {
            var frames = await SwitchToB(0.55, second => second < 3 ? null : 0.55);

            Assert.NotEmpty(frames);
            Assert.All(frames, f => Assert.NotNull(f.Payload));
            Assert.All(frames, f => Assert.Contains(VesselB, f.Source));
            Assert.All(frames, f => Assert.Equal(0.55, f.Strength, 6));
        }

        [Fact]
        public async Task TheControlOfTheNewCraftIsThereAtTheSwitch()
        {
            var frames = await SwitchToB(0.55, second => second < 3 ? null : 0.0);

            var first = frames.First();
            Assert.Contains(VesselB, first.Source);
            Assert.Equal(SwitchUt, first.DeliveredAt);
            Assert.InRange(first.ValidAt, 1000.0, SwitchUt - Delay);
            Assert.Equal(ControlState.Full, first.Control);
        }

        [Fact]
        public async Task ACraftNeverReportedIsSaidNothingAboutUntilItsLinkIsWorkedOut()
        {
            var frames = await SwitchToB(null, second => second < 3 ? null : 0.55);

            Assert.NotEmpty(frames);
            Assert.All(frames, f => Assert.NotNull(f.Payload));
            Assert.All(frames, f => Assert.Equal(0.55, f.Strength, 6));
            Assert.Equal(SwitchUt + 3, frames.Min(f => f.ValidAt));
        }

        [Fact]
        public async Task ALossThatOutlastsTheWaitComesThrough()
        {
            var frames = await SwitchToB(0.55, second => second < 3 ? null : 0.0);

            Assert.Contains(frames, f => f.ValidAt == SwitchUt + 3 && f.Strength == 0.0);
        }

        private sealed class CommsUplink : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "craft-comms-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Continuous,
                        Topic = VesselViewProvider.CommsTopic,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.Delayed,
                        Recordable = true,
                    },
                },
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(VesselViewProvider.CommsTopic, VesselViewProvider.BuildCommsWire);
                VesselViewProvider.FollowInLanes((ICraftLaneHost)host, topic => topic == VesselViewProvider.CommsTopic);
                host.SetSignalDelaySource(snapshot => new CommsDelay
                {
                    OneWaySeconds = snapshot != null && snapshot.Values.TryGetValue("delay", out var raw) ? (double?)raw : null,
                    Source = CommsDelaySource.SignalDelay,
                });
            }
        }
    }
}
