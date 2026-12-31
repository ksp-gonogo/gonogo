using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host;
using Sitrep.Host.Science;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// What a craft's power, robotics and science show at a switch to it: the reading
    /// its light has brought, at once, and never one of the craft that was flown.
    /// </summary>
    public class CraftSystemsAtASwitchTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const string VesselA = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string VesselB = "bbbbbbbb-0000-0000-0000-000000000000";
        private const double Delay = 100.0;

        private sealed record Frame(string Payload, double ValidAt, double DeliveredAt);

        public static IEnumerable<object[]> Topics() => new[]
        {
            new object[] { PartsViewProvider.PowerTopic },
            new object[] { BreakingGroundViewProvider.RoboticsTopic },
            new object[] { BreakingGroundViewProvider.RoboticsAvailableTopic },
            new object[] { ScienceViewProvider.ExperimentsTopic },
            new object[] { ScienceViewProvider.InstrumentsTopic },
            new object[] { ScienceViewProvider.LabTopic },
            new object[] { ScienceViewProvider.SensorsTopic },
            new object[] { ScienceViewProvider.ExperimentBreakdownTopic },
        };

        /// <summary>Every group with <paramref name="mark"/> in it, so a frame names the reading it came from.</summary>
        private static Dictionary<string, object?> Systems(int mark)
        {
            object? One(string key, object? value) => new List<object?> { new Dictionary<string, object?> { [key] = value } };
            return new Dictionary<string, object?>
            {
                ["parts"] = new Dictionary<string, object?>
                {
                    ["power"] = new Dictionary<string, object?> { ["totalProductionEc"] = (double)mark },
                    ["robotics"] = One("partName", "mark" + mark),
                    ["roboticsAvailable"] = mark != 7002,
                },
                ["science"] = new Dictionary<string, object?>
                {
                    ["experiments"] = One("partName", "mark" + mark),
                    ["instruments"] = One("partName", "mark" + mark),
                    ["lab"] = One("partName", "mark" + mark),
                    ["sensors"] = One("partName", "mark" + mark),
                    ["experimentBreakdown"] = One("subjectId", "mark" + mark),
                },
            };
        }

        private const int OfA = 9001;
        private const int OfB = 7001;
        private const int OfBLater = 7002;

        private static Dictionary<string, object?> Entry(string vessel) => new Dictionary<string, object?>
        {
            ["identity"] = new Dictionary<string, object?> { ["id"] = vessel, ["name"] = vessel },
        };

        private static void Fly(ChannelEngine engine, double ut, string vessel, int mark) => Fly(engine, ut, vessel, Systems(mark));

        private static void Fly(ChannelEngine engine, double ut, string vessel, Dictionary<string, object?> systems)
        {
            var values = new Dictionary<string, object?>(systems);
            values["vessel"] = Entry(vessel);
            values["delay"] = Delay;
            TickAndWaitForOutboxes(engine, ut, new KspSnapshot { Ut = ut, Values = values }, Timeout);
        }

        private static void Other(ChannelEngine engine, double ut, string vessel, int? mark)
        {
            engine.SetVesselDelay(vessel, Delay);
            engine.WriteCraftSnapshot(vessel, CraftLaneSnapshot.Of(ut, Entry(vessel), groups: mark == null ? null : Systems(mark.Value)));
        }

        private static async Task<List<Frame>> Frames(ChannelEngine engine, TestClient client, string topic) =>
            (await DrainAllStreamDataAsync(engine, client))
            .Where(frame => frame.Topic == topic && frame.Payload != null)
            .Select(frame => new Frame(JsonSerializer.Serialize(frame.Payload), frame.Meta.ValidAt, frame.Meta.DeliveredAt))
            .ToList();

        private static string Said(string topic, int mark)
        {
            if (topic == BreakingGroundViewProvider.RoboticsAvailableTopic)
            {
                return mark == OfBLater ? "false" : "true";
            }
            return mark.ToString();
        }

        private static async Task With(string topic, Func<IScienceBackend> backend, Func<ChannelEngine, TestClient, Task> run)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new SystemsUplink(backend));
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, topic, Timeout);
                await run(engine, client);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static IScienceBackend Stock() => new StockScienceBackend(new NoActuator());

        [Theory]
        [MemberData(nameof(Topics))]
        public Task ACraftInPhysicsRangeShowsItsReadingAtTheSwitchAndALaterChangeOnlyOnceItHasCrossed(string topic) =>
            With(topic, Stock, async (engine, client) =>
            {
                for (var ut = 1000.0; ut <= 1100.0; ut += 1.0)
                {
                    if (ut % 10 == 0)
                    {
                        Other(engine, ut, VesselB, ut < 1050 ? OfB : OfBLater);
                    }
                    Fly(engine, ut, VesselA, OfA);
                }
                await Frames(engine, client, topic);

                Fly(engine, 1101.0, VesselB, OfBLater);
                var atSwitch = await Frames(engine, client, topic);
                Assert.NotEmpty(atSwitch);
                Assert.All(atSwitch, f => Assert.Contains(Said(topic, OfB), f.Payload));

                for (var ut = 1102.0; ut <= 1230.0; ut += 1.0)
                {
                    Fly(engine, ut, VesselB, OfBLater);
                }
                var after = await Frames(engine, client, topic);
                Assert.All(atSwitch.Concat(after), f => Assert.True(f.DeliveredAt - f.ValidAt >= Delay - 0.01));
                Assert.Equal(1050.0, after.First(f => f.Payload.Contains(Said(topic, OfBLater))).ValidAt);
            });

        [Theory]
        [MemberData(nameof(Topics))]
        public Task ACraftFlownBeforeShowsItsLastReadingAsOldAsItIs(string topic) =>
            With(topic, Stock, async (engine, client) =>
            {
                for (var ut = 1000.0; ut <= 1050.0; ut += 1.0)
                {
                    Fly(engine, ut, VesselB, OfB);
                }
                for (var ut = 1051.0; ut <= 1400.0; ut += 1.0)
                {
                    if (ut % 30 == 0)
                    {
                        Other(engine, ut, VesselB, null);
                    }
                    Fly(engine, ut, VesselA, OfA);
                }
                await Frames(engine, client, topic);

                Fly(engine, 1401.0, VesselB, OfBLater);
                var atSwitch = await Frames(engine, client, topic);

                Assert.NotEmpty(atSwitch);
                Assert.All(atSwitch, f => Assert.Contains(Said(topic, OfB), f.Payload));
                Assert.All(atSwitch, f => Assert.True(f.ValidAt <= 1050.0, "a reading of " + f.ValidAt + " was shown, after the craft was last read"));
            });

        /// <summary>What a save holds of a craft on rails: its servos and its science, and nothing of its power.</summary>
        private static Dictionary<string, object?> SavedSystems(int mark)
        {
            var saved = Systems(mark);
            ((Dictionary<string, object?>)saved["parts"]!).Remove("power");
            var science = (Dictionary<string, object?>)saved["science"]!;
            science.Remove("lab");
            science.Remove("sensors");
            return saved;
        }

        public static IEnumerable<object[]> SavedTopics() => new[]
        {
            new object[] { BreakingGroundViewProvider.RoboticsTopic },
            new object[] { BreakingGroundViewProvider.RoboticsAvailableTopic },
            new object[] { ScienceViewProvider.ExperimentsTopic },
            new object[] { ScienceViewProvider.InstrumentsTopic },
            new object[] { ScienceViewProvider.ExperimentBreakdownTopic },
        };

        [Theory]
        [MemberData(nameof(SavedTopics))]
        public Task ACraftNeverFlownShowsWhatItsSaveHoldsAtTheSwitch(string topic) =>
            With(topic, Stock, async (engine, client) =>
            {
                await FarCraftThenSwitch(engine, client, topic);
                var atSwitch = await Frames(engine, client, topic);
                Assert.NotEmpty(atSwitch);
                Assert.All(atSwitch, f => Assert.Contains(Said(topic, OfB), f.Payload));
                Assert.All(atSwitch, f => Assert.True(f.DeliveredAt - f.ValidAt >= Delay - 0.01));
            });

        [Fact]
        public Task ACraftNeverFlownSaysNothingOfItsPowerAtTheSwitch() =>
            With(PartsViewProvider.PowerTopic, Stock, async (engine, client) =>
            {
                await FarCraftThenSwitch(engine, client, PartsViewProvider.PowerTopic);
                Assert.Empty(await Frames(engine, client, PartsViewProvider.PowerTopic));
            });

        private static async Task FarCraftThenSwitch(ChannelEngine engine, TestClient client, string topic)
        {
            for (var ut = 1000.0; ut <= 1300.0; ut += 1.0)
            {
                if (ut % 30 == 0)
                {
                    engine.SetVesselDelay(VesselB, Delay);
                    engine.WriteCraftSnapshot(VesselB, CraftLaneSnapshot.Of(ut, Entry(VesselB), groups: SavedSystems(OfB)));
                }
                Fly(engine, ut, VesselA, OfA);
            }
            await Frames(engine, client, topic);
            Fly(engine, 1301.0, VesselB, OfBLater);
        }

        /// <summary>B flown to 1050, then on rails as saved while A flies, then B again at 1401.</summary>
        private static async Task FlownThenOnRailsThenSwitch(
            ChannelEngine engine, TestClient client, string topic, Dictionary<string, object?> flown, Dictionary<string, object?> saved)
        {
            foreach (var group in saved.Values.OfType<Dictionary<string, object?>>())
            {
                group[LoadedRowsHold.FromSaveKey] = true;
            }
            for (var ut = 1000.0; ut <= 1050.0; ut += 1.0)
            {
                Fly(engine, ut, VesselB, flown);
            }
            for (var ut = 1051.0; ut <= 1400.0; ut += 1.0)
            {
                if (ut % 30 == 0)
                {
                    engine.SetVesselDelay(VesselB, Delay);
                    engine.WriteCraftSnapshot(VesselB, CraftLaneSnapshot.Of(ut, Entry(VesselB), groups: saved));
                }
                Fly(engine, ut, VesselA, OfA);
            }
            await Frames(engine, client, topic);
            Fly(engine, 1401.0, VesselB, OfBLater);
        }

        public static IEnumerable<object[]> TopicsNoSaveHolds() => new[]
        {
            new object[] { PartsViewProvider.PowerTopic },
            new object[] { ScienceViewProvider.LabTopic },
            new object[] { ScienceViewProvider.SensorsTopic },
        };

        [Theory]
        [MemberData(nameof(TopicsNoSaveHolds))]
        public Task AReadingNoSaveHoldsStillStandsWhileTheCraftIsOnRails(string topic) =>
            With(topic, Stock, async (engine, client) =>
            {
                await FlownThenOnRailsThenSwitch(engine, client, topic, Systems(OfB), SavedSystems(OfB));
                var atSwitch = await Frames(engine, client, topic);

                Assert.NotEmpty(atSwitch);
                Assert.All(atSwitch, f => Assert.Contains(Said(topic, OfB), f.Payload));
                Assert.All(atSwitch, f => Assert.True(f.ValidAt <= 1050.0, "a reading of " + f.ValidAt + " was shown, after the craft was last read"));
            });

        private static Dictionary<string, object?> WithRotor(Dictionary<string, object?> systems, double? rpm)
        {
            var rotor = new Dictionary<string, object?> { ["partId"] = "1", ["type"] = "rotor", ["currentRPM"] = rpm };
            ((Dictionary<string, object?>)systems["parts"]!)["robotics"] = new List<object?> { rotor };
            return systems;
        }

        [Fact]
        public Task ARotorsSpeedIsShownThroughTheTimeTheCraftWasOnRails() =>
            With(BreakingGroundViewProvider.RoboticsTopic, Stock, async (engine, client) =>
            {
                await FlownThenOnRailsThenSwitch(
                    engine, client, BreakingGroundViewProvider.RoboticsTopic, WithRotor(Systems(OfB), 4321.5), WithRotor(SavedSystems(OfB), null));
                var atSwitch = await Frames(engine, client, BreakingGroundViewProvider.RoboticsTopic);

                Assert.NotEmpty(atSwitch);
                Assert.All(atSwitch, f => Assert.Contains("4321.5", f.Payload));
            });

        private static Dictionary<string, object?> WithResult(Dictionary<string, object?> systems, double? labValue)
        {
            var result = new Dictionary<string, object?> { ["partId"] = "1", ["location"] = "experiment", ["subjectId"] = "goo@orbit", ["labValue"] = labValue };
            ((Dictionary<string, object?>)systems["science"]!)["experiments"] = new List<object?> { result };
            return systems;
        }

        [Fact]
        public Task AResultsLabValueIsShownThroughTheTimeTheCraftWasOnRails() =>
            With(ScienceViewProvider.ExperimentsTopic, Stock, async (engine, client) =>
            {
                await FlownThenOnRailsThenSwitch(
                    engine, client, ScienceViewProvider.ExperimentsTopic, WithResult(Systems(OfB), 4321.5), WithResult(SavedSystems(OfB), null));
                var atSwitch = await Frames(engine, client, ScienceViewProvider.ExperimentsTopic);

                Assert.NotEmpty(atSwitch);
                Assert.All(atSwitch, f => Assert.Contains("4321.5", f.Payload));
            });

        private static Dictionary<string, object?> NoSystems() => new Dictionary<string, object?>
        {
            ["parts"] = new Dictionary<string, object?> { ["power"] = null, ["robotics"] = null, ["roboticsAvailable"] = null },
            ["science"] = new Dictionary<string, object?>
            {
                ["experiments"] = null,
                ["instruments"] = null,
                ["lab"] = null,
                ["sensors"] = null,
                ["experimentBreakdown"] = null,
            },
        };

        [Theory]
        [MemberData(nameof(Topics))]
        public Task ACraftInPhysicsRangeThatNoLongerHasAnySaysSoFromThatInstant(string topic) =>
            With(topic, Stock, async (engine, client) =>
            {
                for (var ut = 1000.0; ut <= 1100.0; ut += 1.0)
                {
                    if (ut % 10 == 0)
                    {
                        engine.SetVesselDelay(VesselB, Delay);
                        engine.WriteCraftSnapshot(VesselB, CraftLaneSnapshot.Of(ut, Entry(VesselB), groups: ut < 1050 ? Systems(OfB) : NoSystems()));
                    }
                    Fly(engine, ut, VesselA, OfA);
                }
                for (var ut = 1101.0; ut <= 1160.0; ut += 1.0)
                {
                    Fly(engine, ut, VesselB, OfBLater);
                }

                var frames = (await DrainAllStreamDataAsync(engine, client)).Where(f => f.Topic == topic).ToList();
                var none = frames.First(f => JsonSerializer.Serialize(f.Payload) is "null" or "[]" or "{\"available\":null}");
                Assert.Equal(1050.0, none.Meta.ValidAt);
                Assert.Contains(frames, f => f.Meta.ValidAt < 1050.0 && JsonSerializer.Serialize(f.Payload).Contains(Said(topic, OfB)));
            });

        [Fact]
        public Task ABackendThatAnswersForTheFlownCraftAloneIsNotTakenForAnother() =>
            With(ScienceViewProvider.ExperimentsTopic, () => new FlownCraftOnlyBackend(), async (engine, client) =>
            {
                for (var ut = 1000.0; ut <= 1100.0; ut += 1.0)
                {
                    if (ut % 10 == 0)
                    {
                        Other(engine, ut, VesselB, OfB);
                    }
                    Fly(engine, ut, VesselA, OfA);
                }
                Assert.Contains(await Frames(engine, client, ScienceViewProvider.ExperimentsTopic), f => f.Payload.Contains("flown craft only"));

                Fly(engine, 1101.0, VesselB, OfB);
                Assert.Empty(await Frames(engine, client, ScienceViewProvider.ExperimentsTopic));
            });

        private sealed class NoActuator : IScienceActuator
        {
            public CommandResult DeployExperiment(string partId, string? experimentId) => throw new NotSupportedException();

            public CommandResult TransmitExperiment(string partId, string? experimentId) => throw new NotSupportedException();

            public CommandResult StartLab(string partId) => throw new NotSupportedException();

            public CommandResult StopLab(string partId) => throw new NotSupportedException();
        }

        /// <summary>A backend that keeps its own capture of the flown craft and reads nothing off the snapshot.</summary>
        private sealed class FlownCraftOnlyBackend : IScienceBackend
        {
            public string ProviderId => "flown-craft-only";

            public IReadOnlyList<ExperimentEntry>? Experiments(KspSnapshot? snapshot) =>
                new[] { new ExperimentEntry { PartName = "flown craft only" } };

            public IReadOnlyList<InstrumentEntry>? Instruments(KspSnapshot? snapshot) => null;

            public IReadOnlyList<SensorEntry>? Sensors(KspSnapshot? snapshot) => null;

            public IReadOnlyList<LabEntry>? Lab(KspSnapshot? snapshot) => null;

            public IReadOnlyList<ExperimentBreakdownEntry>? ExperimentBreakdown(KspSnapshot? snapshot) => null;

            public CommandResult DeployExperiment(ExperimentActionArgs args) => throw new NotSupportedException();

            public CommandResult TransmitExperiment(ExperimentActionArgs args) => throw new NotSupportedException();
        }

        private sealed class SystemsUplink : ISitrepUplink
        {
            private readonly Func<IScienceBackend> _backend;

            public SystemsUplink(Func<IScienceBackend> backend)
            {
                _backend = backend;
            }

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "craft-systems-test",
                Version = "1.0.0",
                Channels = Topics().Select(row => new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Topic = (string)row[0],
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    Recordable = true,
                }).ToList(),
            };

            public void Register(IUplinkHost host)
            {
                PartsViewProvider.Register(host);
                BreakingGroundViewProvider.RegisterRobotics(host);
                ScienceSources.Register(host, _backend);
                host.SetSignalDelaySource(snapshot => new CommsDelay
                {
                    OneWaySeconds = snapshot != null && snapshot.Values.TryGetValue("delay", out var raw) ? (double?)raw : null,
                    Source = CommsDelaySource.SignalDelay,
                });
            }
        }
    }
}
