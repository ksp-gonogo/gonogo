using System;
using System.Collections.Generic;

namespace Sitrep.Host.Alarms
{
    /// <summary>
    /// Reads a craft's own threshold on a Topic that no snapshot builder makes,
    /// such as one an Uplink publishes, off the newest sample recorded for it
    /// with no delay: what is true aboard now.
    ///
    /// <para>A payload stamped with another craft never answers. One stamped
    /// <c>game</c>, or not stamped at all, answers a craft's alarm: the Topic is
    /// approved only when its channel is delayed, so it is a fact the craft's
    /// own network produces, such as a body's scan coverage.</para>
    /// </summary>
    public sealed class TrueNowScetStateReader : IScetStateReader
    {
        private readonly Func<string, double, object?> _readTrueNow;
        private readonly double _nowUt;
        private readonly Dictionary<string, object?> _payloads =
            new Dictionary<string, object?>(StringComparer.Ordinal);

        public TrueNowScetStateReader(Func<string, double, object?> readTrueNow, double nowUt)
        {
            _readTrueNow = readTrueNow ?? throw new ArgumentNullException(nameof(readTrueNow));
            _nowUt = nowUt;
        }

        public IDictionary<string, object?>? ReadPayload(string subject, string topic) =>
            Answering(subject, topic);

        /// <summary>
        /// The reading at <paramref name="fieldPath"/>, or, with an empty path, a
        /// payload that is itself a number or a flag, as a Topic that publishes one
        /// percentage does. A bare value carries no stamp, so it is read as no
        /// craft's in particular.
        /// </summary>
        public ScetReading Read(string subject, string topic, string fieldPath)
        {
            if (string.IsNullOrEmpty(fieldPath))
            {
                var bare = Raw(topic);
                if (bare is IDictionary<string, object?>)
                {
                    return ScetReading.NotObservable;
                }
                return ScetPayload.Read(new Dictionary<string, object?> { ["value"] = bare }, "value");
            }
            return Answering(subject, topic) is { } root
                ? ScetPayload.Read(root, fieldPath)
                : ScetReading.NotObservable;
        }

        private object? Raw(string topic)
        {
            if (string.IsNullOrEmpty(topic))
            {
                return null;
            }
            if (!_payloads.TryGetValue(topic, out var raw))
            {
                raw = _readTrueNow(topic, _nowUt);
                _payloads[topic] = raw;
            }
            return raw;
        }

        private IDictionary<string, object?>? Answering(string subject, string topic)
        {
            if (Raw(topic) is not IDictionary<string, object?> root)
            {
                return null;
            }
            var source = ScetPayload.ReadSource(root);
            return source == null
                || string.Equals(source, "game", StringComparison.Ordinal)
                || string.Equals(source, subject, StringComparison.Ordinal)
                    ? root
                    : null;
        }
    }
}
