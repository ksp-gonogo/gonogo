using System;
using System.Collections.Generic;

namespace Sitrep.Core
{
    /// <summary>
    /// One reader of streams, such as a page, across every subscription it makes: what it
    /// was sent stays read when it moves to another vantage and comes back.
    /// </summary>
    public sealed class StreamReader
    {
        private readonly Dictionary<(string Topic, string Vantage), ReadAboard> _read = new Dictionary<(string, string), ReadAboard>();

        internal ReadAboard At(string topic, string vantage)
        {
            if (!_read.TryGetValue((topic, vantage), out var read))
            {
                read = new ReadAboard();
                _read[(topic, vantage)] = read;
            }
            return read;
        }

        /// <summary>Forgets what was read after <paramref name="ut"/>, which on a timeline gone back to that instant has yet to happen.</summary>
        public void RewindTo(double ut)
        {
            foreach (var read in _read.Values)
            {
                read.RewindTo(ut);
            }
        }
    }

    /// <summary>
    /// Which of the samples a vantage read live, as they were taken, one reader there has
    /// been sent: everything in the stretches it was listening for, and the odd ones it
    /// was handed on subscribing.
    /// </summary>
    internal sealed class ReadAboard
    {
        private readonly List<(double FromUt, bool FromIncluded, double ToUt)> _stretches = new List<(double, bool, double)>();
        private readonly HashSet<long> _handed = new HashSet<long>();
        private double? _listeningSinceUt;

        /// <summary>Starts a stretch after <paramref name="ut"/> that runs until <see cref="StopListening"/>.</summary>
        public void Listen(double ut) => _listeningSinceUt = ut;

        public void StopListening(double ut)
        {
            if (_listeningSinceUt is { } since && ut > since)
            {
                _stretches.Add((since, false, ut));
            }
            _listeningSinceUt = null;
        }

        /// <summary>Notes one sample handed over from outside any stretch.</summary>
        public void Note(long sampleId) => _handed.Add(sampleId);

        /// <summary>Notes that everything from <paramref name="fromUt"/> to <paramref name="toUt"/>, both included, has been read.</summary>
        public void NoteStretch(double fromUt, double toUt)
        {
            if (_stretches.Count > 0 && _stretches[_stretches.Count - 1] is var last && last.FromIncluded && last.ToUt == fromUt)
            {
                _stretches[_stretches.Count - 1] = (last.FromUt, true, toUt);
                return;
            }
            if (!Throughout(fromUt, toUt))
            {
                _stretches.Add((fromUt, true, toUt));
            }
        }

        public bool Has(long sampleId, double validAtUt)
        {
            if (validAtUt > _listeningSinceUt || _handed.Contains(sampleId))
            {
                return true;
            }
            foreach (var (fromUt, fromIncluded, toUt) in _stretches)
            {
                if (validAtUt <= toUt && (validAtUt > fromUt || (fromIncluded && validAtUt == fromUt)))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>Whether one stretch covers everything after <paramref name="fromUt"/> up to <paramref name="toUt"/>.</summary>
        public bool Throughout(double fromUt, double toUt)
        {
            if (fromUt >= _listeningSinceUt)
            {
                return true;
            }
            foreach (var stretch in _stretches)
            {
                if (stretch.FromUt <= fromUt && toUt <= stretch.ToUt)
                {
                    return true;
                }
            }
            return false;
        }

        public void RewindTo(double ut)
        {
            _listeningSinceUt = _listeningSinceUt is { } since ? Math.Min(since, ut) : (double?)null;
            _stretches.RemoveAll(stretch => stretch.FromUt > ut);
            for (var i = 0; i < _stretches.Count; i++)
            {
                var (fromUt, fromIncluded, toUt) = _stretches[i];
                _stretches[i] = (fromUt, fromIncluded, Math.Min(toUt, ut));
            }
        }
    }
}
