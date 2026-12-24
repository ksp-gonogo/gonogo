using System;
using System.Collections.Generic;

namespace Sitrep.Host
{
    /// <summary>
    /// What each craft was last read as while it was loaded, for a reading of it on rails to
    /// take what a save has no value for. A load drops the readings it undoes.
    /// </summary>
    internal sealed class LoadedReadings<T>
    {
        /* A far switch can put the clock back a few seconds past the newest reading, so older ones stand behind it. */
        private const int Kept = 3;
        private const double ApartUt = 30.0;

        private readonly Dictionary<string, List<(T Reading, double Ut)>> _byCraft = new Dictionary<string, List<(T Reading, double Ut)>>(StringComparer.Ordinal);

        /// <summary>Whether the craft has been read while loaded, and as what.</summary>
        public bool TryNewest(string craft, out T reading)
        {
            if (_byCraft.TryGetValue(craft, out var readings))
            {
                reading = readings[readings.Count - 1].Reading;
                return true;
            }
            reading = default!;
            return false;
        }

        /// <summary>The newest reading is replaced until it stands well after the one before it, which is then kept as it is.</summary>
        public void Note(string craft, T reading, double ut)
        {
            if (!_byCraft.TryGetValue(craft, out var readings))
            {
                readings = new List<(T Reading, double Ut)>();
                _byCraft[craft] = readings;
            }
            var last = readings.Count - 1;
            if (last >= 1 && readings[last].Ut - readings[last - 1].Ut < ApartUt)
            {
                readings[last] = (reading, ut);
                return;
            }
            readings.Add((reading, ut));
            if (readings.Count > Kept)
            {
                readings.RemoveAt(0);
            }
        }

        /// <summary>Drops every reading later than <paramref name="ut"/>, all of them for negative infinity.</summary>
        public void DropReadAfter(double ut)
        {
            foreach (var craft in new List<string>(_byCraft.Keys))
            {
                var readings = _byCraft[craft];
                readings.RemoveAll(reading => reading.Ut > ut);
                if (readings.Count == 0)
                {
                    _byCraft.Remove(craft);
                }
            }
        }

        /// <summary>Drops the readings of a craft that has left the game.</summary>
        public void Forget(string craft) => _byCraft.Remove(craft);
    }
}
