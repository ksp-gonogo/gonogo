using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>
    /// The mean of a figure the game rewrites every physics tick, over the ticks between two
    /// samples, kept per key. Each tick's value is weighted by that tick's length, so a window
    /// that crosses a warp change still reads as a rate over game time.
    /// </summary>
    internal sealed class TickMean<TKey>
    {
        private Dictionary<TKey, (double Sum, double Weight)> _open = new Dictionary<TKey, (double, double)>();
        private Dictionary<TKey, double> _closed = new Dictionary<TKey, double>();

        /// <summary>Adds one tick's <paramref name="value"/> for <paramref name="key"/>, lasting <paramref name="seconds"/> of game time.</summary>
        public void Note(TKey key, double value, double seconds)
        {
            if (!(seconds > 0) || double.IsNaN(value) || double.IsInfinity(value))
            {
                return;
            }

            _open.TryGetValue(key, out var acc);
            _open[key] = (acc.Sum + value * seconds, acc.Weight + seconds);
        }

        /// <summary>
        /// Ends the current window: its means become what <see cref="MeanOr"/> reads until the
        /// next close, and a key no tick noted in it has no mean.
        /// </summary>
        public void Close()
        {
            var closed = new Dictionary<TKey, double>(_open.Count);
            foreach (var entry in _open)
            {
                closed[entry.Key] = entry.Value.Sum / entry.Value.Weight;
            }

            _closed = closed;
            _open = new Dictionary<TKey, (double, double)>();
        }

        /// <summary>The mean of the last closed window for <paramref name="key"/>, or <paramref name="fallback"/> when no tick noted it there.</summary>
        public double MeanOr(TKey key, double fallback)
        {
            return _closed.TryGetValue(key, out var mean) ? mean : fallback;
        }
    }
}
