using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The topics that describe the active craft and do not name it in their
    /// payload. A screen shows one after a switch only once a reading made at or
    /// after the switch has arrived, so each has to be sent again for the new
    /// craft even when its value equals the old craft's, rather than at the next
    /// keyframe up to 30 s of game time later.
    /// </summary>
    public class EqualFiguresAtACraftSwitchTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private static readonly TimeSpan Quiet = TestBudgets.Quiet;
        private const string VesselA = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string VesselB = "bbbbbbbb-0000-0000-0000-000000000000";
        private const double FirstTick = 1000.0;
        private const double SwitchUt = 1020.0;

        /*
         * The declarations live in Gonogo.KSP, which needs the game's own
         * assemblies, so the topics it publishes itself are spelled out here.
         */
        private const string Connectivity = "comms.connectivity";
        private const string Control = "comms.control";
        private const string Drills = "isru.drills";
        private const string Converters = "isru.converters";
        private const string GameWindows = "vessel.gameWindows";

        /// <summary>Every topic mapped from the tick's snapshot, with the mapper the mod registers for it.</summary>
        private static readonly Dictionary<string, Func<KspSnapshot?, object?>> Mapped = new Dictionary<string, Func<KspSnapshot?, object?>>
        {
            [StageDeltaVViewProvider.StagesTopic] = StageDeltaVViewProvider.BuildStages,
            [StageDeltaVViewProvider.SummaryTopic] = StageDeltaVViewProvider.BuildSummary,
            [PartsViewProvider.PowerTopic] = PartsViewProvider.BuildPower,
            [BreakingGroundViewProvider.RoboticsTopic] = BreakingGroundViewProvider.BuildRobotics,
            [BreakingGroundViewProvider.RoboticsAvailableTopic] = BreakingGroundViewProvider.BuildRoboticsAvailable,
            [ScienceViewProvider.ExperimentsTopic] = ScienceViewProvider.BuildExperiments,
            [ScienceViewProvider.InstrumentsTopic] = ScienceViewProvider.BuildInstruments,
            [ScienceViewProvider.LabTopic] = ScienceViewProvider.BuildLab,
            [ScienceViewProvider.SensorsTopic] = ScienceViewProvider.BuildSensors,
            [ScienceViewProvider.ExperimentBreakdownTopic] = ScienceViewProvider.BuildExperimentBreakdown,
            [VesselViewProvider.InventoryTopic] = VesselViewProvider.BuildInventoryWire,
            [VesselViewProvider.LightTopic] = VesselViewProvider.BuildLightWire,
        };

        /// <summary>Every topic published by a capture that runs each tick, with a value that is the same on both craft and a new object each time.</summary>
        private static readonly Dictionary<string, Func<object?>> Captured = new Dictionary<string, Func<object?>>
        {
            [Connectivity] = () => new CommsConnectivity { Connected = true, ControlSource = CommsControlSource.Unknown, HasLocalControl = true },
            [Control] = () => new CommsControl { Level = CommsControlStateKind.Unknown },
            [Drills] = () => new List<IsruDrillEntry>(),
            [Converters] = () => new List<IsruConverterEntry>(),
            [GameWindows] = () => new Dictionary<string, object?> { ["windows"] = new List<object?>() },
            [ScienceViewProvider.TransmissionsTopic] = () => new List<Dictionary<string, object?>>(),
        };

        private static readonly string[] AbsenceIsData =
        {
            StageDeltaVViewProvider.StagesTopic,
            StageDeltaVViewProvider.SummaryTopic,
            VesselViewProvider.InventoryTopic,
            VesselViewProvider.LightTopic,
        };

        private static IEnumerable<string> Topics => Mapped.Keys.Concat(Captured.Keys);

        private static KspSnapshot Snap(double ut, string vessel, double delay) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?>
            {
                ["vessel"] = new Dictionary<string, object?>
                {
                    ["identity"] = new Dictionary<string, object?> { ["id"] = vessel, ["name"] = vessel },
                    ["deltaV"] = new Dictionary<string, object?>
                    {
                        ["stages"] = new List<object?>(),
                        ["summary"] = new Dictionary<string, object?> { ["stageCount"] = 1, ["totalDvVac"] = 1200.0 },
                    },
                    ["inventories"] = new Dictionary<string, object?> { ["stores"] = new List<object?>() },
                    ["light"] = new Dictionary<string, object?> { ["sunlit"] = true, ["sweptToUt"] = 9000.0 },
                },
                ["parts"] = new Dictionary<string, object?>
                {
                    ["power"] = new Dictionary<string, object?> { ["totalProductionEc"] = 0.0 },
                    ["robotics"] = new List<object?>(),
                    ["roboticsAvailable"] = false,
                },
                ["science"] = new Dictionary<string, object?>
                {
                    ["experiments"] = null,
                    ["instruments"] = null,
                    ["lab"] = null,
                    ["sensors"] = null,
                    ["experimentBreakdown"] = null,
                },
                ["delay"] = delay,
            },
        };

        [Theory]
        [InlineData(0.0)]
        [InlineData(10.0)]
        public async Task EveryFigureIsSentAgainForTheNewCraftWhenItEqualsTheOldOnes(double delay)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new ActiveCraftUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                foreach (var topic in Topics)
                {
                    await SubscribeAsync(client, topic, Timeout);
                }

                for (var ut = FirstTick; ut < SwitchUt; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Snap(ut, VesselA, delay), Timeout);
                }
                var before = await DrainAllStreamDataAsync(client, Quiet);
                foreach (var topic in Topics)
                {
                    Assert.True(before.Any(f => f.Topic == topic && f.Payload != null), topic + " was never sent for the first craft");
                }

                var arrivesBy = SwitchUt + delay + 1.0;
                for (var ut = SwitchUt; ut <= arrivesBy; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Snap(ut, VesselB, delay), Timeout);
                }
                var after = await DrainAllStreamDataAsync(client, Quiet);

                var silent = Topics
                    .Where(topic => !after.Any(f => f.Topic == topic && f.Payload != null && Math.Abs(f.Meta.ValidAt - SwitchUt) < 1e-6))
                    .ToList();
                Assert.True(
                    silent.Count == 0,
                    "not sent for the new craft within " + (arrivesBy - SwitchUt) + " s of the switch: " + string.Join(", ", silent));

                var early = after.Where(f => f.Payload != null && f.Meta.ValidAt >= SwitchUt && f.Meta.DeliveredAt - f.Meta.ValidAt < delay - 1e-6).Select(f => f.Topic).Distinct();
                Assert.Empty(early);
                // The link reports are how a loss of contact is learned, so a switch never blanks them.
                Assert.DoesNotContain(after, f => (f.Topic == Connectivity || f.Topic == Control) && f.Payload == null);
            }
            finally
            {
                engine.Stop();
            }
        }

        private sealed class ActiveCraftUplink : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "equal-figures-test",
                Version = "1.0.0",
                Channels = Topics.Select(topic => new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Topic = topic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    AbsenceIsData = AbsenceIsData.Contains(topic),
                }).ToList(),
            };

            public void Register(IUplinkHost host)
            {
                foreach (var entry in Mapped)
                {
                    host.AddChannelSource(entry.Key, entry.Value);
                }
                var publishers = Captured.Keys.ToDictionary(topic => topic, host.Publisher);
                host.AddSampledSource(
                    snapshot => snapshot?.Ut,
                    captured =>
                    {
                        if (captured is not double ut)
                        {
                            return;
                        }
                        foreach (var entry in Captured)
                        {
                            publishers[entry.Key].Publish(entry.Value(), ut);
                        }
                    });
                host.SetSignalDelaySource(snapshot => new CommsDelay
                {
                    OneWaySeconds = snapshot != null && snapshot.Values.TryGetValue("delay", out var raw) && raw != null
                        ? Convert.ToDouble(raw)
                        : (double?)null,
                    Source = CommsDelaySource.SignalDelay,
                });
                host.SetConnectivitySource(_ => true);
            }
        }
    }
}
