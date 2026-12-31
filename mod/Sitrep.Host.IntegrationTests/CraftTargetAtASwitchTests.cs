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
    /// A craft flown again after a visit to the Space Center shows, at once, the
    /// target it held when it was last flown.
    /// </summary>
    public class CraftTargetAtASwitchTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const string Craft = "bbbbbbbb-0000-0000-0000-000000000000";
        private const double Delay = 40.0;

        private static KspSnapshot Flying(double ut, bool targeted)
        {
            var vessel = new Dictionary<string, object?>
            {
                ["identity"] = new Dictionary<string, object?> { ["id"] = Craft, ["name"] = "Lander" },
            };
            if (targeted)
            {
                vessel["target"] = new Dictionary<string, object?> { ["name"] = "Orbiter", ["type"] = "Vessel" };
            }
            return new KspSnapshot
            {
                Ut = ut,
                Values = new Dictionary<string, object?> { ["scene"] = "FLIGHT", ["vessel"] = vessel, ["delay"] = Delay },
            };
        }

        private static KspSnapshot AtTheSpaceCenter(double ut) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?> { ["scene"] = "SPACECENTER" },
        };

        [Fact]
        public async Task TheTargetIsShownAsSoonAsTheCraftIsFlownAgain()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new TargetUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, VesselViewProvider.TargetTopic, Timeout);
                for (var ut = 1000.0; ut <= 1100.0; ut += 1.0)
                {
                    Tick(engine, Flying(ut, targeted: true));
                }
                for (var ut = 1101.0; ut <= 1170.0; ut += 1.0)
                {
                    Tick(engine, AtTheSpaceCenter(ut));
                }
                var away = await Readings(engine, client);
                Assert.Null(away.Last());

                Tick(engine, Flying(1171.0, targeted: true));
                var atSwitch = await Readings(engine, client);

                Assert.NotEmpty(atSwitch);
                Assert.All(atSwitch, name => Assert.Equal("Orbiter", name));
            }
            finally
            {
                engine.Stop();
            }
        }

        private static void Tick(ChannelEngine engine, KspSnapshot snapshot) =>
            TickAndWaitForOutboxes(engine, snapshot.Ut, snapshot, Timeout);

        /// <summary>The target's name in each reading received, null for a reading of no target.</summary>
        private static async Task<List<string?>> Readings(ChannelEngine engine, TestClient client) =>
            (await DrainAllStreamDataAsync(engine, client))
            .Where(frame => frame.Topic == VesselViewProvider.TargetTopic)
            .Select(frame => frame.Payload == null
                ? null
                : JsonDocument.Parse(JsonSerializer.Serialize(frame.Payload)).RootElement.GetProperty("name").GetString())
            .ToList();

        private sealed class TargetUplink : ISitrepUplink
        {
            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "craft-target-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Continuous,
                        Topic = VesselViewProvider.TargetTopic,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.Delayed,
                        AbsenceIsData = true,
                        Recordable = true,
                    },
                },
            };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(VesselViewProvider.TargetTopic, VesselViewProvider.BuildTargetWire);
                VesselViewProvider.FollowInLanes((ICraftLaneHost)host, topic => topic == VesselViewProvider.TargetTopic);
                host.SetSignalDelaySource(snapshot => new CommsDelay
                {
                    OneWaySeconds = snapshot != null && snapshot.Values.TryGetValue("delay", out var raw) ? (double?)raw : null,
                    Source = CommsDelaySource.SignalDelay,
                });
            }
        }
    }
}
