using System;

namespace Gonogo.KSP
{
    /// <summary>
    /// A 64-bit FNV-1a fingerprint of the inputs a craft's flight model is read
    /// from, built without allocating so it can be taken every sample: when two
    /// fingerprints match, a read would give the same figures, or for a part's
    /// drag ones as near as <see cref="SettledWeights"/> holds them.
    /// </summary>
    internal struct FlightModelKey
    {
        private const ulong Offset = 14695981039346656037UL;
        private const ulong Prime = 1099511628211UL;

        private ulong _hash;
        private bool _started;

        public ulong Value => _started ? _hash : Offset;

        public void Add(ulong value)
        {
            if (!_started)
            {
                _hash = Offset;
                _started = true;
            }
            for (var shift = 0; shift < 64; shift += 8)
            {
                _hash ^= (value >> shift) & 0xFF;
                _hash *= Prime;
            }
        }

        public void Add(double value) => Add(unchecked((ulong)BitConverter.DoubleToInt64Bits(value)));

        public void Add(bool value) => Add(value ? 1UL : 0UL);

        public void Add(string? value)
        {
            if (value == null)
            {
                Add(ulong.MaxValue);
                return;
            }
            Add((ulong)value.Length);
            foreach (var c in value)
            {
                Add((ulong)c);
            }
        }
    }
}
