using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Gonogo.KSP;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A Topic whose source tells each subscriber what it holds once, and
    /// learns of a new subscriber by asking the host on its next capture and by
    /// the host's word that a first subscriber came, as the vehicle editor's Topics do. A client that unsubscribes and
    /// subscribes again before the next capture is never seen to have left.
    /// </summary>
    public class ToldOnceResubscribeTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;

        private static KspSnapshot At(double ut) => new KspSnapshot { Ut = ut };

        private static async Task<List<StreamData<object?>>> CopiesAsync(ChannelEngine engine, WsTestHarness.TestClient client) =>
            (await DrainAllStreamDataAsync(engine, client)).Where(d => d.Topic == ToldOnceUplink.Topic).ToList();

        [Fact]
        public async Task ASubscriberThatLeavesAndReturnsBetweenTwoCapturesIsGivenWhatIsHeld()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new ToldOnceUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                await using var client = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, ToldOnceUplink.Topic, Timeout);
                engine.TickAndWait(1.0, At(1.0), Timeout);
                engine.TickAndWait(2.0, At(2.0), Timeout);
                Assert.Equal("craft", Assert.Single(await CopiesAsync(engine, client)).Payload?.ToString());
                Assert.Equal(1, uplink.Published);

                // No capture runs between the two: the source never sees the Topic without a subscriber.
                await client.SendAsync(EnvelopeCodec.WriteUnsubscribe(new Unsubscribe { Topic = ToldOnceUplink.Topic }));
                // Sent bare, and everything after it collected: a frame the host sends before its acknowledgement must not be passed over.
                await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = ToldOnceUplink.Topic }));
                var onSubscribe = await CopiesAsync(engine, client);

                engine.TickAndWait(3.0, At(3.0), Timeout);
                engine.TickAndWait(4.0, At(4.0), Timeout);
                var afterCaptures = await CopiesAsync(engine, client);

                Assert.Equal(0, uplink.SeenUnsubscribed);
                Assert.Equal(2, uplink.Published);
                Assert.Equal("craft", Assert.Single(onSubscribe.Concat(afterCaptures)).Payload?.ToString());
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ASubscriberThatReturnsAfterACaptureSawItGoneIsToldAgainByTheSource()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new ToldOnceUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                await using var client = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, ToldOnceUplink.Topic, Timeout);
                engine.TickAndWait(1.0, At(1.0), Timeout);
                engine.TickAndWait(2.0, At(2.0), Timeout);
                Assert.Single(await CopiesAsync(engine, client));

                await client.SendAsync(EnvelopeCodec.WriteUnsubscribe(new Unsubscribe { Topic = ToldOnceUplink.Topic }));
                // The unsubscribe is taken off the socket on its own time, so captures run until one has seen it.
                var ut = 3.0;
                for (var i = 0; i < 40 && uplink.SeenUnsubscribed == 0; i++, ut += 1.0)
                {
                    engine.TickAndWait(ut, At(ut), Timeout);
                    await Task.Delay(25);
                }

                Assert.True(uplink.SeenUnsubscribed > 0);

                await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = ToldOnceUplink.Topic }));
                await CopiesAsync(engine, client);
                engine.TickAndWait(ut, At(ut), Timeout);
                engine.TickAndWait(ut + 1.0, At(ut + 1.0), Timeout);
                await CopiesAsync(engine, client);

                Assert.Equal(2, uplink.Published);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// Declares and publishes <c>editor.craft</c> through the vehicle editor's own
        /// sampler, over a craft that is always open, wired to the host the way the
        /// editor's Uplink is.
        /// </summary>
        private sealed class ToldOnceUplink : ISitrepUplink
        {
            public const string Topic = EditorViewProvider.CraftTopic;

            private IChannelPublisher? _publisher;
            private IUplinkHost? _host;
            private EditorSampler? _sampler;

            /// <summary>How many times the source published what it holds.</summary>
            public int Published;

            /// <summary>How many captures found the Topic with no subscriber.</summary>
            public int SeenUnsubscribed;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "told-once-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Discrete,
                        Requires = Requirement.None,
                        Topic = Topic,
                        Delivery = Delivery.LossyLatest,
                        Delay = DelayRole.Delayed,
                        HeldAtHome = true,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    },
                },
            };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void Register(IUplinkHost host)
            {
                _publisher = host.Publisher(Topic);
                _host = host;
                _sampler = new EditorSampler(new OpenEditor());
                (host as IFirstSubscriberHost)?.OnFirstSubscriber(topic => _sampler.Subscribed(topic));
                host.AddSampledSource(Capture, Handle);
            }

            private object? Capture(KspSnapshot? snapshot)
            {
                if (!(_host?.IsAnyTopicSubscribed(Topic) ?? false))
                {
                    SeenUnsubscribed++;
                }

                return _sampler?.Capture(snapshot?.Ut ?? 0, topic => _host?.IsAnyTopicSubscribed(topic) ?? false);
            }

            private void Handle(object? captured)
            {
                if (captured is EditorSample sample && sample.Wants(Topic) && sample.Craft != null)
                {
                    Published++;
                    _publisher?.Publish("craft", sample.Ut);
                }
            }

            private sealed class OpenEditor : IEditorFloor
            {
                private double _clock;

                public bool IsOpen => true;
                public int Session => 1;
                public double Clock => _clock += 1.0;
                public bool PartHeld => false;
                public bool DvReady => true;
                public string ShipName => "";
                public ulong Unannounced => 0;
                public string LaunchSite => "LaunchPad";
                public bool TakeCraftReplaced() => false;
                public EditorRead Read(int revision, bool dvReady) => new EditorRead();
                public IDictionary<string, object?>? ReadLaunch() => null;
            }
        }
    }
}
