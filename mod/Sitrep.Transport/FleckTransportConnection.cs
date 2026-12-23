using System;
using System.Collections.Generic;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Sitrep.Vendor.Fleck;

namespace Sitrep.Transport
{
    /// <summary>
    /// Wraps a single vendored-Fleck <see cref="IWebSocketConnection"/> behind the
    /// transport seam. Nothing outside this file (and <see cref="FleckTransportListener"/>)
    /// should ever touch a <c>Sitrep.Vendor.Fleck</c> type directly.
    /// </summary>
    internal sealed class FleckTransportConnection : ITransportConnection, IPromptSends, ISendDrained, IRequestTarget
    {
        private readonly IWebSocketConnection _socket;

        // Single-flight send state: Fleck only write-serializes internally for
        // its SSL (QueuedStream) path -- the plain-TCP path used here issues a
        // raw NetworkStream.BeginWrite per Send() call, which throws
        // InvalidOperationException if a second BeginWrite lands before the
        // first completes. SocketWrapper.Send catches that and returns null
        // rather than a Task. So TrySend must never let two sends be in
        // flight at once; everything below exists to enforce that, guarded by
        // _sendLock.
        private readonly object _sendLock = new object();
        private readonly Queue<byte[]> _sendQueue = new Queue<byte[]>();
        private readonly Queue<byte[]> _controlQueue = new Queue<byte[]>();
        private bool _sending;

        /// <summary>
        /// The socket send buffer asked of the OS. A frame counts as written once
        /// the kernel has taken it, and a control frame can only overtake what has
        /// not been, so the kernel's own queue is time every control frame waits
        /// behind. Left to grow, it reaches megabytes, seconds of a slow link.
        /// </summary>
        internal const int KernelSendBufferBytes = 256 * 1024;

        /// <summary>
        /// Bytes a peer may leave unwritten before it is dropped. A peer that has
        /// stopped reading would otherwise grow the queue for as long as the
        /// engine keeps answering it.
        /// </summary>
        internal const long DefaultMaxQueuedBytes = 32L * 1024 * 1024;

        private const ushort OverflowCloseCode = 1013;

        /// <summary>
        /// How long one write may stay unfinished, with no room left in the socket,
        /// before the peer is dropped. A path that goes half-dead (a tunnel that lost the flow, a peer that vanished
        /// without a reset) leaves the write pending with no error, and keepalive
        /// does not fire for data that is waiting to be acknowledged, so without
        /// this limit the stream stops for good while the client believes it is
        /// connected and never reconnects.
        /// </summary>
        internal static readonly TimeSpan DefaultSendStallLimit = TimeSpan.FromSeconds(20);

        private readonly long _maxQueuedBytes;
        private readonly TimeSpan _sendStallLimit;
        private readonly Timer _stallTimer;
        private long _queuedBytes;
        private long _sendStartedTicks;
        private int _sendingBytes;

        public FleckTransportConnection(IWebSocketConnection socket)
            : this(socket, DefaultMaxQueuedBytes)
        {
        }

        public FleckTransportConnection(IWebSocketConnection socket, long maxQueuedBytes)
            : this(socket, maxQueuedBytes, DefaultSendStallLimit)
        {
        }

        public FleckTransportConnection(IWebSocketConnection socket, long maxQueuedBytes, TimeSpan sendStallLimit)
        {
            _maxQueuedBytes = maxQueuedBytes;
            _sendStallLimit = sendStallLimit;
            _stallTimer = new Timer(_ => CheckSendStall(), null, Timeout.Infinite, Timeout.Infinite);
            _socket = socket ?? throw new ArgumentNullException(nameof(socket));
            Id = socket.ConnectionInfo.Id.ToString("N");
            RequestTarget = socket.ConnectionInfo.Path ?? "";
            BoundKernelSendBuffer();

            socket.OnMessage = message => Deliver(Encoding.UTF8.GetBytes(message));
            socket.OnBinary = Deliver;
            socket.OnClose = RaiseClosed;
            // A peer that resets the connection (one that aborts with frames still
            // unread, which a closing browser tab does) surfaces as a read error, and
            // Fleck's Close then returns early because the socket no longer reports
            // itself connected, so OnClose never comes. Every read error ends the
            // connection, so it is the close.
            socket.OnError = error =>
            {
                FleckLog.Info("socket error on connection " + Id, error);
                RaiseClosed();
            };
        }

        private readonly object _closedLock = new object();
        private bool _closedRaised;
        private Action? _closed;

        /// <summary>Raises <see cref="Closed"/> once, whichever of Fleck's two ends arrives first.</summary>
        private void RaiseClosed()
        {
            Action? handlers;
            lock (_closedLock)
            {
                if (_closedRaised)
                {
                    return;
                }
                _closedRaised = true;
                handlers = _closed;
            }
            handlers?.Invoke();
        }

        public string Id { get; }

        public string RequestTarget { get; }

        public event Action? Drained;

        private void BoundKernelSendBuffer()
        {
            try
            {
                if (_socket is WebSocketConnection connection && connection.Socket != null)
                {
                    connection.Socket.SendBufferSize = KernelSendBufferBytes;
                }
            }
            catch (Exception)
            {
                // A socket that refuses the option keeps the OS default, which only costs control frames time.
            }
        }

        // Early-message buffer (fixes a genuine drop race, not just a test
        // flake): Fleck wires OnMessage/OnBinary in this ctor, which runs
        // during the handshake, BEFORE the connection's OnOpen fires, but the
        // engine only attaches its MessageReceived handler from OnOpen
        // (ChannelEngine.OnClientConnected). A client that sends its first
        // frame (e.g. a Subscribe) the instant its handshake completes can
        // therefore have that frame arrive and be read on the server while
        // MessageReceived is still null; the old `MessageReceived?.Invoke`
        // silently DROPPED it, so the client waited out its full receive
        // timeout for an ack that never came. Under CPU load (OnOpen's
        // continuation delayed) the window widens and the drop becomes a
        // recurring ~10s timeout. Buffer any frame that arrives before a
        // handler is attached and flush it, in order, when one is.
        private Action<ArraySegment<byte>>? _messageReceived;
        private readonly System.Collections.Generic.List<byte[]> _pending = new System.Collections.Generic.List<byte[]>();
        private readonly object _deliverLock = new object();

        public event Action<ArraySegment<byte>>? MessageReceived
        {
            add
            {
                lock (_deliverLock)
                {
                    _messageReceived += value;
                    // Flush under the lock so an in-flight Deliver on the read
                    // thread can't interleave a later frame ahead of these.
                    foreach (var buffered in _pending)
                    {
                        value?.Invoke(new ArraySegment<byte>(buffered));
                    }
                    _pending.Clear();
                }
            }
            remove
            {
                lock (_deliverLock)
                {
                    _messageReceived -= value;
                }
            }
        }

        private void Deliver(byte[] payload)
        {
            lock (_deliverLock)
            {
                if (_messageReceived is null)
                {
                    // Copy: Fleck reuses its read buffer for the next frame.
                    var copy = new byte[payload.Length];
                    Buffer.BlockCopy(payload, 0, copy, 0, payload.Length);
                    _pending.Add(copy);
                    return;
                }

                _messageReceived.Invoke(new ArraySegment<byte>(payload));
            }
        }

        /// <summary>
        /// Raised once when the connection ends. A handler attached after that
        /// is called at once: a connection can close during the handshake,
        /// before anyone is listening, and that close is still owed.
        /// </summary>
        public event Action? Closed
        {
            add
            {
                bool alreadyClosed;
                lock (_closedLock)
                {
                    alreadyClosed = _closedRaised;
                    if (!alreadyClosed)
                    {
                        _closed += value;
                    }
                }
                if (alreadyClosed)
                {
                    value?.Invoke();
                }
            }
            remove
            {
                lock (_closedLock)
                {
                    _closed -= value;
                }
            }
        }

        public void SendPromptly()
        {
            try
            {
                if (_socket is WebSocketConnection connection)
                {
                    connection.Socket.NoDelay = true;
                }
            }
            catch (Exception)
            {
                // The socket closed under the call, and a closed socket has nothing left to send.
            }
        }

        public bool IsBusy
        {
            get
            {
                lock (_sendLock)
                {
                    return _sending;
                }
            }
        }

        public bool TrySend(ArraySegment<byte> payload, SendClass cls)
        {
            if (!_socket.IsAvailable || payload.Array is null)
            {
                return false;
            }

            var bytes = ToArray(payload);
            bool shouldStartDrain;
            bool overflowed = false;
            long queuedAtOverflow = 0;

            lock (_sendLock)
            {
                if (_sendQueue.Count + _controlQueue.Count > 0 && _queuedBytes + bytes.Length > _maxQueuedBytes)
                {
                    overflowed = true;
                    queuedAtOverflow = _queuedBytes;
                    ClearQueues();
                    shouldStartDrain = false;
                }
                else
                {
                    _queuedBytes += bytes.Length;
                    (cls == SendClass.Control ? _controlQueue : _sendQueue).Enqueue(bytes);
                    shouldStartDrain = !_sending;
                    if (shouldStartDrain)
                    {
                        _sending = true;
                    }
                }
            }

            if (overflowed)
            {
                FleckLog.Warn(
                    "dropping connection " + Id + ": " + queuedAtOverflow + " bytes are queued unwritten, and the peer is not reading (limit "
                    + _maxQueuedBytes + ")");
                try
                {
                    _socket.Close(OverflowCloseCode);
                }
                catch (Exception)
                {
                }
                RaiseClosed();
                return false;
            }

            // TrySend is synchronous-handoff by design (callers are not expected
            // to await a per-message Task): but the actual Fleck Send() only
            // ever runs one-at-a-time below, never overlapping, regardless of
            // how many TrySend calls land back-to-back before the first
            // completes.
            if (shouldStartDrain)
            {
                DrainNext();
            }

            return true;
        }

        /// <summary>Empties both queues. Called with <see cref="_sendLock"/> held.</summary>
        private void ClearQueues()
        {
            _sendQueue.Clear();
            _controlQueue.Clear();
            _queuedBytes = 0;
        }

        /// <summary>
        /// Sends exactly one queued buffer via the underlying socket, then, once
        /// that send's Task completes (success or fault), recurses to send the
        /// next queued buffer, if any. This is what guarantees at most one Fleck
        /// <c>Send</c> is ever in flight for this connection at a time.
        /// </summary>
        private void DrainNext()
        {
            byte[]? next = null;
            lock (_sendLock)
            {
                if (_controlQueue.Count == 0 && _sendQueue.Count == 0)
                {
                    _sending = false;
                    _stallTimer.Change(Timeout.Infinite, Timeout.Infinite);
                }
                else
                {
                    next = _controlQueue.Count > 0 ? _controlQueue.Dequeue() : _sendQueue.Dequeue();
                    _queuedBytes -= next.Length;
                }
            }

            if (next is null)
            {
                Drained?.Invoke();
                return;
            }

            Task? sendTask;
            try
            {
                sendTask = _socket.Send(next);
            }
            catch
            {
                sendTask = null;
            }

            if (sendTask is null)
            {
                // Fleck's own send-failure path (SocketWrapper.Send's catch
                // around a stale BeginWrite, or the "connection not
                // available" guard in WebSocketConnection.Send) has already
                // torn the connection down and raised OnClose/Closed
                // synchronously above this call. There is no Task to chain
                // off of and nothing further worth sending, stop the chain
                // here instead of calling .ContinueWith on null (the
                // unhandled-NRE bug this replaces).
                lock (_sendLock)
                {
                    ClearQueues();
                    _sending = false;
                }

                return;
            }

            _sendingBytes = next.Length;
            Volatile.Write(ref _sendStartedTicks, System.Diagnostics.Stopwatch.GetTimestamp());
            _stallTimer.Change(_sendStallLimit, Timeout.InfiniteTimeSpan);

            sendTask.ContinueWith(
                t =>
                {
                    _ = t.Exception; // observe any fault so it never surfaces as an unobserved-task exception
                    DrainNext();
                },
                TaskContinuationOptions.ExecuteSynchronously);
        }

        private void CheckSendStall()
        {
            long queued;
            int writing;
            bool hasRoom;
            lock (_sendLock)
            {
                var elapsed = TimeSpan.FromSeconds(
                    (System.Diagnostics.Stopwatch.GetTimestamp() - Volatile.Read(ref _sendStartedTicks)) / (double)System.Diagnostics.Stopwatch.Frequency);
                if (!_sending)
                {
                    return;
                }

                if (elapsed < _sendStallLimit)
                {
                    // The timer and the stopwatch can disagree by a tick or two, so the
                    // timer may fire just before the limit; re-arming for the remainder
                    // keeps the stall checked instead of silently dropping the check.
                    _stallTimer.Change(_sendStallLimit - elapsed, Timeout.InfiniteTimeSpan);
                    return;
                }

                /*
                 * A socket with room would take the rest of the write now, so it is
                 * this process that has not got round to it: thread pool starvation,
                 * or a pause that held up the completion. The peer is not at fault.
                 */
                hasRoom = _socket.HasSendRoom;
                queued = _queuedBytes;
                writing = _sendingBytes;
                if (hasRoom)
                {
                    _stallTimer.Change(_sendStallLimit, Timeout.InfiniteTimeSpan);
                }
                else
                {
                    ClearQueues();
                }
            }

            if (hasRoom)
            {
                FleckLog.Warn(
                    "keeping connection " + Id + ": a write of " + writing + " bytes has not completed in " + _sendStallLimit.TotalSeconds
                    + " s, but the socket has room, so the game is what is holding it up");
                return;
            }

            FleckLog.Warn(
                "dropping connection " + Id + ": a write has not completed in " + _sendStallLimit.TotalSeconds + " s with "
                + queued + " bytes queued behind it (the write is " + writing + " bytes and the socket has no room)");
            try
            {
                _socket.Abort();
            }
            catch (Exception)
            {
            }
            RaiseClosed();
        }

        public void Close(ushort code, string reason)
        {
            // Fleck's close frame only carries a status code (see
            // Vendor/Fleck/WebSocketConnection.cs Close(int)): there is no wire
            // path for a reason string, so `reason` is accepted for seam-interface
            // symmetry but intentionally not transmitted.
            _socket.Close(code);
        }

        private static byte[] ToArray(ArraySegment<byte> segment)
        {
            // Always copy: Fleck's Send is fire-and-forget (it returns before the
            // socket write completes), so a zero-copy alias back to the caller's
            // backing array would let a caller that reuses/mutates its buffer right
            // after TrySend returns (the expected pattern on the telemetry hot path)
            // corrupt bytes still in flight. Correctness first, a zero-copy path
            // would require holding the buffer until the send Task completes.
            var copy = new byte[segment.Count];
            Buffer.BlockCopy(segment.Array!, segment.Offset, copy, 0, segment.Count);
            return copy;
        }
    }
}
