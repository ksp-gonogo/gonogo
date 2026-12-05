using System;

namespace Sitrep.Transport
{
    /// <summary>
    /// Which delivery class an outbound send belongs to. Telemetry is lossy-latest
    /// (a dropped/failed send is fine, a fresher sample follows shortly); Response
    /// is reliable (command results, acks) and callers should treat a false return
    /// from <see cref="ITransportConnection.TrySend"/> as needing a retry/backoff,
    /// not a silent drop. Control is reliable and small, and is written ahead of
    /// every frame not yet started, behind only the one being written and any
    /// earlier control frame.
    /// </summary>
    public enum SendClass
    {
        Telemetry,
        Response,
        Control,
    }

    /// <summary>
    /// One connected WebSocket peer, abstracted away from whichever library
    /// actually implements the socket. This is the seam a future kernel would
    /// register a transport provider against.
    /// </summary>
    public interface ITransportConnection
    {
        string Id { get; }

        /// <summary>
        /// Attempts to send <paramref name="payload"/> to this peer. Returns false
        /// (without throwing) if the connection is already closing/closed, callers
        /// should not treat that as an error, just as "nowhere to send this".
        /// A true return means the send was handed off, not that it was flushed;
        /// use <paramref name="cls"/> to decide how much that distinction matters.
        /// </summary>
        bool TrySend(ArraySegment<byte> payload, SendClass cls);

        /// <summary>
        /// Whether a send handed off earlier has not yet been written. A caller
        /// holding lossy-latest frames keeps them until it is not, so a peer that
        /// has stopped reading costs one frame per topic rather than one per
        /// publish.
        /// </summary>
        bool IsBusy { get; }

        /// <summary>Raised on a socket thread: never assume this runs on any particular thread.</summary>
        event Action<ArraySegment<byte>> MessageReceived;

        /// <summary>
        /// Raised once when the connection has gone away, for any reason, on
        /// whatever thread noticed. A handler attached after that is called at
        /// once, on the attaching thread.
        /// </summary>
        event Action Closed;

        void Close(ushort code, string reason);
    }

    /// <summary>
    /// A connection that can stop holding a small write back until the peer
    /// has acknowledged the one before it. A transport that has no such hold
    /// does not implement this.
    /// </summary>
    public interface IPromptSends
    {
        /// <summary>
        /// From now on every write on this connection leaves as it is made.
        /// Two small frames written one after the other otherwise reach the
        /// peer as far apart as the peer's delayed acknowledgement, tens to
        /// hundreds of milliseconds. Safe from any thread, and does nothing on
        /// a connection that has closed.
        /// </summary>
        void SendPromptly();
    }

    /// <summary>
    /// A connection that says when it has written everything it was handed, so
    /// a caller pacing its frames by <see cref="ITransportConnection.IsBusy"/>
    /// hands over the next one at once rather than at its next poll.
    /// </summary>
    public interface ISendDrained
    {
        /// <summary>Raised on a socket thread each time the last handed-off frame finishes writing.</summary>
        event Action Drained;
    }

    /// <summary>
    /// A connection that knows the request target its peer opened it with
    /// (the path and query of the WebSocket upgrade request), where a client
    /// states what it can read.
    /// </summary>
    public interface IRequestTarget
    {
        /// <summary>The path and query of the opening request, such as <c>/?parts=1</c>. Empty when there was none.</summary>
        string RequestTarget { get; }
    }

    /// <summary>
    /// A listener that accepts inbound WebSocket connections and hands each one
    /// off as an <see cref="ITransportConnection"/>.
    /// </summary>
    public interface ITransportListener
    {
        event Action<ITransportConnection> ClientConnected;

        void Start();

        void Stop();
    }
}
