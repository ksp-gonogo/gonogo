using System;
using System.Collections.Generic;
using Sitrep.Core;

namespace Sitrep.Host
{
    /// <summary>
    /// When each command centre is owed an addressed topic again unchanged. An
    /// addressed sample goes to the Courier directly and not through
    /// <see cref="ChannelEmitter"/>, so its producer keeps the topic's declared
    /// keyframe interval itself, floored in real time as the emitter's is.
    /// Courier thread only.
    /// </summary>
    internal sealed class AddressedKeyframes
    {
        private readonly Func<double> _realSec;
        private readonly Dictionary<(string Topic, string Centre), (double Ut, double RealSec)> _said =
            new Dictionary<(string, string), (double, double)>();

        /// <param name="realSec">Monotonic real time in seconds. Defaults to a stopwatch.</param>
        public AddressedKeyframes(Func<double>? realSec = null)
        {
            if (realSec == null)
            {
                var clock = System.Diagnostics.Stopwatch.StartNew();
                realSec = () => clock.Elapsed.TotalSeconds;
            }
            _realSec = realSec;
        }

        /// <summary>Notes a send of <paramref name="topic"/> that lands at <paramref name="centre"/> at <paramref name="ut"/>. The interval runs from the latest landing noted.</summary>
        public void Said(string topic, string centre, double ut)
        {
            var key = (topic, centre);
            if (_said.TryGetValue(key, out var was) && was.Ut > ut)
            {
                ut = was.Ut;
            }
            _said[key] = (ut, _realSec());
        }

        /// <summary>Whether the keyframe is due. False for a centre never sent the topic.</summary>
        public bool Due(string topic, string centre, double ut, double intervalUt) =>
            _said.TryGetValue((topic, centre), out var was)
            && ut - was.Ut >= intervalUt
            && _realSec() - was.RealSec >= ChannelEmitter.KeyframeFloorRealSec;

        /// <summary>The centres owed <paramref name="topic"/>'s keyframe.</summary>
        public List<string> DueCentres(string topic, double ut, double intervalUt)
        {
            var due = new List<string>();
            foreach (var key in _said.Keys)
            {
                if (key.Topic == topic && Due(topic, key.Centre, ut, intervalUt))
                {
                    due.Add(key.Centre);
                }
            }
            return due;
        }

        public void Clear() => _said.Clear();
    }
}
