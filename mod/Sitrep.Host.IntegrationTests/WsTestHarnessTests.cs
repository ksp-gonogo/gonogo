using System;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

using StreamData = Sitrep.Contract.StreamData<object?>;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The harness against a server that sends its frames in a fixed order, for
    /// the orders the engine produces only now and then: its sending thread can
    /// wake between queuing a Topic's current value and queuing the reply to the
    /// subscribe, and the value then goes out first.
    /// </summary>
    public class WsTestHarnessTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;

        [Fact]
        public async Task ValuesSentBeforeTheSubscribedReply_AreTheNextReads_InOrder()
        {
            using var server = new ScriptedServer(Value("a", 1), Value("a", 2), Reply("a"), Value("a", 3));
            await using var client = await TestClient.ConnectAsync(server.Port, Timeout);

            var reply = await SubscribeAsync(client, "a", Timeout);

            Assert.Equal("subscribed", reply.Name);
            Assert.Equal(1.0, (await ReceiveStreamDataAsync(client, Timeout)).Meta.ValidAt);
            Assert.Equal(2.0, (await ReceiveStreamDataAsync(client, Timeout)).Meta.ValidAt);
            Assert.Equal(3.0, (await ReceiveStreamDataAsync(client, Timeout)).Meta.ValidAt);
        }

        [Fact]
        public async Task AValueSentBeforeTheReply_CountsAsAMessageThatArrived()
        {
            using var server = new ScriptedServer(Value("a", 1), Reply("a"));
            await using var client = await TestClient.ConnectAsync(server.Port, Timeout);

            await SubscribeAsync(client, "a", Timeout);

            await Assert.ThrowsAnyAsync<Xunit.Sdk.XunitException>(
                () => client.AssertNoMessageArrivesAsync(TimeSpan.FromMilliseconds(50)));
        }

        private static string Value(string topic, double validAt) =>
            EnvelopeCodec.WriteStreamData(new StreamData
            {
                Topic = topic,
                Payload = validAt,
                Meta = new Meta { ValidAt = validAt, DeliveredAt = validAt },
            });

        private static string Reply(string topic) =>
            EnvelopeCodec.WriteEventMsg(new EventMsg { Topic = topic, Name = "subscribed", Meta = new Meta() });

        /// <summary>Accepts one connection, waits for its first message, then sends the frames it was given in their order.</summary>
        private sealed class ScriptedServer : IDisposable
        {
            private readonly HttpListener _listener = new HttpListener();
            private readonly string[] _frames;

            public ScriptedServer(params string[] frames)
            {
                _frames = frames;
                var probe = new TcpListener(IPAddress.Loopback, 0);
                probe.Start();
                Port = ((IPEndPoint)probe.LocalEndpoint).Port;
                probe.Stop();
                _listener.Prefixes.Add("http://127.0.0.1:" + Port + "/");
                _listener.Start();
                _ = ServeAsync();
            }

            public int Port { get; }

            private async Task ServeAsync()
            {
                try
                {
                    var context = await _listener.GetContextAsync();
                    var socket = (await context.AcceptWebSocketAsync(null)).WebSocket;
                    await socket.ReceiveAsync(new ArraySegment<byte>(new byte[4096]), CancellationToken.None);
                    foreach (var frame in _frames)
                    {
                        await socket.SendAsync(
                            new ArraySegment<byte>(Encoding.UTF8.GetBytes(frame)), WebSocketMessageType.Text, true, CancellationToken.None);
                    }
                }
                catch (Exception) when (!_listener.IsListening)
                {
                    // Disposed before a client connected.
                }
            }

            public void Dispose() => _listener.Close();
        }
    }
}
