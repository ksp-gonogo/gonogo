using System;

namespace Sitrep.Host
{
    /// <summary>
    /// Keeps the grid of ground about the predicted site for the craft last sampled.
    /// A sample begins a grid at its own site and the frames after it read it, so the
    /// site has moved on by the time the grid is whole: it is sent with the place it
    /// was read for.
    /// </summary>
    public sealed class LandingSiteSampler
    {
        private readonly LandingHeldGrid _grid = new LandingHeldGrid();

        /// <summary>Whether a grid is part read.</summary>
        public bool Reading => _grid.Reading;

        /// <summary>One frame's share of the grid being read. Returns the terrain reads made.</summary>
        public int Frame() => _grid.Frame();

        /// <summary>The square of the last whole grid, metres from a site. Null when there is none.</summary>
        public LandingViewGrid.Patch? From(double latitude, double longitude, double radius) =>
            _grid.From(latitude, longitude, radius);

        /// <summary>
        /// The grid to send with this sample, or null while the first is not whole or
        /// when the site has left the one held. Reads no terrain.
        /// </summary>
        /// <param name="craft">The craft, compared by reference: a load brings a new one even for the same craft.</param>
        /// <param name="seconds">Monotonic real seconds.</param>
        /// <param name="reads">The terrain reads made since the sample before.</param>
        public LandingHeldGrid.Grid? Sample(
            object craft,
            object body,
            double seconds,
            double latitude,
            double longitude,
            double halfExtent,
            double radius,
            Func<double, double, double> terrain,
            out int reads)
        {
            reads = _grid.TakeReads();
            _grid.For(craft, body);

            var held = _grid.From(latitude, longitude, radius);
            var moved = held is { } square
                ? Math.Sqrt(square.MiddleEast * square.MiddleEast + square.MiddleNorth * square.MiddleNorth)
                : 0.0;
            if (!_grid.Reading && LandingSiteGrid.NeedsRefresh(
                    held != null, seconds - _grid.HeldSince, moved, halfExtent, held?.HalfExtent ?? 0.0))
            {
                _grid.Begin(
                    LandingViewGrid.Patch.Square(0, 0, halfExtent),
                    latitude,
                    longitude,
                    radius,
                    seconds,
                    LandingSiteGrid.SweepOver(0, 0, halfExtent, latitude, longitude, radius, terrain));
            }
            return held?.Holds(LandingViewGrid.Patch.Square(0, 0, 0)) == true ? _grid.Held : null;
        }
    }
}
