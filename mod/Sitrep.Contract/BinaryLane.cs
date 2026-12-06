using System;
#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract
{
    /// <summary>
    /// The framing for a channel whose payload is opaque bytes, such as audio,
    /// so it reaches a client without being encoded as JSON.
    ///
    /// <para>Every other server-to-client frame is a WebSocket binary frame
    /// carrying UTF-8 JSON, which always opens with <c>{</c> (0x7B). A
    /// binary-lane frame is the same kind of WebSocket frame with a different
    /// first byte, <see cref="Magic"/>, so a decoder checks that byte before
    /// decoding anything. The framing is four bytes, and everything descriptive
    /// is JSON, so the frame can be read off a socket with no Gonogo package
    /// installed.</para>
    ///
    /// <code>
    /// offset  size          field
    /// 0       1             MAGIC (0x9E)
    /// 1       1             LANE  (0x01 = stream-binary)
    /// 2       2             u16 big-endian header length H
    /// 4       H             UTF-8 JSON header, a StreamBinary
    /// 4+H     sum(segments) the segments, concatenated, in declaration order
    /// </code>
    ///
    /// <para>0x9E cannot lead a JSON frame: this protocol's JSON always leads
    /// with 0x7B, and 0x80 to 0xBF is the UTF-8 continuation range, which can
    /// never start a UTF-8 document.</para>
    ///
    /// <para>A frame carries any number of segments, and the header lists the
    /// length of each. What a segment means is up to the Uplink that sends it;
    /// the lane only delivers the bytes, in order. There is no sequencing,
    /// retransmit or loss concealment in the frame: it travels over the same
    /// reliable WebSocket as everything else.</para>
    /// <internal>
    /// Reliable delivery suits this lane because its payloads are held for
    /// signal delay before they are revealed, typically 10 to 60 seconds, and a
    /// delay buffer is a jitter buffer: a retransmit costing tens of
    /// milliseconds is still early, so the listener gets the actual bytes where
    /// a media track would have concealed the drop. The regime it does not suit
    /// is near-zero delay (low orbit), where head-of-line blocking costs and an
    /// unreliable path would win; that would be a new lane byte, which is why
    /// the lane byte exists with only one lane. Segments exist for batching:
    /// the per-frame envelope is what costs, and one 20 ms audio chunk per frame
    /// pays it fifty times a second. A segment table rather than one blob keeps
    /// a batch readable without the producing Uplink's private sub-framing.
    /// </internal>
    /// </summary>
    /// <category>Serialization</category>
    public static class BinaryLane
    {
        /// <summary>
        /// First byte of every binary-lane frame, a byte that never leads a JSON
        /// frame.
        /// </summary>
        public const byte Magic = 0x9E;

        /// <summary>
        /// Second byte of a stream-binary frame. A decoder that
        /// meets a lane byte it does not know refuses the frame, naming the
        /// byte, and never falls back to reading it as text.
        /// </summary>
        public const byte LaneStreamBinary = 0x01;

        /// <summary>Magic + lane + the two length bytes: the fixed part, before the JSON header.</summary>
        public const int PrefixBytes = 4;

        /// <summary>
        /// Second byte of a frame part: one slice of a larger frame, sent in order
        /// with nothing of another split frame between its slices, so smaller
        /// frames such as a <see cref="Pong"/> or a telemetry frame can travel
        /// between them. A part frame is <see cref="Magic"/>, this lane byte, one
        /// flags byte (<see cref="FramePartFinal"/>), then the slice. A client
        /// joins the slices of every part up to and including the final one and
        /// reads the result as the frame it would otherwise have received whole,
        /// JSON or binary-lane. The server sends parts only to a connection whose
        /// opening request named <see cref="FramePartsQuery"/>=1 in its query.
        /// </summary>
        public const byte LaneFramePart = 0x02;

        /// <summary>Magic + lane + the flags byte of a frame part, before its slice.</summary>
        public const int FramePartPrefixBytes = 3;

        /// <summary>The flags bit that marks the last part of a frame.</summary>
        public const byte FramePartFinal = 0x01;

        /// <summary>
        /// The query parameter a client sets to 1 on the WebSocket URL it opens
        /// (<c>ws://host:8090/?parts=1</c>) to say it joins frame parts. A
        /// connection that does not set it receives every frame whole.
        /// </summary>
        public const string FramePartsQuery = "parts";

        /// <summary>
        /// Second byte of a packed reply: a <c>command-response</c> for
        /// <c>system.trajectory.fromState</c> whose path points travel as numbers
        /// rather than JSON. The frame is <see cref="Magic"/>, this lane byte, a
        /// big-endian u32 length H, H bytes of the envelope's UTF-8 JSON, then the
        /// points. In the JSON, a packed path's <c>states</c> is
        /// <c>{"packedStates":n}</c>, and its n points follow the JSON in the order
        /// the paths appear, each point <see cref="PackedStateDoubles"/>
        /// little-endian IEEE-754 doubles: <c>ut, x, y, z, vx, vy, vz</c>. A path
        /// with a non-finite value or an orientation stays a JSON array. The server
        /// sends this lane only to a connection whose opening request named
        /// <see cref="PackedStatesQuery"/>=1 in its query.
        /// </summary>
        public const byte LanePackedReply = 0x03;

        /// <summary>Magic, lane and the four length bytes of a packed reply, before its JSON.</summary>
        public const int PackedReplyPrefixBytes = 6;

        /// <summary>How many doubles one packed point holds.</summary>
        public const int PackedStateDoubles = 7;

        /// <summary>
        /// The query parameter a client sets to 1 on the WebSocket URL it opens to
        /// say it reads packed replies. A connection that does not set it receives
        /// every reply as JSON.
        /// </summary>
        public const string PackedStatesQuery = "packed";

        /// <summary>
        /// The longest JSON header the 16-bit length field can express. The
        /// writer throws for a longer header rather than truncating it; a header
        /// holds only a topic, a <see cref="Meta"/> and the length table, so
        /// reaching this means far too many segments in one frame.
        /// </summary>
        public const int MaxHeaderBytes = 65535;

        /// <summary>
        /// Whether <paramref name="frame"/> leads with <see cref="Magic"/>, which
        /// is all a decoder checks before treating it as a binary-lane frame.
        /// An empty or null frame returns <c>false</c>; a frame that leads with
        /// the magic byte but is too short to hold a prefix returns <c>true</c>
        /// here and is refused as malformed by the parse, rather than being read
        /// past its end.
        /// </summary>
        /// <param name="frame">The buffer holding the frame.</param>
        /// <param name="offset">Where the frame starts in <paramref name="frame"/>.</param>
        /// <param name="count">How many bytes the frame occupies.</param>
        /// <returns>True when the frame's first byte is <see cref="Magic"/>.</returns>
        public static bool IsBinaryFrame(byte[] frame, int offset, int count)
        {
            if (frame is null)
            {
                return false;
            }

            return count >= 1 && frame[offset] == Magic;
        }
    }

    /// <summary>
    /// The JSON header of a binary frame: everything about
    /// the delivery except the bytes themselves.
    ///
    /// <para>It carries the same <see cref="Meta"/> as
    /// <see cref="StreamData{T}"/>, so a binary delivery is subject to the
    /// signal delay, the vantage and the timeline epoch exactly as a JSON
    /// channel is, and cannot opt out of the delay. The difference is that the
    /// payload is not in the JSON.
    /// <see cref="Segments"/> is the length table for the bytes that follow the
    /// header.</para>
    ///
    /// <para>A frame whose segment lengths do not sum to exactly the bytes
    /// remaining after the header is not read: a truncated or over-long frame
    /// is dropped with a named reason and never replaced by an empty payload,
    /// since zero segments would read as "nothing was transmitted".</para>
    /// </summary>
    /// <category>Stream messages</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    public class StreamBinary
    {
        /// <summary>The frame type, always <c>"stream-binary"</c>.</summary>
#if SITREP_CODEGEN
        [TsProperty(Type = "\"stream-binary\"")]
#endif
        [SitrepUnit(Units.Id)]
        public string Type { get; set; } = "stream-binary";

        /// <summary>The Topic id this delivery belongs to.</summary>
        [SitrepUnit(Units.Id)]
        public string Topic { get; set; } = "";

        /// <summary>
        /// Byte length of each segment, in the order they appear after the
        /// header. An empty table is valid and means "nothing this frame"; it
        /// is told apart from a broken frame because the sum still matches.
        /// </summary>
        [SitrepUnit(Units.Count)]
        public int[] Segments { get; set; } = Array.Empty<int>();

        /// <summary>When the payload was true, when it arrived, and where it was observed from, as on a <c>stream-data</c> frame.</summary>
        public Meta Meta { get; set; } = new();
    }
}
