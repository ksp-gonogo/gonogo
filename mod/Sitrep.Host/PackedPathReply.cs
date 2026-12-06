using System.Collections;
using System.Collections.Generic;
using System.Text;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;

namespace Sitrep.Host
{
    /// <summary>
    /// A path's points in a reply on its way to the wire. Enumerated, it is the
    /// JSON array of point objects; <see cref="PackedPathReply"/> writes the same
    /// points as doubles instead.
    /// </summary>
    internal sealed class PathPoints : IEnumerable<object?>
    {
        private readonly List<BodyState> _states;

        private readonly IEnumerable<object?> _wire;

        public PathPoints(List<BodyState> states, IEnumerable<object?> wire)
        {
            _states = states;
            _wire = wire;
        }

        public int Count => _states.Count;

        /// <summary>
        /// Whether the points hold only what a packed point carries. A non-finite
        /// value is written in JSON as a sentinel and an orientation has no packed
        /// slot, so a path with either goes as JSON.
        /// </summary>
        public bool CanPack
        {
            get
            {
                foreach (var s in _states)
                {
                    if (s.Orientation != null
                        || !(Finite(s.Ut) && Finite(s.X) && Finite(s.Y) && Finite(s.Z) && Finite(s.Vx) && Finite(s.Vy) && Finite(s.Vz)))
                    {
                        return false;
                    }
                }
                return true;
            }
        }

        public void PackInto(double[] values, ref int at)
        {
            foreach (var s in _states)
            {
                values[at++] = AsWritten(s.Ut);
                values[at++] = AsWritten(s.X);
                values[at++] = AsWritten(s.Y);
                values[at++] = AsWritten(s.Z);
                values[at++] = AsWritten(s.Vx);
                values[at++] = AsWritten(s.Vy);
                values[at++] = AsWritten(s.Vz);
            }
        }

        public IEnumerator<object?> GetEnumerator()
        {
            return _wire.GetEnumerator();
        }

        IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();

        private static bool Finite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);

        /* The JSON writer writes negative zero as 0, and both forms of a path have to read as the same bits. */
        private static double AsWritten(double value) => value == 0 ? 0.0 : value;
    }

    /// <summary>
    /// Writes a <c>command-response</c> for a connection that reads packed
    /// replies (<see cref="BinaryLane.LanePackedReply"/>).
    /// </summary>
    internal static class PackedPathReply
    {
        /// <summary>The marker that stands in the JSON for a path's packed points.</summary>
        private const string Marker = "packedStates";

        /// <summary>
        /// The frame for <paramref name="response"/>: packed when its result holds
        /// paths with points that can be, else the JSON envelope.
        /// </summary>
        public static byte[] Frame(CommandResponse<object?> response)
        {
            var packed = new List<PathPoints>();
            var result = response.Result;
            if (result is Dictionary<string, object?> reply
                && reply.TryGetValue("paths", out var listed)
                && listed is List<object?> paths)
            {
                var marked = new List<object?>(paths.Count);
                foreach (var entry in paths)
                {
                    if (entry is Dictionary<string, object?> path
                        && path.TryGetValue("states", out var states)
                        && states is PathPoints points
                        && points.Count > 0
                        && points.CanPack)
                    {
                        packed.Add(points);
                        marked.Add(new Dictionary<string, object?>(path)
                        {
                            ["states"] = new Dictionary<string, object?> { [Marker] = points.Count },
                        });
                    }
                    else
                    {
                        marked.Add(entry);
                    }
                }
                if (packed.Count > 0)
                {
                    response.Result = new Dictionary<string, object?>(reply) { ["paths"] = marked };
                }
            }

            var json = Encoding.UTF8.GetBytes(EnvelopeCodec.WriteCommandResponse(response));
            if (packed.Count == 0)
            {
                return json;
            }

            var count = 0;
            foreach (var points in packed)
            {
                count += points.Count;
            }
            var values = new double[count * BinaryLane.PackedStateDoubles];
            var at = 0;
            foreach (var points in packed)
            {
                points.PackInto(values, ref at);
            }
            return BinaryFrameCodec.WritePackedReply(json, values);
        }
    }
}
