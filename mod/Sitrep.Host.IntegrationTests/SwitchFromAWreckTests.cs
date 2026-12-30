using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The flown craft is destroyed, the player looks at the wreck, then flies another
    /// craft that was reporting all the while. A screen at home is handed what that
    /// craft's light has already brought, at the switch, and nothing younger.
    /// </summary>
    public class SwitchFromAWreckTests
    {
        private const string Wreck = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string Other = "bbbbbbbb-0000-0000-0000-000000000000";
        private const string Flight = "from-a-wreck.flight";
        private const double WreckDelay = 40.0;
        private const double OtherDelay = 23.0;
        private const double EndedAt = 1100.0;
        private const double SwitchAt = 1300.0;

        private static Dictionary<string, object?> Entry(string craft, double ut) => new Dictionary<string, object?>
        {
            ["identity"] = new Dictionary<string, object?> { ["id"] = craft, ["name"] = craft },
            ["reading"] = (craft == Other ? 1e6 : 0.0) + ut,
        };

        private static KspSnapshot Flying(string craft, double ut, double? delay) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?>
            {
                ["scene"] = "FLIGHT",
                ["vessel"] = Entry(craft, ut),
                ["activeVessel"] = new Dictionary<string, object?> { ["vesselId"] = craft, ["name"] = craft },
                ["delay"] = delay,
                ["connected"] = delay != null,
            },
        };

        private static KspSnapshot AtTheWreck(double ut) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?>
            {
                ["scene"] = "FLIGHT",
                [VesselViewProvider.DestroyedActiveVesselKey] = Wreck,
            },
        };

        /// <summary>
        /// Every reading of the other craft a home screen is sent up to twenty seconds past the switch.
        /// <paramref name="lostContactAt"/> is null for a craft in contact throughout, and
        /// <paramref name="heard"/> false for one that never had a delay measured.
        /// </summary>
        private static async Task<List<(double ValidAt, double DeliveredAt)>> OfTheOther(double? lostContactAt = null, bool heard = true)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new Up());
            engine.Start();
            try
            {
                await using var home = await TestClient.ConnectAsync(engine.BoundPort, TestBudgets.Op);
                await SubscribeAsync(home, Flight, TestBudgets.Op);
                for (var ut = 1000.0; ut <= SwitchAt + 20.0; ut += 1.0)
                {
                    var inContact = heard && !(ut >= lostContactAt);
                    if (ut < SwitchAt)
                    {
                        if (heard)
                        {
                            engine.SetVesselDelay(Other, OtherDelay);
                            engine.SetVesselConnectivity(Other, inContact);
                        }
                        engine.WriteCraftSnapshot(Other, new KspSnapshot { Ut = ut, Values = new Dictionary<string, object?> { ["vessel"] = Entry(Other, ut) } });
                    }
                    var snapshot = ut < EndedAt
                        ? Flying(Wreck, ut, WreckDelay)
                        : ut < SwitchAt ? AtTheWreck(ut) : Flying(Other, ut, inContact ? OtherDelay : (double?)null);
                    TickAndWaitForOutboxes(engine, ut, snapshot, TestBudgets.Op);
                }
                return (await DrainAllStreamDataAsync(home, TestBudgets.Quiet))
                    .Where(frame => frame.Topic == Flight && frame.Payload != null && Convert.ToDouble(frame.Payload) >= 1e6)
                    .Select(frame => (frame.Meta.ValidAt, frame.Meta.DeliveredAt))
                    .ToList();
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task HomeIsHandedTheNewCraftOneDelayOldAtTheSwitch()
        {
            var sent = await OfTheOther();

            var atTheSwitch = sent.Where(frame => frame.DeliveredAt <= SwitchAt).ToList();
            Assert.NotEmpty(atTheSwitch);
            Assert.InRange(atTheSwitch.Max(frame => frame.ValidAt), SwitchAt - OtherDelay - 1.0, SwitchAt - OtherDelay);
            Assert.All(sent, frame => Assert.True(frame.DeliveredAt - frame.ValidAt >= OtherDelay - 0.01, "made at " + frame.ValidAt + ", shown at " + frame.DeliveredAt));
        }

        [Fact]
        public async Task ACraftOutOfContactBeforeTheSwitchIsShownAsItWasLastHeard()
        {
            const double LostAt = 1200.0;
            var sent = await OfTheOther(lostContactAt: LostAt);

            Assert.NotEmpty(sent);
            Assert.InRange(sent.Max(frame => frame.ValidAt), LostAt - 2.0, LostAt);
        }

        [Fact]
        public async Task ACraftNobodyEverHeardFromShowsNothing()
        {
            Assert.Empty(await OfTheOther(heard: false));
        }

        private sealed class Up : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "from-a-wreck-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Continuous,
                        Topic = Flight,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 10, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.Delayed,
                        Recordable = true,
                        FollowsActiveCraft = true,
                    },
                },
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(Flight, snapshot =>
                    snapshot != null && snapshot.Values.TryGetValue("vessel", out var vessel) && vessel is Dictionary<string, object?> entry
                        ? entry["reading"]
                        : null);
                host.SetSignalDelaySource(snapshot => new CommsDelay
                {
                    OneWaySeconds = snapshot != null && snapshot.Values.TryGetValue("delay", out var raw) && raw != null ? Convert.ToDouble(raw) : (double?)null,
                    Source = CommsDelaySource.SignalDelay,
                });
                host.SetConnectivitySource(snapshot =>
                    snapshot != null && snapshot.Values.TryGetValue("connected", out var raw) && raw != null ? Convert.ToBoolean(raw) : (bool?)null);
            }
        }
    }
}
