using System;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// <c>ksp.saves</c> as a connected screen receives it once the game is at the
    /// main menu, where no tick runs and the game's clock stands still.
    /// </summary>
    public class SaidWithNoTickTests
    {
        private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(30);

        [Fact]
        public async Task AScreenReadingTheSavesIsSentNullWithNoTickToCarryIt()
        {
            var uplink = new SavesUplink();
            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.RegisterUplink(uplink);
            engine.Start();
            using var screen = await Screen.ConnectAsync(engine.BoundPort, Timeout);
            await screen.SubscribeToSavesAsync();
            engine.TickAndWait(1000.0, new KspSnapshot { Ut = 1000.0 }, Timeout);
            uplink.Publisher!.Publish(new SaveSlots { Save = "Apollo" }, 1000.0);
            engine.TickAndWait(1001.0, new KspSnapshot { Ut = 1001.0 }, Timeout);
            Assert.Contains("\"save\":\"Apollo\"", await screen.NextSavesAsync());

            engine.SayWithNoTick(SaveFiles.Topic, null);

            Assert.Contains("\"payload\":null", await screen.NextSavesAsync());
            engine.Stop();
        }

        [Fact]
        public async Task AScreenThatOpensAtTheMainMenuIsToldNoSaveAndNeverTheLastOne()
        {
            var uplink = new SavesUplink();
            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.RegisterUplink(uplink);
            engine.Start();
            using (var earlier = await Screen.ConnectAsync(engine.BoundPort, Timeout))
            {
                await earlier.SubscribeToSavesAsync();
                engine.TickAndWait(1000.0, new KspSnapshot { Ut = 1000.0 }, Timeout);
                uplink.Publisher!.Publish(new SaveSlots { Save = "Apollo" }, 1000.0);
                engine.TickAndWait(1001.0, new KspSnapshot { Ut = 1001.0 }, Timeout);
                await earlier.NextSavesAsync();
                await earlier.CloseAsync();
            }
            Assert.True(SpinWait.SpinUntil(() => !engine.IsSubscribedForTests(SaveFiles.Topic), Timeout));

            engine.SayWithNoTick(SaveFiles.Topic, null);
            using var screen = await Screen.ConnectAsync(engine.BoundPort, Timeout);
            await screen.SubscribeToSavesAsync();
            engine.SayWithNoTick(SaveFiles.Topic, null);

            Assert.Contains("\"payload\":null", await screen.NextSavesAsync());
            engine.Stop();
        }

        private sealed class SavesUplink : ISitrepUplink
        {
            public IChannelPublisher? Publisher { get; private set; }

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "saves-no-tick",
                Version = "1.0.0",
                Channels = new[]
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Discrete,
                        Topic = SaveFiles.Topic,
                        Requires = Requirement.None,
                        Delay = DelayRole.TrueNow,
                        Delivery = Delivery.ReliableOrdered,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                    },
                },
            };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void Register(IUplinkHost host) => Publisher = host.Publisher(SaveFiles.Topic);
        }

        private sealed class Screen : IDisposable
        {
            private readonly ClientWebSocket _socket = new ClientWebSocket();
            private readonly CancellationTokenSource _deadline;

            private Screen(TimeSpan timeout) => _deadline = new CancellationTokenSource(timeout);

            public static async Task<Screen> ConnectAsync(int port, TimeSpan timeout)
            {
                var screen = new Screen(timeout);
                await screen._socket.ConnectAsync(new Uri($"ws://127.0.0.1:{port}/"), screen._deadline.Token);
                return screen;
            }

            /// <summary>Subscribes and waits for the acknowledgement.</summary>
            public async Task SubscribeToSavesAsync()
            {
                var frame = Encoding.UTF8.GetBytes(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = SaveFiles.Topic }));
                await _socket.SendAsync(new ArraySegment<byte>(frame), WebSocketMessageType.Text, true, _deadline.Token);
                await NextAsync(raw => raw.Contains("\"name\":\"subscribed\""));
            }

            public Task<string> NextSavesAsync() =>
                NextAsync(raw => raw.Contains("\"type\":\"stream-data\"") && raw.Contains("\"topic\":\"" + SaveFiles.Topic + "\""));

            public Task CloseAsync() => _socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", _deadline.Token);

            private async Task<string> NextAsync(Func<string, bool> wanted)
            {
                var buffer = new byte[65536];
                while (true)
                {
                    var text = new StringBuilder();
                    WebSocketReceiveResult result;
                    do
                    {
                        result = await _socket.ReceiveAsync(new ArraySegment<byte>(buffer), _deadline.Token);
                        text.Append(Encoding.UTF8.GetString(buffer, 0, result.Count));
                    }
                    while (!result.EndOfMessage);
                    if (wanted(text.ToString()))
                    {
                        return text.ToString();
                    }
                }
            }

            public void Dispose()
            {
                _socket.Dispose();
                _deadline.Dispose();
            }
        }
    }
}
