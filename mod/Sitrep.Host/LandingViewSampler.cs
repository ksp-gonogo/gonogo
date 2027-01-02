using System;

namespace Sitrep.Host
{
    /// <summary>
    /// Keeps the grid of ground inside the craft's circle of view for the craft last
    /// sampled: decides when it is taken, and holds the last whole one in between.
    /// </summary>
    public sealed class LandingViewSampler
    {
        /// <summary>The gap between two samples past which the grid held is forgotten, seconds.</summary>
        public const double MaxGapSeconds = 5.0;

        /// <summary>How far short of due a grid may be retaken, so that uneven samples do not put one off by a whole sample.</summary>
        private const double EarlySeconds = 0.05;

        private readonly LandingHeldGrid _grid = new LandingHeldGrid();
        private double? _lastSample;

        /// <summary>Whether a grid is part read.</summary>
        public bool Reading => _grid.Reading;

        /// <summary>
        /// One frame's share of the grid being read, which the next sample sends once
        /// every row is in. Returns the terrain reads made.
        /// </summary>
        public int Frame() => _grid.Frame();

        /// <summary>
        /// The grid to send with this sample, or null when the site's own grid serves or
        /// the first one is not whole yet. A grid that is due is only begun here, and
        /// <see cref="Frame"/> reads it.
        /// </summary>
        /// <param name="craft">The craft, compared by reference: a load brings a new one even for the same craft.</param>
        /// <param name="seconds">Monotonic real seconds.</param>
        /// <param name="site">The square the site's own grid covers, metres from the site.</param>
        /// <param name="reads">The terrain reads made since the sample before.</param>
        public LandingHeldGrid.Grid? Sample(
            object craft,
            object body,
            double seconds,
            double siteLatitude,
            double siteLongitude,
            LandingViewGrid.Look look,
            LandingViewGrid.Patch site,
            Func<double, double, double> terrain,
            out int reads)
        {
            reads = _grid.TakeReads();
            _grid.For(craft, body);
            if (seconds - _lastSample > MaxGapSeconds)
            {
                // A grid taken on an earlier descent describes nowhere this one is going.
                _grid.Drop();
            }
            _lastSample = seconds;

            if (!(LandingViewGrid.Seen(look) is { } seen)
                || !LandingViewGrid.Wanted(_grid.Held != null || _grid.Reading, site, seen))
            {
                _grid.Drop();
                return null;
            }

            if (!_grid.Reading && LandingViewGrid.NeedsRefresh(
                    _grid.From(siteLatitude, siteLongitude, look.Radius),
                    seconds - _grid.HeldSince + EarlySeconds,
                    seen))
            {
                var square = LandingViewGrid.Cover(seen);
                _grid.Begin(
                    square,
                    siteLatitude,
                    siteLongitude,
                    look.Radius,
                    seconds,
                    LandingViewGrid.Sweep(square, siteLatitude, siteLongitude, look.Radius, terrain));
            }
            return _grid.Held;
        }
    }
}
