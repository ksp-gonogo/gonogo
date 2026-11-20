using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// What the editor said on one visit is not told to a screen that opens on the next: the first
    /// subscriber of an editor topic is handed nothing until the editor says something afresh.
    /// </summary>
    public class EditorTopicsAreNotReplayedTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private static readonly TimeSpan Quiet = TestBudgets.Quiet;

        private sealed class EditorTestUplink : ISitrepUplink
        {
            private IChannelPublisher? _publisher;
            private double _value;
            private bool _due;

            public void Say(double value)
            {
                _value = value;
                _due = true;
            }

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "editor-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Discrete,
                        Topic = EditorPhysicsViewProvider.LaunchTopic,
                        Delivery = Delivery.ReliableOrdered,
                        Delay = DelayRole.TrueNow,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                    },
                },
            };

            public void Register(IUplinkHost host)
            {
                _publisher = host.Publisher(EditorPhysicsViewProvider.LaunchTopic);
                host.AddSampledSource(snapshot => snapshot?.Ut ?? 0.0, ut =>
                {
                    if (_due && ut is double now)
                    {
                        _due = false;
                        _publisher?.Publish(_value, now);
                    }
                });
            }
        }

        [Fact]
        public async Task ASubscriberOfTheNextVisitIsNotHandedWhatTheLastVisitSaid()
        {
            var uplink = new EditorTestUplink();
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                var first = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(first, EditorPhysicsViewProvider.LaunchTopic, Timeout);
                uplink.Say(111.0);
                engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);
                engine.TickAndWait(2.0, new KspSnapshot { Ut = 2.0 }, Timeout);
                var told = await ReceiveStreamDataAsync(first, Timeout);
                Assert.Equal(111.0, Convert.ToDouble(told.Payload));
                await first.DisposeAsync();
                engine.TickAndWait(3.0, new KspSnapshot { Ut = 3.0 }, Timeout);

                await using var second = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(second, EditorPhysicsViewProvider.LaunchTopic, Timeout);
                engine.TickAndWait(4.0, new KspSnapshot { Ut = 4.0 }, Timeout);
                engine.TickAndWait(5.0, new KspSnapshot { Ut = 5.0 }, Timeout);
                await second.AssertNoMessageArrivesAsync(Quiet);

                uplink.Say(222.0);
                engine.TickAndWait(6.0, new KspSnapshot { Ut = 6.0 }, Timeout);
                engine.TickAndWait(7.0, new KspSnapshot { Ut = 7.0 }, Timeout);
                var fresh = await ReceiveStreamDataAsync(second, Timeout);
                Assert.Equal(222.0, Convert.ToDouble(fresh.Payload));
            }
            finally
            {
                engine.Stop();
            }
        }
    }
}
