using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Core;

namespace Sitrep.Host
{
    /// <summary>
    /// The first reading owed to a save made before the craft had been read, as
    /// the save a revert to launch goes back to is. A rewind to that save sends
    /// it with the reset, so a screen has the craft while the game loads.
    /// Courier-thread state throughout.
    /// </summary>
    public sealed partial class ChannelEngine
    {
        /*
         * A reading taken just after a save is stated as standing at it. The game
         * takes no reading at the instant it saves, and in the first seconds of a
         * flight the craft is where the save put it, so this reading is the
         * closest there is to what the save holds. Past this many seconds of game
         * time the craft may have done something the save does not hold.
         */
        private const double OwedFirstWithinUt = 5.0;

        /// <summary>
        /// The most every owed reading may hold between them, sized as recordings
        /// are. Every channel of one craft measured 420 KB in captured flights, so
        /// this holds several saves of a craft some times that size.
        /// </summary>
        internal const long OwedFirstCapBytes = 4 * 1024 * 1024;

        private sealed class OwedFirst
        {
            public OwedFirst(double savedUt) => SavedUt = savedUt;

            public double SavedUt { get; }

            public long Bytes { get; set; }

            public Dictionary<string, (object Value, DelayStamp Stamp)> Readings { get; } =
                new Dictionary<string, (object Value, DelayStamp Stamp)>(StringComparer.Ordinal);
        }

        /* By the token of the save each is owed to. */
        private readonly Dictionary<string, OwedFirst> _owedFirst = new Dictionary<string, OwedFirst>(StringComparer.Ordinal);

        /* The instant the craft now flown was first read, NaN while none has been since there was last no craft. */
        private double _craftFirstReadUt = double.NaN;

        private long OwedFirstBytes => _owedFirst.Values.Sum(owed => owed.Bytes);

        /// <summary>Whether a save still waits for the first reading of this Topic, so it is taken although no screen reads it.</summary>
        private bool FirstReadingOwed(string topic, double ut)
        {
            if (ut - _craftFirstReadUt > OwedFirstWithinUt || !CanBeOwed(topic))
            {
                return false;
            }
            lock (_ownSavesGate)
            {
                return _ownSaves.Any(save => ut - save.Value <= OwedFirstWithinUt
                    && ut >= save.Value
                    && !(_craftFirstReadUt <= save.Value)
                    && !(save.Value <= _lastTimelineResetUt)
                    && !(_owedFirst.TryGetValue(save.Key, out var owed) && owed.Readings.ContainsKey(topic)));
            }
        }

        private bool CanBeOwed(string topic) =>
            _channelDeclarations.TryGetValue(topic, out var declaration)
            && declaration.Kind != SampleKind.Event
            && declaration.Delivery == Delivery.LossyLatest
            && !declaration.OpaquePayload
            && IsOfTheCraftFollowed(topic);

        /// <summary>Keeps a reading of the craft for every save made before the craft was first read and no longer ago than the restamp allows.</summary>
        private void NoteFirstReading(string topic, object? value, double ut, DelayStamp? sentUnder)
        {
            if (value == null
                || _laneCraftThisTick == null
                || !CanBeOwed(topic))
            {
                return;
            }
            if (!(_craftFirstReadUt <= ut))
            {
                _craftFirstReadUt = ut;
            }
            if (ut - _craftFirstReadUt > OwedFirstWithinUt)
            {
                return;
            }
            List<KeyValuePair<string, double>> saves;
            lock (_ownSavesGate)
            {
                foreach (var token in _owedFirst.Keys.Where(token => !_ownSaves.ContainsKey(token)).ToList())
                {
                    _owedFirst.Remove(token);
                }
                /* A save no later than the last reset was loaded or made before it, and holds what had been read by then. */
                saves = _ownSaves
                    .Where(save => save.Value < _craftFirstReadUt
                        && ut - save.Value <= OwedFirstWithinUt
                        && !(save.Value <= _lastTimelineResetUt))
                    .ToList();
            }
            foreach (var save in saves)
            {
                if (!_owedFirst.TryGetValue(save.Key, out var owed))
                {
                    owed = new OwedFirst(save.Value);
                    _owedFirst[save.Key] = owed;
                }
                if (owed.Readings.ContainsKey(topic))
                {
                    continue;
                }
                var bytes = HeldBytesFor(topic, value);
                while (OwedFirstBytes + bytes > OwedFirstCapBytes && _owedFirst.Count > 1)
                {
                    var oldest = _owedFirst.Where(entry => entry.Key != save.Key).OrderBy(entry => entry.Value.SavedUt).First().Key;
                    _owedFirst.Remove(oldest);
                }
                if (OwedFirstBytes + bytes > OwedFirstCapBytes)
                {
                    LogLimitedPerTopic("owed first ", topic, "the first reading of " + topic + " is not kept for a revert: the kept readings are at their limit");
                    continue;
                }
                owed.Readings[topic] = (value, sentUnder ?? _network.StampFor(NodeFor(topic)));
                owed.Bytes += bytes;
            }
        }

        /// <summary>Records each reading owed to the loaded save as of the instant gone back to, to reach each centre under the delay it was read at.</summary>
        private void SendOwedFirstReadings(string token, double resetUt)
        {
            if (!_owedFirst.TryGetValue(token, out var owed))
            {
                return;
            }
            foreach (var reading in owed.Readings)
            {
                var topic = reading.Key;
                _lastRecordedUt[topic] = resetUt;
                _courier.Record(
                    NodeFor(topic),
                    topic,
                    reading.Value.Value,
                    resetUt,
                    DeliveryFor(topic),
                    IsKeyframeFor(topic, reading.Value.Value),
                    null,
                    reading.Value.Stamp);
            }
        }
    }
}
