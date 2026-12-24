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
    /// What a craft's stage delta-v shows at a switch to it: the figures its light has
    /// brought, at once, and no figure from the instant they stopped being true.
    /// </summary>
    public class CraftStageFiguresAtASwitchTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const string VesselA = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string VesselB = "bbbbbbbb-0000-0000-0000-000000000000";
        private const double Delay = 100.0;
        private const double OfA = 5000.0;
        private const double OfB = 1500.0;

        private sealed record Frame(double? DeltaV, double ValidAt, double DeliveredAt);

        private static KspSnapshot Craft(double ut, string vessel, double? deltaV, bool active) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?>
            {
                ["vessel"] = new Dictionary<string, object?>
                {
                    ["identity"] = new Dictionary<string, object?> { ["id"] = vessel, ["name"] = vessel },
                    ["deltaV"] = deltaV == null ? null : new Dictionary<string, object?>
                    {
                        ["stages"] = new List<object?> { new Dictionary<string, object?> { ["stage"] = 0, ["dvVac"] = deltaV } },
                        ["summary"] = new Dictionary<string, object?> { ["stageCount"] = 1, ["totalDvVac"] = deltaV },
                    },
                },
                ["delay"] = active ? Delay : (double?)null,
            },
        };

        /// <summary>A is flown until the switch to B at 1101. B reports <paramref name="ofB"/> until then and 1400 m/s once flown.</summary>
        private static async Task<(List<Frame> AtSwitch, List<Frame> After)> SwitchToB(string topic, Func<double, double?> ofB)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new StageFiguresUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, topic, Timeout);
                for (var ut = 1000.0; ut <= 1100.0; ut += 1.0)
                {
                    if (ut % 10 == 0)
                    {
                        engine.SetVesselDelay(VesselB, Delay);
                        engine.WriteCraftSnapshot(VesselB, Craft(ut, VesselB, ofB(ut), active: false));
                    }
                    TickAndWaitForOutboxes(engine, ut, Craft(ut, VesselA, OfA, active: true), Timeout);
                }
                await Frames(client, topic);

                TickAndWaitForOutboxes(engine, 1101.0, Craft(1101.0, VesselB, 1400.0, active: true), Timeout);
                var atSwitch = await Frames(client, topic);
                for (var ut = 1102.0; ut <= 1230.0; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Craft(ut, VesselB, 1400.0, active: true), Timeout);
                }
                return (atSwitch, await Frames(client, topic));
            }
            finally
            {
                engine.Stop();
            }
        }

        private static async Task<List<Frame>> Frames(TestClient client, string topic) =>
            (await DrainAllStreamDataAsync(client, TestBudgets.Quiet))
            .Where(frame => frame.Topic == topic)
            .Select(frame => new Frame(DeltaVOf(JsonDocument.Parse(JsonSerializer.Serialize(frame.Payload)).RootElement), frame.Meta.ValidAt, frame.Meta.DeliveredAt))
            .ToList();

        private static double? DeltaVOf(JsonElement payload) => payload.ValueKind switch
        {
            JsonValueKind.Array => payload[0].GetProperty("dvVac").GetDouble(),
            JsonValueKind.Object => payload.GetProperty("totalDvVac").GetDouble(),
            _ => null,
        };

        [Theory]
        [InlineData(StageDeltaVViewProvider.StagesTopic)]
        [InlineData(StageDeltaVViewProvider.SummaryTopic)]
        public async Task ACraftFlownBeforeShowsItsFiguresAtTheSwitch(string topic)
        {
            var (atSwitch, after) = await SwitchToB(topic, _ => OfB);

            Assert.NotEmpty(atSwitch);
            Assert.All(atSwitch, f => Assert.Equal(OfB, f.DeltaV));
            Assert.All(atSwitch.Concat(after), f => Assert.True(f.DeliveredAt - f.ValidAt >= Delay - 0.01));
            Assert.Equal(1101.0, after.First(f => f.DeltaV == 1400.0).ValidAt);
        }

        [Theory]
        [InlineData(StageDeltaVViewProvider.StagesTopic)]
        [InlineData(StageDeltaVViewProvider.SummaryTopic)]
        public async Task FiguresThatStoppedBeingTrueAreWithdrawnFromThatInstant(string topic)
        {
            var (atSwitch, after) = await SwitchToB(topic, ut => ut < 1050 ? OfB : (double?)null);

            Assert.NotEmpty(atSwitch);
            Assert.All(atSwitch, f => Assert.Equal(OfB, f.DeltaV));
            Assert.Equal(1050.0, after.First(f => f.DeltaV != OfB).ValidAt);
            Assert.Null(after.First(f => f.DeltaV != OfB).DeltaV);
            Assert.Equal(1101.0, after.First(f => f.DeltaV == 1400.0).ValidAt);
        }

        [Fact]
        public async Task ACraftNeverFlownIsNotSaidToHaveNoFigures()
        {
            var (atSwitch, after) = await SwitchToB(StageDeltaVViewProvider.SummaryTopic, _ => null);

            Assert.Empty(atSwitch);
            Assert.All(after, f => Assert.Equal(1400.0, f.DeltaV));
        }

        private sealed class StageFiguresUplink : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "craft-stage-figures-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    Declared(StageDeltaVViewProvider.StagesTopic),
                    Declared(StageDeltaVViewProvider.SummaryTopic),
                },
            };

            private static ChannelDeclaration Declared(string topic) => new ChannelDeclaration
            {
                Kind = SampleKind.Continuous,
                Topic = topic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
                Recordable = true,
                AbsenceIsData = true,
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(StageDeltaVViewProvider.StagesTopic, StageDeltaVViewProvider.BuildStages);
                host.AddChannelSource(StageDeltaVViewProvider.SummaryTopic, StageDeltaVViewProvider.BuildSummary);
                VesselViewProvider.FollowInLanes((ICraftLaneHost)host, topic => topic.StartsWith("dv.", StringComparison.Ordinal));
                host.SetSignalDelaySource(snapshot => new CommsDelay
                {
                    OneWaySeconds = snapshot != null && snapshot.Values.TryGetValue("delay", out var raw) ? (double?)raw : null,
                    Source = CommsDelaySource.SignalDelay,
                });
            }
        }
    }
}
