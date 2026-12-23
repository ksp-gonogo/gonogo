using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host;
using Sitrep.Transport;
using Sitrep.Vendor.Fleck;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The outbox over the real Fleck connection, on a socket that writes at a
    /// fixed byte rate, as a slow link does. A client probes a quiet connection
    /// with a ping and drops it when no frame answers within a couple of seconds,
    /// so whatever a large answer costs in write time must not stand between the
    /// ping and its pong.
    /// </summary>
    public class ChannelOutboxControlLaneTests
    {
        private const int BytesPerSecond = 10 * 1024 * 1024;
        private const int FiveMegabytes = 5 * 1024 * 1024;
        private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);

        [Fact]
        public void APongIsWrittenBeforeAFiveMegabyteReplyQueuedAheadOfItFinishes()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishReliable(Reply('a', FiveMegabytes));
                link.WaitForWriteStarted();

                outbox.PublishControl(Encoding.UTF8.GetBytes("{\"type\":\"pong\",\"nonce\":\"1\"}"));

                var frames = link.WaitForFrames(2);
                Assert.Equal("{\"type\":\"pong\",\"nonce\":\"1\"}", frames[0].Text);
                Assert.Equal(FiveMegabytes, frames[1].Bytes.Length);
                Assert.True(frames[0].WrittenAt < frames[1].WrittenAt);
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void APongGoesAheadOfQueuedRepliesForAClientThatTakesFramesWhole()
        {
            var link = new SlowLink(BytesPerSecond, "/");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishReliable(Reply('a', 1024 * 1024));
                outbox.PublishReliable(Reply('b', 1024 * 1024));
                outbox.PublishReliable(Reply('c', 1024 * 1024));
                link.WaitForWriteStarted();

                outbox.PublishControl(Encoding.UTF8.GetBytes("pong"));

                var frames = link.WaitForFrames(4);
                Assert.Equal(new[] { 'a', 'p', 'b', 'c' }, frames.Select(frame => (char)frame.Bytes[0]).ToArray());
                Assert.All(link.Writes(), write => Assert.NotEqual(BinaryLane.Magic, write[0]));
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void TelemetryKeepsFlowingWhileALargeReplyIsWritten()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishReliable(Reply('a', FiveMegabytes));
                var reading = 0;
                while (link.WaitForFrames(0).Count == 0 || link.WaitForFrames(0).All(frame => frame.Bytes.Length != FiveMegabytes))
                {
                    outbox.PublishTelemetry("vessel.flight", Encoding.UTF8.GetBytes("reading-" + reading++));
                    Thread.Sleep(20);
                    Assert.True(reading < 1000, "the reply never finished");
                }

                var frames = link.WaitForFrames(0);
                var replyAt = frames.FindIndex(frame => frame.Bytes.Length == FiveMegabytes);
                Assert.True(replyAt >= 5, "only " + replyAt + " telemetry frames arrived while the reply was written");
                Assert.All(frames.Take(replyAt), frame => Assert.StartsWith("reading-", frame.Text));
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void RepliesKeepTheirOrderWhenSplit()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishReliable(Reply('a', 300 * 1024));
                outbox.PublishReliable(Encoding.UTF8.GetBytes("ack"));
                outbox.PublishReliable(Reply('b', 200 * 1024 + 7));
                outbox.PublishReliable(Reply('c', ChannelOutbox.LargeFrameBytes));
                outbox.PublishReliable(Reply('d', 2 * ChannelOutbox.LargeFrameBytes));

                var frames = link.WaitForFrames(5);
                Assert.Equal(new[] { 'a', 'a', 'b', 'c', 'd' }, frames.Select(frame => (char)frame.Bytes[0]).ToArray());
                Assert.Equal("ack", frames[1].Text);
                Assert.Equal(new[] { 300 * 1024, 3, 200 * 1024 + 7, ChannelOutbox.LargeFrameBytes, 2 * ChannelOutbox.LargeFrameBytes }, frames.Select(frame => frame.Bytes.Length).ToArray());
                Assert.All(frames.Where(frame => frame.Bytes.Length > 3), frame => Assert.All(frame.Bytes, b => Assert.Equal(frame.Bytes[0], b)));
                Assert.All(link.Writes(), write => Assert.True(write.Length <= ChannelOutbox.LargeFrameBytes + BinaryLane.FramePartPrefixBytes));
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void ATopicsLatestFrameWaitsForItsOwnEarlierFrameHeldBehindALargeReply()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishReliable(Reply('a', FiveMegabytes));
                outbox.PublishReliable(Encoding.UTF8.GetBytes("kept-x"), "x");
                link.WaitForWriteStarted();
                outbox.PublishTelemetry("x", Encoding.UTF8.GetBytes("latest-x"));
                outbox.PublishTelemetry("y", Encoding.UTF8.GetBytes("latest-y"));

                var frames = link.WaitForFrames(4).Select(frame => frame.Bytes.Length == FiveMegabytes ? "reply" : frame.Text).ToArray();
                Assert.Equal(new[] { "latest-y", "reply", "kept-x", "latest-x" }, frames);
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void ABodyMapGoesInPartsSoNoWriteHoldsTheSocketForLong()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishBulk("bodies.texture.Kerbin", Reply('k', FiveMegabytes));

                var frames = link.WaitForFrames(1);
                Assert.Equal(FiveMegabytes, frames[0].Bytes.Length);
                Assert.All(frames[0].Bytes, b => Assert.Equal((byte)'k', b));
                Assert.All(link.Writes(), write => Assert.True(write.Length <= ChannelOutbox.LargeFrameBytes + BinaryLane.FramePartPrefixBytes, "one write of " + write.Length + " bytes"));
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void APongAndTelemetryArriveWhileABodyMapIsStillBeingSent()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishBulk("bodies.texture.Mun", Reply('m', FiveMegabytes));
                link.WaitForWriteStarted();
                outbox.PublishControl(Encoding.UTF8.GetBytes("pong"));
                var reading = 0;
                while (link.WaitForFrames(0).All(frame => frame.Bytes.Length != FiveMegabytes))
                {
                    outbox.PublishTelemetry("vessel.flight", Encoding.UTF8.GetBytes("reading-" + reading++));
                    Thread.Sleep(20);
                    Assert.True(reading < 1000, "the map never finished");
                }

                var frames = link.WaitForFrames(0);
                var mapAt = frames.FindIndex(frame => frame.Bytes.Length == FiveMegabytes);
                Assert.Equal("pong", frames[0].Text);
                Assert.True(mapAt >= 6, "only " + mapAt + " frames arrived while the map was sent");
                Assert.All(frames[mapAt].Bytes, b => Assert.Equal((byte)'m', b));
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void ALargeReplyAndABodyMapNeverMixTheirParts()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishBulk("bodies.texture.Kerbin", Reply('k', 1024 * 1024));
                outbox.PublishBulk("bodies.texture.Mun", Reply('m', 1024 * 1024));
                link.WaitForWriteStarted();
                outbox.PublishReliable(Reply('r', 1024 * 1024));
                outbox.PublishReliable(Encoding.UTF8.GetBytes("ack"));

                var frames = link.WaitForFrames(4);
                Assert.Equal(new[] { 1024 * 1024, 1024 * 1024, 3, 1024 * 1024 }, frames.Select(frame => frame.Bytes.Length).ToArray());
                Assert.Equal(new[] { 'k', 'r', 'a', 'm' }, frames.Select(frame => (char)frame.Bytes[0]).ToArray());
                Assert.All(frames.Where(frame => frame.Bytes.Length > 3), frame => Assert.All(frame.Bytes, b => Assert.Equal(frame.Bytes[0], b)));
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void OtherTopicsAndCommandAnswersGoWhileALargeFrameWaitsForABodyMap()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishBulk("bodies.texture.Kerbin", Reply('k', FiveMegabytes));
                link.WaitForWriteStarted();
                outbox.PublishReliable(Reply('p', 1024 * 1024), "vessel.parts");
                outbox.PublishReliable(Encoding.UTF8.GetBytes("gap-flight"), "vessel.flight");
                outbox.PublishReliable(Encoding.UTF8.GetBytes("next-parts"), "vessel.parts");
                outbox.PublishAnswer(Encoding.UTF8.GetBytes("answer"));

                var frames = link.WaitForFrames(5).Select(frame => frame.Bytes.Length > 100 ? ((char)frame.Bytes[0]).ToString() : frame.Text).ToArray();
                Assert.Equal(new[] { "gap-flight", "answer", "k", "p", "next-parts" }, frames);
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void ACommandAnswerGoesWhileALargeFrameIsStillBeingSent()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishReliable(Reply('h', FiveMegabytes), "vessel.parts");
                link.WaitForWriteStarted();
                outbox.PublishAnswer(Encoding.UTF8.GetBytes("answer"));

                var frames = link.WaitForFrames(2);
                Assert.Equal("answer", frames[0].Text);
                Assert.Equal(FiveMegabytes, frames[1].Bytes.Length);
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void ABodyMapStillFinishesUnderASteadyRunOfReliableFrames()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishBulk("bodies.texture.Kerbin", Reply('k', FiveMegabytes));
                var reading = 0;
                while (link.WaitForFrames(0).All(frame => frame.Bytes.Length != FiveMegabytes))
                {
                    outbox.PublishReliable(Encoding.UTF8.GetBytes("gap-" + reading++), "vessel.flight");
                    Thread.Sleep(1);
                    Assert.True(reading < 5000, "the map never finished");
                }
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void LiveReadingsAndAnswersDoNotWaitForRecordedHistory()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                for (var i = 0; i < 20; i++)
                {
                    outbox.PublishHistory(Reply('p', 92 * 1024), "vessel.parts");
                    outbox.PublishHistory(Encoding.UTF8.GetBytes("old-flight-" + i), "vessel.flight");
                }
                link.WaitForWriteStarted();
                outbox.PublishTelemetry("vessel.flight", Encoding.UTF8.GetBytes("live-flight"));
                outbox.PublishReliable(Encoding.UTF8.GetBytes("gap-comms"), "vessel.comms");
                outbox.PublishAnswer(Encoding.UTF8.GetBytes("answer"));

                var frames = link.WaitForFrames(43).Select(Label).ToList();
                var lastLive = new[] { "live-flight", "gap-comms", "answer" }.Max(frames.IndexOf);
                Assert.True(lastLive < 6, "a live frame waited behind " + lastLive + " others");
                Assert.Equal(Enumerable.Range(0, 20).Select(i => "old-flight-" + i), frames.Where(frame => frame.StartsWith("old-", StringComparison.Ordinal)));
                Assert.Equal(20, frames.Count(frame => frame == "p"));
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void ASteadyRunOfRepliesDoesNotKeepTheLatestReadingFromGoing()
        {
            var link = new SlowLink(200 * 1024, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishAnswer(Reply('a', 4 * 1024));
                link.WaitForWriteStarted();
                outbox.PublishTelemetry("time.warp", Encoding.UTF8.GetBytes("warp"));
                for (var i = 0; i < 200; i++)
                {
                    outbox.PublishAnswer(Reply('a', 4 * 1024));
                    Thread.Sleep(2);
                }

                var frames = link.WaitForFrames(202).Select(Label).ToList();
                Assert.True(frames.IndexOf("warp") < 40, "the reading waited behind " + frames.IndexOf("warp") + " replies");
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void ClearingATopicDropsItsRecordedHistory()
        {
            var link = new SlowLink(BytesPerSecond, "/?parts=1");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishReliable(Reply('a', FiveMegabytes));
                link.WaitForWriteStarted();
                outbox.PublishHistory(Encoding.UTF8.GetBytes("old-flight"), "vessel.flight");
                outbox.PublishHistory(Encoding.UTF8.GetBytes("old-comms"), "vessel.comms");
                outbox.ClearTopic("vessel.flight");

                var frames = link.WaitForFrames(2).Select(Label).ToList();
                Assert.Equal(new[] { "a", "old-comms" }, frames);
                Assert.False(outbox.HasQueuedFrames);
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Fact]
        public void ABodyMapGoesWholeToAClientThatTakesFramesWhole()
        {
            var link = new SlowLink(BytesPerSecond, "/");
            var outbox = new ChannelOutbox(link.Connection);
            try
            {
                outbox.PublishBulk("bodies.texture.Kerbin", Reply('k', 1024 * 1024));

                link.WaitForFrames(1);
                Assert.Equal(new[] { 1024 * 1024 }, link.Writes().Select(write => write.Length).ToArray());
            }
            finally
            {
                outbox.Stop();
            }
        }

        [Theory]
        [InlineData("/?parts=1", true)]
        [InlineData("/?vantage=ksc&parts=1", true)]
        [InlineData("/?parts=0", false)]
        [InlineData("/", false)]
        [InlineData("", false)]
        public void TheClientAsksForPartsInItsOpeningQuery(string target, bool joinsParts)
        {
            var link = new SlowLink(BytesPerSecond, target);
            Assert.Equal(joinsParts, ChannelOutbox.ClientJoinsParts(link.Connection));
        }

        private static byte[] Reply(char fill, int length) => Enumerable.Repeat((byte)fill, length).ToArray();

        /// <summary>A short frame's text, or the byte a large one is filled with.</summary>
        private static string Label(Frame frame) => frame.Bytes.Length > 100 ? ((char)frame.Bytes[0]).ToString() : frame.Text;

        private sealed class Frame
        {
            public Frame(byte[] bytes, long writtenAt)
            {
                Bytes = bytes;
                WrittenAt = writtenAt;
            }

            public byte[] Bytes { get; }
            public long WrittenAt { get; }
            public string Text => Encoding.UTF8.GetString(Bytes);
        }

        /// <summary>
        /// A Fleck connection over a socket that takes as long to write each frame
        /// as its length at <c>bytesPerSecond</c>, and a client on the far side
        /// that joins frame parts back into the frames they were cut from.
        /// </summary>
        private sealed class SlowLink : IWebSocketConnection
        {
            private readonly object _lock = new object();
            private readonly int _bytesPerSecond;
            private readonly List<byte[]> _writes = new List<byte[]>();
            private readonly List<Frame> _frames = new List<Frame>();
            private readonly List<byte> _joining = new List<byte>();
            private long _writeCount;
            private int _started;

            public SlowLink(int bytesPerSecond, string requestTarget)
            {
                _bytesPerSecond = bytesPerSecond;
                ConnectionInfo = new Info(requestTarget);
                var type = typeof(ITransportConnection).Assembly.GetType("Sitrep.Transport.FleckTransportConnection", throwOnError: true)!;
                Connection = (ITransportConnection)Activator.CreateInstance(
                    type, BindingFlags.Instance | BindingFlags.Public | BindingFlags.CreateInstance, null, new object[] { this }, null)!;
            }

            public ITransportConnection Connection { get; }

            public List<byte[]> Writes()
            {
                lock (_lock)
                {
                    return _writes.ToList();
                }
            }

            /// <summary>Waits until the socket has begun writing its first frame.</summary>
            public void WaitForWriteStarted()
            {
                var deadline = DateTime.UtcNow + Timeout;
                while (Volatile.Read(ref _started) == 0)
                {
                    Assert.True(DateTime.UtcNow < deadline, "timed out waiting for a write to start");
                    Thread.Sleep(1);
                }
            }

            public List<Frame> WaitForFrames(int count)
            {
                var deadline = DateTime.UtcNow + Timeout;
                while (true)
                {
                    lock (_lock)
                    {
                        if (_frames.Count >= count)
                        {
                            return _frames.ToList();
                        }
                    }
                    Assert.True(DateTime.UtcNow < deadline, "timed out waiting for " + count + " frames");
                    Thread.Sleep(1);
                }
            }

            public Task Send(byte[] message)
            {
                Interlocked.Increment(ref _started);
                var copy = (byte[])message.Clone();
                var delay = TimeSpan.FromSeconds((double)copy.Length / _bytesPerSecond);
                return Task.Delay(delay).ContinueWith(_ => Written(copy));
            }

            private void Written(byte[] write)
            {
                lock (_lock)
                {
                    var order = ++_writeCount;
                    _writes.Add(write);
                    if (write.Length >= BinaryLane.FramePartPrefixBytes && write[0] == BinaryLane.Magic && write[1] == BinaryLane.LaneFramePart)
                    {
                        _joining.AddRange(write.Skip(BinaryLane.FramePartPrefixBytes));
                        if ((write[2] & BinaryLane.FramePartFinal) != 0)
                        {
                            _frames.Add(new Frame(_joining.ToArray(), order));
                            _joining.Clear();
                        }
                        return;
                    }
                    _frames.Add(new Frame(write, order));
                }
            }

            public Action? OnOpen { get; set; }
            public Action? OnClose { get; set; }
            public Action<string>? OnMessage { get; set; }
            public Action<byte[]>? OnBinary { get; set; }
            public Action<byte[]>? OnPing { get; set; }
            public Action<byte[]>? OnPong { get; set; }
            public Action<Exception>? OnError { get; set; }
            public IWebSocketConnectionInfo ConnectionInfo { get; }
            public bool IsAvailable => true;
            public Task Send(string message) => Task.CompletedTask;
            public Task SendPing(byte[] message) => Task.CompletedTask;
            public Task SendPong(byte[] message) => Task.CompletedTask;
            public void Close() { }
            public void Close(int code) { }
            public bool HasSendRoom => false;

            public void Abort() { }

            private sealed class Info : IWebSocketConnectionInfo
            {
                public Info(string path)
                {
                    Path = path;
                }

                public string? SubProtocol => null;
                public string? Origin => null;
                public string? Host => null;
                public string Path { get; }
                public string? ClientIpAddress => null;
                public int ClientPort => 0;
                public IDictionary<string, string>? Cookies => null;
                public IDictionary<string, string>? Headers => null;
                public Guid Id { get; } = Guid.NewGuid();
                public string? NegotiatedSubProtocol => null;
            }
        }
    }
}
