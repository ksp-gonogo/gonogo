using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Core.StoreAndForward;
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

        private sealed record Frame(double? DeltaV, double ValidAt, double DeliveredAt, Staleness Staleness);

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
                await Frames(engine, client, topic);

                TickAndWaitForOutboxes(engine, 1101.0, Craft(1101.0, VesselB, 1400.0, active: true), Timeout);
                var atSwitch = await Frames(engine, client, topic);
                for (var ut = 1102.0; ut <= 1230.0; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Craft(ut, VesselB, 1400.0, active: true), Timeout);
                }
                return (atSwitch, await Frames(engine, client, topic));
            }
            finally
            {
                engine.Stop();
            }
        }

        private static async Task<List<Frame>> Frames(ChannelEngine engine, TestClient client, string topic) =>
            (await DrainAllStreamDataAsync(engine, client))
            .Where(frame => frame.Topic == topic)
            .Select(frame => new Frame(DeltaVOf(JsonDocument.Parse(JsonSerializer.Serialize(frame.Payload)).RootElement), frame.Meta.ValidAt, frame.Meta.DeliveredAt, frame.Meta.Staleness))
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

        private const double SwitchUt = 1101.0;
        private const double FiguresUt = 1103.0;

        /// <summary>
        /// A is flown until the switch to B, never flown before, whose first figures the game
        /// finishes two seconds later. They are then stated at every UT in <paramref name="provedAt"/>.
        /// </summary>
        private static async Task<List<Frame>> SwitchToNeverFlownB(
            IEnumerable<double> provedAt,
            Action<ChannelEngine, double>? beforeReading = null,
            Action<ChannelEngine>? beforeStating = null,
            double until = 1230.0)
        {
            const string topic = StageDeltaVViewProvider.SummaryTopic;
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new StageFiguresUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, topic, Timeout);
                for (var ut = 1000.0; ut < SwitchUt; ut += 1.0)
                {
                    if (ut % 10 == 0)
                    {
                        engine.SetVesselDelay(VesselB, Delay);
                        beforeReading?.Invoke(engine, ut);
                        engine.WriteCraftSnapshot(VesselB, Craft(ut, VesselB, null, active: false));
                    }
                    TickAndWaitForOutboxes(engine, ut, Craft(ut, VesselA, OfA, active: true), Timeout);
                }
                await Frames(engine, client, topic);

                for (var ut = SwitchUt; ut < FiguresUt; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Craft(ut, VesselB, null, active: true), Timeout);
                }
                beforeStating?.Invoke(engine);
                foreach (var ut in provedAt)
                {
                    engine.StateProvedReading(VesselB, topic, Craft(ut, VesselB, OfB, active: false));
                }
                for (var ut = FiguresUt; ut <= until; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Craft(ut, VesselB, OfB, active: true), Timeout);
                }
                return await Frames(engine, client, topic);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static IEnumerable<double> EveryReading() =>
            Enumerable.Range(0, 11).Select(i => 1000.0 + 10.0 * i).Concat(new[] { SwitchUt, SwitchUt + 1.0 });

        [Fact]
        public async Task ACraftNeverFlownShowsItsProvedFiguresAsSoonAsTheyAreKnown()
        {
            var frames = await SwitchToNeverFlownB(EveryReading(), until: FiguresUt + 1.0);

            Assert.Contains(frames, f => f.DeltaV == OfB && f.ValidAt == 1000.0);
            Assert.All(frames, f => Assert.True(f.DeliveredAt - f.ValidAt >= Delay - 0.01));
        }

        [Fact]
        public async Task FiguresProvedAfterTheyWereDueSayTheyArrivedWhenTheyWereProved()
        {
            var frames = await SwitchToNeverFlownB(new[] { 1000.0 }, until: FiguresUt + 1.0);

            var late = Assert.Single(frames, f => f.ValidAt == 1000.0);
            Assert.True(late.DeliveredAt >= FiguresUt - 1.0, "said to have arrived at " + late.DeliveredAt);
        }

        [Fact]
        public async Task TheNewestProvedFiguresToHaveArrivedAreCurrentAndTheOlderOnesHistory()
        {
            var frames = await SwitchToNeverFlownB(new[] { 1000.0 }.Concat(EveryReading()), until: FiguresUt + 1.0);

            Assert.Equal(Staleness.Fresh, frames.Last().Staleness);
            Assert.Equal(frames.Max(f => f.ValidAt), frames.Last().ValidAt);
            Assert.All(frames.Where(f => f.Staleness == Staleness.Fresh), f => Assert.Equal(frames.Last().ValidAt, f.ValidAt));
        }

        [Fact]
        public async Task ProvedFiguresLeaveNoBlankWhileTheGameWorkedTheFirstOnesOut()
        {
            var frames = await SwitchToNeverFlownB(EveryReading());

            Assert.All(frames, f => Assert.Equal(OfB, f.DeltaV));
            Assert.Contains(frames, f => f.ValidAt == 1100.0);
            Assert.All(frames, f => Assert.True(f.DeliveredAt - f.ValidAt >= Delay - 0.01));
        }

        [Fact]
        public async Task NothingIsStatedAtAnInstantTheCraftWasNotRead()
        {
            var frames = await SwitchToNeverFlownB(new[] { 1005.0, 1020.0 });

            Assert.DoesNotContain(frames, f => f.ValidAt == 1005.0);
            Assert.Contains(frames, f => f.ValidAt == 1020.0);
        }

        /// <summary>A reading crosses under the delay of the instant it left, not of the instant it was proved.</summary>
        [Fact]
        public async Task AProvedReadingArrivesByTheDelayItWasReadUnder()
        {
            var frames = await SwitchToNeverFlownB(
                new[] { 1040.0, 1060.0 },
                (engine, ut) => engine.SetVesselDelay(VesselB, ut < 1050.0 ? 160.0 : Delay));

            Assert.Equal(1200.0, Assert.Single(frames, f => f.ValidAt == 1040.0).DeliveredAt, 3);
            Assert.Equal(1160.0, Assert.Single(frames, f => f.ValidAt == 1060.0).DeliveredAt, 3);
        }

        [Fact]
        public async Task NothingIsStatedAtAnInstantTheCraftWasOutOfContact()
        {
            var frames = await SwitchToNeverFlownB(
                new[] { 1040.0, 1060.0 },
                (engine, ut) => engine.SetVesselConnectivity(VesselB, ut != 1040.0));

            Assert.DoesNotContain(frames, f => f.ValidAt == 1040.0);
            Assert.Contains(frames, f => f.ValidAt == 1060.0);
        }

        /// <summary>Loading any save starts the picture again, the run's own as much as another.</summary>
        [Theory]
        [InlineData("another-save")]
        [InlineData("own-save")]
        public async Task NothingIsStatedFromBeforeASaveWasLoaded(string loaded)
        {
            var frames = await SwitchToNeverFlownB(EveryReading(), beforeStating: engine =>
            {
                engine.NoteSaved(new DeliverySnapshot(), null, 1102.0, token: "own-save");
                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                engine.NoteLoadStarted();
                engine.NoteGameLoaded(new DeliverySnapshot(), savedUt: 1102.0, token: loaded);
                TickAndWaitForOutboxes(engine, 1102.0, new KspSnapshot { Ut = 1102.0, Values = new Dictionary<string, object?> { ["delay"] = null } }, Timeout);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                TickAndWaitForOutboxes(engine, 1102.5, Craft(1102.5, VesselB, null, active: true), Timeout);
            });

            /* The run's own save still holds what was read before it, so a reading already on its way arrives, but no figures are stated for then. */
            Assert.DoesNotContain(frames, f => f.ValidAt < 1102.0 && (loaded == "another-save" || f.DeltaV != null));
            Assert.All(frames, f => Assert.True(f.DeliveredAt - f.ValidAt >= Delay - 0.01, f.ValidAt + " at " + f.DeliveredAt));
            Assert.Contains(frames, f => f.ValidAt >= FiguresUt);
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
