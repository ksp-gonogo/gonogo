using System;
using System.IO;
using System.Net.WebSockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Channels;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;

using StreamData = Sitrep.Contract.StreamData<object?>;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The real-<see cref="ClientWebSocket"/> test harness shared by every
    /// integration test in this project that talks to a
    /// <see cref="ChannelEngine"/> over the wire: extracted from
    /// <c>ReplayToWebSocketEndToEndTests</c> (which used to keep its own
    /// private copy, same shape as <c>Sitrep.Skeleton.Tests</c>'s) so
    /// <c>ChannelEngineTests</c> doesn't need a second copy. Consumers add
    /// <c>using static Sitrep.Host.IntegrationTests.WsTestHarness;</c> to call
    /// these unqualified, matching the call-site shape both test classes
    /// already used before the extraction.
    /// </summary>
    internal static class WsTestHarness
    {
        /// <summary>
        /// Subscribes and returns the server's reply. Any other message read
        /// while waiting for it is handed to the next reads, in order: a
        /// Topic's current value can arrive before the reply, and one that does
        /// not change is never sent again.
        /// </summary>
        public static async Task<EventMsg> SubscribeAsync(TestClient client, string topic, TimeSpan timeout)
        {
            await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));
            var readBeforeTheReply = new System.Collections.Generic.List<string>();
            try
            {
                return await ReceiveTypedAsync<EventMsg>(client, timeout, readBeforeTheReply);
            }
            finally
            {
                client.HandBack(readBeforeTheReply);
            }
        }

        public static async Task<StreamData> ReceiveStreamDataAsync(TestClient client, TimeSpan timeout)
        {
            return await ReceiveTypedAsync<StreamData>(client, timeout);
        }

        /// <summary>
        /// Drains <see cref="StreamData"/> frames until none arrive for a
        /// short quiet window, returning the last one seen -- the
        /// lossy-latest convergence point for a coalescing per-topic outbox
        /// (see <c>ChannelOutbox</c>). Needed wherever two Courier deliveries
        /// for the same topic can become due within a single clock-advance:
        /// which of them (if any, besides the last) actually reaches the
        /// wire as its own frame depends on exactly when the outbox's
        /// independent pump thread wakes up relative to the Courier thread's
        /// writes -- a genuine two-thread race, not something a single
        /// "receive the next message" call can assert on deterministically.
        /// The last frame observed is not racy, though: whichever delivery's
        /// <c>PublishTelemetry</c> call happened last in real time is
        /// guaranteed to be what any subsequent send reflects. Same idiom as
        /// <c>SkeletonServerIntegrationTests.DrainToLatestAsync</c>.
        /// </summary>
        public static async Task<StreamData?> DrainToLatestStreamDataAsync(TestClient client, TimeSpan quietWindow)
        {
            StreamData? last = null;
            while (true)
            {
                string raw;
                try
                {
                    raw = await client.ReceiveAsync(quietWindow);
                }
                catch (OperationCanceledException)
                {
                    return last;
                }

                if (EnvelopeCodec.ParseServerMessage(raw) is StreamData streamData)
                {
                    last = streamData;
                }
            }
        }

        /// <summary>
        /// Drains every message that arrives within <paramref name="quietWindow"/>
        /// of the last one seen, returning all <see cref="StreamData"/> frames
        /// observed (any topic), in arrival order: the counterpart to
        /// <see cref="DrainToLatestStreamDataAsync(TestClient, TimeSpan)"/> for asserting on the
        /// full sequence (used to prove a reliable-ordered channel never
        /// drops/coalesces a frame, where "just the last one" isn't a strong
        /// enough assertion). Callers subscribed to more than one topic
        /// should partition the result themselves (by <c>.Topic</c>) rather
        /// than calling this once per topic: a second drain call would find
        /// the channel already exhausted by the first.
        /// </summary>
        public static async Task<System.Collections.Generic.List<StreamData>> DrainAllStreamDataAsync(TestClient client, TimeSpan quietWindow)
        {
            var seen = new System.Collections.Generic.List<StreamData>();
            while (true)
            {
                string raw;
                try
                {
                    raw = await client.ReceiveAsync(quietWindow);
                }
                catch (OperationCanceledException)
                {
                    return seen;
                }

                if (EnvelopeCodec.ParseServerMessage(raw) is StreamData streamData)
                {
                    seen.Add(streamData);
                }
            }
        }

        /// <summary>
        /// Every message sent to <paramref name="client"/> up to now, in order,
        /// without waiting for a silence. It holds everything the ticks and the
        /// client's own requests so far lead to. It does not wait for what only
        /// the wall clock or another thread still brings, such as a command
        /// handler running off the Courier thread or a limit in real seconds, and
        /// it times out while <see cref="ChannelEngine.HoldLatestFrames"/> holds
        /// frames back: read those with a quiet window.
        /// </summary>
        public static async Task<System.Collections.Generic.List<string>> ReceiveAllSentAsync(ChannelEngine engine, TestClient client) =>
            (await ReceiveAllSentAsync(engine, new[] { client }))[0];

        /// <summary>As <see cref="ReceiveAllSentAsync(ChannelEngine, TestClient)"/> for several clients at once, where what one of them asked for may be sent to another.</summary>
        public static async Task<System.Collections.Generic.List<string>[]> ReceiveAllSentAsync(ChannelEngine engine, TestClient[] clients)
        {
            /*
             * The first round trip means the server has read every request these
             * clients sent. The Courier then works through what they queued and
             * any clock advance still owed, twice because a job may queue
             * another, and the outboxes hand all of it to the sockets. The second
             * reply is written behind that. A ping would not do for either: a
             * pong goes ahead of what the socket has still to write.
             */
            var received = Array.ConvertAll(clients, _ => new System.Collections.Generic.List<string>());
            await ReceiveUpToAMarkerAsync(clients, received);
            engine.WaitForTicksForTests(TestBudgets.Op);
            engine.WaitForTicksForTests(TestBudgets.Op);
            WaitForOutboxes(engine, TestBudgets.Op);
            await ReceiveUpToAMarkerAsync(clients, received);
            if (TestBudgets.ProveDrains)
            {
                await Task.WhenAll(Array.ConvertAll(clients, AssertNothingWasLeftAsync));
            }
            else
            {
                SilenceClock.Skip(engine, TestBudgets.Quiet);
            }
            return received;
        }

        private static Task ReceiveUpToAMarkerAsync(TestClient[] clients, System.Collections.Generic.List<string>[] received) =>
            Task.WhenAll(System.Linq.Enumerable.Select(clients, (client, i) => ReceiveUpToAMarkerAsync(client, received[i])));

        /// <summary>A request naming a command centre that does not exist is refused at once, changes nothing, and is answered behind every frame already handed to the socket.</summary>
        private static async Task ReceiveUpToAMarkerAsync(TestClient client, System.Collections.Generic.List<string> received)
        {
            var marker = "end-" + Guid.NewGuid().ToString("N");
            await client.SendAsync(EnvelopeCodec.WriteCommandRequest(
                new CommandRequest<object?> { RequestId = marker, Command = marker, Vantage = marker }));
            await ReceiveRawWhereAsync(client, TestBudgets.Op, "refusal of the marker request", raw =>
            {
                if (raw.Contains(marker))
                {
                    return true;
                }
                received.Add(raw);
                return false;
            });
        }

        private static async Task AssertNothingWasLeftAsync(TestClient client)
        {
            string late;
            try
            {
                late = await client.ReceiveAsync(TestBudgets.Quiet);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            throw new Xunit.Sdk.XunitException("a message arrived after everything sent was said to have been read: " + late);
        }

        /// <summary>As <see cref="DrainToLatestStreamDataAsync(TestClient, TimeSpan)"/>, up to what <see cref="ReceiveAllSentAsync(ChannelEngine, TestClient)"/> reads instead of up to a silence.</summary>
        public static async Task<StreamData?> DrainToLatestStreamDataAsync(ChannelEngine engine, TestClient client)
        {
            var seen = await DrainAllStreamDataAsync(engine, client);
            return seen.Count == 0 ? null : seen[seen.Count - 1];
        }

        /// <summary>As <see cref="DrainAllStreamDataAsync(TestClient, TimeSpan)"/>, up to what <see cref="ReceiveAllSentAsync(ChannelEngine, TestClient)"/> reads instead of up to a silence.</summary>
        public static async Task<System.Collections.Generic.List<StreamData>> DrainAllStreamDataAsync(ChannelEngine engine, TestClient client)
        {
            var seen = new System.Collections.Generic.List<StreamData>();
            foreach (var raw in await ReceiveAllSentAsync(engine, client))
            {
                if (EnvelopeCodec.ParseServerMessage(raw) is StreamData streamData)
                {
                    seen.Add(streamData);
                }
            }
            return seen;
        }

        /// <summary>
        /// Ticks the engine and returns once every connected screen's outbox has
        /// been pumped. A topic that keeps only its newest frame loses each
        /// reading a later tick overwrites before the pump has sent it, so a test
        /// asserting on every reading of such a topic ticks through this.
        /// </summary>
        internal static void TickAndWaitForOutboxes(ChannelEngine engine, double ut, KspSnapshot? snapshot, TimeSpan timeout)
        {
            engine.TickAndWait(ut, snapshot, timeout);
            var deadline = DateTime.UtcNow + timeout;
            while (engine.AnySessionHasQueuedFrames())
            {
                if (DateTime.UtcNow > deadline)
                {
                    throw new TimeoutException("the outboxes still held frames " + timeout.TotalMilliseconds + " ms after the tick at UT " + ut);
                }
                Thread.Sleep(1);
            }
        }

        /// <summary>
        /// Returns once every connected screen's outbox has been pumped, for a
        /// test that has released a hold on the frames that keep only their
        /// newest and is about to deliver another.
        /// </summary>
        internal static void WaitForOutboxes(ChannelEngine engine, TimeSpan timeout)
        {
            var deadline = DateTime.UtcNow + timeout;
            while (engine.AnySessionHasQueuedFrames())
            {
                if (DateTime.UtcNow > deadline)
                {
                    throw new TimeoutException("the outboxes still held frames after " + timeout.TotalMilliseconds + " ms");
                }
                Thread.Sleep(1);
            }
        }

        /// <summary>The next message of type <typeparamref name="T"/>. Every other message read first goes into <paramref name="passedOver"/>, or is dropped when that is null.</summary>
        public static async Task<T> ReceiveTypedAsync<T>(
            TestClient client, TimeSpan timeout, System.Collections.Generic.List<string>? passedOver = null) where T : class
        {
            var deadline = DateTime.UtcNow + timeout;
            while (true)
            {
                var remaining = deadline - DateTime.UtcNow;
                if (remaining <= TimeSpan.Zero)
                {
                    throw new TimeoutException($"No {typeof(T).Name} arrived within {timeout}.");
                }
                var raw = await client.ReceiveAsync(remaining);
                if (EnvelopeCodec.ParseServerMessage(raw) is T typed)
                {
                    return typed;
                }
                passedOver?.Add(raw);
            }
        }

        /// <summary>
        /// The raw text of the next message <paramref name="wanted"/> accepts,
        /// under one deadline for the whole wait however many other messages
        /// arrive first. <paramref name="what"/> names the awaited message in
        /// the failure.
        /// </summary>
        public static async Task<string> ReceiveRawWhereAsync(TestClient client, TimeSpan timeout, string what, Func<string, bool> wanted)
        {
            var deadline = DateTime.UtcNow + timeout;
            while (true)
            {
                var remaining = deadline - DateTime.UtcNow;
                if (remaining <= TimeSpan.Zero)
                {
                    throw new TimeoutException($"No {what} arrived within {timeout}.");
                }
                string raw;
                try
                {
                    raw = await client.ReceiveAsync(remaining);
                }
                catch (OperationCanceledException stopped)
                {
                    throw new TimeoutException($"No {what} arrived within {timeout}.", stopped);
                }
                if (wanted(raw))
                {
                    return raw;
                }
            }
        }

        internal sealed class TestClient : IAsyncDisposable
        {
            private readonly ClientWebSocket _socket = new ClientWebSocket();

            // AllowSynchronousContinuations: when the pump thread hands a frame
            // to a test that is already parked in ReceiveAsync, run that
            // reader's continuation INLINE on the pump thread instead of
            // queuing it to the thread pool. Together with the dedicated pump
            // thread below, this takes the whole server->client delivery path
            // off the thread pool. That is the fix for this suite's flake: the
            // failures were never a server/engine wedge (the engine's Courier
            // and Outbox run on dedicated threads and were always found idle at
            // the stall): they were the async CLIENT pipeline starving under
            // CPU contention, so a frame the server had already sent was not
            // picked up before the 10s per-op deadline.
            private readonly Channel<string> _incoming = Channel.CreateUnbounded<string>(
                new UnboundedChannelOptions
                {
                    AllowSynchronousContinuations = true,
                    SingleWriter = true,
                    SingleReader = false,
                });
            /// <summary>
            /// Binary-lane frames, kept off the string channel above rather
            /// than shoved through it. The pump splits on the same magic byte
            /// the real client's <c>decodeFrame</c> splits on, so a test
            /// reading telemetry never has to step over a frame of audio, and a
            /// binary frame is never handed to a UTF-8 decoder here either.
            /// </summary>
            private readonly Channel<byte[]> _incomingBinary = Channel.CreateUnbounded<byte[]>(
                new UnboundedChannelOptions
                {
                    AllowSynchronousContinuations = true,
                    SingleWriter = true,
                    SingleReader = false,
                });
            /// <summary>The game-state frames, kept aside like the greeting so a test counting the frames it asked for never steps over one.</summary>
            private readonly Channel<GameState> _gameStates = Channel.CreateUnbounded<GameState>();
            private readonly TaskCompletionSource<Hello> _hello = new TaskCompletionSource<Hello>(TaskCreationOptions.RunContinuationsAsynchronously);
            private readonly CancellationTokenSource _pumpCts = new CancellationTokenSource();
            private Thread? _pumpThread;
            /// <summary>What ended the receive pump, when that was anything but this client's own disposal or the server closing the socket.</summary>
            private volatile Exception? _pumpFault;

            public static async Task<TestClient> ConnectAsync(int port, TimeSpan timeout, string query = "")
            {
                var client = new TestClient();
                using var connectCts = new CancellationTokenSource(timeout);
                await client._socket.ConnectAsync(new Uri($"ws://127.0.0.1:{port}/{query}"), connectCts.Token);
                client._pumpThread = new Thread(client.PumpLoop)
                {
                    IsBackground = true,
                    Name = "WsTestHarness-Pump",
                };
                client._pumpThread.Start();
                return client;
            }

            // Runs on a DEDICATED thread and BLOCKS on each receive rather than
            // awaiting it. The socket engine signals this thread's blocked wait
            // directly on completion, so frame delivery no longer depends on a
            // thread-pool worker being schedulable: the property that made the
            // suite robust to the CPU-starvation flake. Writes land via
            // TryWrite (the channel is unbounded, so it always succeeds and
            // never blocks the pump).
            private void PumpLoop()
            {
                var buffer = new byte[16384];
                try
                {
                    while (_socket.State == WebSocketState.Open && !_pumpCts.IsCancellationRequested)
                    {
                        using var ms = new MemoryStream();
                        WebSocketReceiveResult result;
                        do
                        {
                            result = _socket
                                .ReceiveAsync(new ArraySegment<byte>(buffer), _pumpCts.Token)
                                .GetAwaiter()
                                .GetResult();
                            if (result.MessageType == WebSocketMessageType.Close)
                            {
                                return;
                            }
                            ms.Write(buffer, 0, result.Count);
                        } while (!result.EndOfMessage);

                        var frame = ms.ToArray();
                        if (BinaryLane.IsBinaryFrame(frame, 0, frame.Length))
                        {
                            _incomingBinary.Writer.TryWrite(frame);
                        }
                        else
                        {
                            var text = Encoding.UTF8.GetString(frame);
                            // The greeting belongs to the connection and not to anything a test asked for, so it is kept aside for the tests that are about it.
                            if (text.StartsWith("{\"type\":\"hello\"", StringComparison.Ordinal))
                            {
                                var hello = EnvelopeCodec.ParseHello(text);
                                _seenEpoch = hello.TimelineEpoch;
                                _hello.TrySetResult(hello);
                                continue;
                            }
                            if (text.StartsWith("{\"type\":\"game-state\"", StringComparison.Ordinal))
                            {
                                var state = EnvelopeCodec.ParseGameState(text);
                                _seenEpoch = state.TimelineEpoch;
                                _gameStates.Writer.TryWrite(state);
                                continue;
                            }
                            var stated = Regex.Match(text, "\"timelineEpoch\":(\\d+)");
                            if (stated.Success)
                            {
                                _seenEpoch = Math.Max(_seenEpoch, int.Parse(stated.Groups[1].Value));
                            }
                            _incoming.Writer.TryWrite(text);
                        }
                    }
                }
                catch (Exception ended)
                {
                    // Any exception ends the loop and none may escape, since
                    // that would fault a background thread and take the test
                    // host with it. Disposal ends the pump this way on every
                    // test, so only an exception from a client still in use
                    // is kept for the reads and sends that will now starve.
                    if (!_pumpCts.IsCancellationRequested)
                    {
                        _pumpFault = ended;
                    }
                }
                finally
                {
                    // No hello can arrive once the pump has stopped, so a wait
                    // for one fails now, with the cause, instead of at its deadline.
                    _hello.TrySetException(new InvalidOperationException(
                        "The connection's receive pump stopped before the server's hello arrived.", _pumpFault));
                }
            }

            /// <summary>The next game-state frame the server sent this connection.</summary>
            public async Task<GameState> GameStateAsync(TimeSpan timeout)
            {
                using var cts = new CancellationTokenSource(timeout);
                return await _gameStates.Reader.ReadAsync(cts.Token);
            }

            /// <summary>Assert no game-state frame arrives in this window.</summary>
            public async Task AssertNoGameStateAsync(TimeSpan window)
            {
                using var cts = new CancellationTokenSource(window);
                await Xunit.Assert.ThrowsAnyAsync<OperationCanceledException>(async () =>
                    await _gameStates.Reader.ReadAsync(cts.Token));
            }

            /// <summary>The greeting the server opened this connection with.</summary>
            public async Task<Hello> HelloAsync(TimeSpan timeout)
            {
                try
                {
                    return await _hello.Task.WaitAsync(timeout);
                }
                catch (TimeoutException)
                {
                    throw new TimeoutException($"No hello arrived within {timeout}.");
                }
            }

            /// <summary>
            /// Sends <paramref name="text"/>, giving a command written with no
            /// timeline this connection's own, as the real client always does. A
            /// test about what a stale or absent one does writes its own.
            /// </summary>
            public async Task SendAsync(string text)
            {
                await SendWithinBudgetAsync(Encoding.UTF8.GetBytes(await WithTimeline(text)), WebSocketMessageType.Text);
            }

            private async Task<string> WithTimeline(string text)
            {
                if (!text.Contains(Unstated))
                {
                    return text;
                }
                var hello = await HelloAsync(TestBudgets.Op);
                return text.Replace(Unstated, "\"seenBootId\":\"" + hello.BootId + "\",\"seenEpoch\":" + _seenEpoch);
            }

            private const string Unstated = "\"seenBootId\":\"\",\"seenEpoch\":0";

            private volatile int _seenEpoch;

            internal Task SendRawAsync(string text)
            {
                return SendWithinBudgetAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text);
            }

            /// <summary>
            /// Send raw bytes up the socket as a WebSocket binary frame, which
            /// nothing in the protocol accepts. Exists so the inbound refusal
            /// can be exercised as a client would trip it, rather than by
            /// calling the guard directly.
            /// </summary>
            public Task SendBytesAsync(byte[] bytes)
            {
                return SendWithinBudgetAsync(bytes, WebSocketMessageType.Binary);
            }

            private async Task SendWithinBudgetAsync(byte[] bytes, WebSocketMessageType type)
            {
                using var cts = new CancellationTokenSource(TestBudgets.Op);
                try
                {
                    await _socket.SendAsync(new ArraySegment<byte>(bytes), type, true, cts.Token);
                }
                catch (OperationCanceledException stopped)
                {
                    throw new TimeoutException($"The socket did not take a {bytes.Length} byte {type} message within {TestBudgets.Op}.", stopped);
                }
            }

            public async Task<string> ReceiveAsync(TimeSpan timeout)
            {
                lock (_handedBack)
                {
                    if (_handedBack.Count > 0)
                    {
                        var first = _handedBack[0];
                        _handedBack.RemoveAt(0);
                        return first;
                    }
                }
                return await ReadWithinAsync(_incoming.Reader, timeout);
            }

            private readonly System.Collections.Generic.List<string> _handedBack = new System.Collections.Generic.List<string>();

            /// <summary>Makes messages already read the next ones to be read, in the order given.</summary>
            internal void HandBack(System.Collections.Generic.IReadOnlyCollection<string> messages)
            {
                lock (_handedBack)
                {
                    _handedBack.InsertRange(0, messages);
                }
            }

            /// <summary>
            /// The next item, or an <see cref="OperationCanceledException"/>
            /// after <paramref name="timeout"/>, which says so when the receive
            /// pump had already failed and nothing more could have arrived.
            /// </summary>
            private async Task<T> ReadWithinAsync<T>(ChannelReader<T> reader, TimeSpan timeout)
            {
                using var cts = new CancellationTokenSource(timeout);
                try
                {
                    var item = await reader.ReadAsync(cts.Token);
                    /*
                     * The channel resumes a parked reader inline on the pump thread, so
                     * without this hop the rest of the test body would run there. A test
                     * that then ticks the engine synchronously stops the socket being
                     * read for as long as it does, and once the loopback buffers are full
                     * the server's write stalls until its limit drops the connection.
                     */
                    if (Thread.CurrentThread == _pumpThread)
                    {
                        await Task.Yield();
                    }
                    return item;
                }
                catch (OperationCanceledException) when (_pumpFault is { } fault)
                {
                    throw new OperationCanceledException(
                        $"Nothing arrived within {timeout}, and the connection's receive pump had already stopped: {fault.Message}", fault);
                }
            }

            /// <summary>The next binary-lane frame, still as bytes.</summary>
            public async Task<byte[]> ReceiveBinaryAsync(TimeSpan timeout)
            {
                return await ReadWithinAsync(_incomingBinary.Reader, timeout);
            }

            /// <summary>
            /// Assert nothing arrives on the binary channel in this window. The
            /// twin of <see cref="AssertNoMessageArrivesAsync"/>, and the shape
            /// the "declared, never inferred" test needs: a channel that did
            /// not opt in must put nothing at all on this lane, which is not
            /// the same as it putting something wrong on it.
            /// </summary>
            public async Task AssertNoBinaryFrameArrivesAsync(TimeSpan window)
            {
                using var cts = new CancellationTokenSource(window);
                await Xunit.Assert.ThrowsAnyAsync<OperationCanceledException>(async () =>
                    await _incomingBinary.Reader.ReadAsync(cts.Token));
            }

            public async Task AssertNoMessageArrivesAsync(TimeSpan window)
            {
                await Xunit.Assert.ThrowsAnyAsync<OperationCanceledException>(() => ReceiveAsync(window));
            }

            public ValueTask DisposeAsync()
            {
                _pumpCts.Cancel();
                // Abort() (not just Dispose) forces a pending blocking
                // ReceiveAsync on the pump thread to throw RIGHT NOW rather than
                // waiting on token propagation, so teardown doesn't stall while
                // the pump sits in a receive that has no more data coming.
                try { _socket.Abort(); } catch { }
                _socket.Dispose();
                // Deliberately NOT joining the pump thread here. It is a
                // background thread that unblocks off the Abort/Dispose above
                // and exits on its own; it holds no shared state past this
                // point and dies with the process. Joining would stall teardown
                // whenever ClientWebSocket.Abort doesn't interrupt the blocking
                // receive promptly, which, across ~100 tests, added ~minutes.
                return ValueTask.CompletedTask;
            }
        }
    }
}
