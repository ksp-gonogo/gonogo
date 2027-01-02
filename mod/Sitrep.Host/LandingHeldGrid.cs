using System;

namespace Sitrep.Host
{
    /// <summary>
    /// One grid of ground kept between samples: read a few rows a frame, handed out
    /// only whole, and dropped when the craft or the body is another. The next grid
    /// is read beside the one held, which stands until the next is whole. KSP-free,
    /// so the terrain is handed in.
    ///
    /// <para>One thread only, the one that reads terrain.</para>
    /// </summary>
    public sealed class LandingHeldGrid
    {
        /// <summary>The most rows one frame reads.</summary>
        public const int MaxRowsPerFrame = 4;

        /// <summary>A whole grid and where it lies.</summary>
        public sealed class Grid
        {
            public Grid(double[] heights, double latitude, double longitude, double extentMeters)
            {
                Heights = heights;
                Latitude = latitude;
                Longitude = longitude;
                ExtentMeters = extentMeters;
            }

            /// <summary>Row by row, the northern row first and the western column first in each.</summary>
            public double[] Heights { get; }

            /// <summary>The middle's latitude, degrees.</summary>
            public double Latitude { get; }

            /// <summary>The middle's longitude, degrees.</summary>
            public double Longitude { get; }

            /// <summary>The full width, metres.</summary>
            public double ExtentMeters { get; }
        }

        /// <summary>A grid being read, or read, and the site it was placed from.</summary>
        private sealed class Taking
        {
            public Taking(LandingViewGrid.Patch square, double latitude, double longitude, double radius, double at, LandingSiteGrid.Sweep sweep)
            {
                Square = square;
                SiteLatitude = latitude;
                SiteLongitude = longitude;
                Radius = radius;
                At = at;
                Sweep = sweep;
            }

            public LandingViewGrid.Patch Square { get; }
            public double SiteLatitude { get; }
            public double SiteLongitude { get; }
            public double Radius { get; }
            public double At { get; }
            public LandingSiteGrid.Sweep Sweep { get; }
            public Grid? Whole { get; set; }
        }

        private object? _craft;
        private object? _body;
        private Taking? _held;
        private Taking? _next;
        private int _readsSinceTaken;

        /// <summary>The last whole grid, or null when there is none for the craft and body named last.</summary>
        public Grid? Held => _held?.Whole;

        /// <summary>Whether a grid is part read.</summary>
        public bool Reading => _next != null;

        /// <summary>Real seconds at which the grid held was begun. Zero while none is.</summary>
        public double HeldSince => _held?.At ?? 0;

        /// <summary>
        /// Names the craft and body the grids are for, and drops what was read for any
        /// other. The craft is compared by reference: a load brings a new one even for
        /// the same craft.
        /// </summary>
        public void For(object craft, object body)
        {
            if (!ReferenceEquals(craft, _craft) || !ReferenceEquals(body, _body))
            {
                Drop();
                _craft = craft;
                _body = body;
            }
        }

        /// <summary>Forgets the grid held and the one being read.</summary>
        public void Drop()
        {
            _held = null;
            _next = null;
        }

        /// <summary>Begins a grid over <paramref name="square"/>, metres from the site at a latitude and longitude, which <see cref="Frame"/> reads.</summary>
        public void Begin(
            LandingViewGrid.Patch square, double latitude, double longitude, double radius, double seconds, LandingSiteGrid.Sweep sweep) =>
            _next = new Taking(square, latitude, longitude, radius, seconds, sweep);

        /// <summary>The square held in metres from another site, for a site that has moved since. Null when none is held.</summary>
        public LandingViewGrid.Patch? From(double latitude, double longitude, double radius)
        {
            if (!(_held is { } held))
            {
                return null;
            }
            var north = (held.SiteLatitude - latitude) * Math.PI / 180.0 * radius;
            var turn = Math.IEEERemainder(held.SiteLongitude - longitude, 360.0) * Math.PI / 180.0;
            var east = turn * radius * Math.Cos(latitude * Math.PI / 180.0);
            return LandingViewGrid.Patch.Square(
                held.Square.MiddleEast + east, held.Square.MiddleNorth + north, held.Square.HalfExtent);
        }

        /// <summary>The terrain reads made since this was last asked.</summary>
        public int TakeReads()
        {
            var reads = _readsSinceTaken;
            _readsSinceTaken = 0;
            return reads;
        }

        /// <summary>One frame's share of the grid being read. Returns the terrain reads made. A grid whose terrain cannot be read is dropped.</summary>
        public int Frame()
        {
            if (!(_next is { } next))
            {
                return 0;
            }
            int reads;
            try
            {
                reads = next.Sweep.Advance(MaxRowsPerFrame);
            }
            catch
            {
                _next = null;
                throw;
            }
            _readsSinceTaken += reads;
            if (next.Sweep.Heights is { } heights)
            {
                var (latitude, longitude) = LandingTerrain.Offset(
                    next.Radius, next.SiteLatitude, next.SiteLongitude, next.Square.MiddleEast, next.Square.MiddleNorth);
                next.Whole = new Grid(heights, latitude, longitude, 2 * next.Square.HalfExtent);
                _held = next;
                _next = null;
            }
            return reads;
        }
    }
}
