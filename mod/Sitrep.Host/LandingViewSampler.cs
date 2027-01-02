using System;

namespace Sitrep.Host
{
    /// <summary>
    /// Keeps the grid of ground inside the craft's circle of view for the craft last
    /// sampled: decides when it is taken, reads it a few rows a frame, and holds the
    /// last whole one in between. KSP-free, so the terrain is handed in.
    ///
    /// <para>One thread only, the one that reads terrain.</para>
    /// </summary>
    public sealed class LandingViewSampler
    {
        /// <summary>The most rows one frame reads.</summary>
        public const int MaxRowsPerFrame = 4;

        /// <summary>The gap between two samples past which the grid held is forgotten, seconds.</summary>
        public const double MaxGapSeconds = 5.0;

        /// <summary>How far short of due a grid may be retaken, so that uneven samples do not put one off by a whole sample.</summary>
        private const double EarlySeconds = 0.05;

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

        private object? _craft;
        private object? _body;
        private double? _lastSample;
        private Taking? _held;
        private Taking? _next;
        private int _readsSinceSample;

        /// <summary>A grid being read, or read, and the site it was placed from.</summary>
        private sealed class Taking
        {
            public Taking(LandingViewGrid.Patch square, double latitude, double longitude, double radius, double at, Func<double, double, double> terrain)
            {
                Square = square;
                SiteLatitude = latitude;
                SiteLongitude = longitude;
                At = at;
                Sweep = LandingViewGrid.Sweep(square, latitude, longitude, radius, terrain);
                var (middleLatitude, middleLongitude) = LandingTerrain.Offset(
                    radius, latitude, longitude, square.MiddleEast, square.MiddleNorth);
                MiddleLatitude = middleLatitude;
                MiddleLongitude = middleLongitude;
            }

            public LandingViewGrid.Patch Square { get; }
            public double SiteLatitude { get; }
            public double SiteLongitude { get; }
            public double MiddleLatitude { get; }
            public double MiddleLongitude { get; }
            public double At { get; }
            public LandingSiteGrid.Sweep Sweep { get; }
            public Grid? Whole { get; set; }

            /// <summary>The square in metres from another site, for a site that has moved since.</summary>
            public LandingViewGrid.Patch From(double latitude, double longitude, double radius)
            {
                var north = (SiteLatitude - latitude) * Math.PI / 180.0 * radius;
                var turn = Math.IEEERemainder(SiteLongitude - longitude, 360.0) * Math.PI / 180.0;
                var east = turn * radius * Math.Cos(latitude * Math.PI / 180.0);
                return LandingViewGrid.Patch.Square(Square.MiddleEast + east, Square.MiddleNorth + north, Square.HalfExtent);
            }
        }

        /// <summary>
        /// The grid to send with this sample, or null when the site's own grid serves or
        /// the first one is not whole yet. A grid that is due is only started here, and
        /// <see cref="Frame"/> reads it. <paramref name="reads"/> is the terrain reads
        /// made since the sample before.
        /// </summary>
        /// <param name="craft">The craft, compared by reference: a load brings a new one even for the same craft.</param>
        /// <param name="seconds">Monotonic real seconds.</param>
        public Grid? Sample(
            object craft,
            object body,
            double seconds,
            double siteLatitude,
            double siteLongitude,
            LandingViewGrid.Look look,
            double siteHalfExtent,
            Func<double, double, double> terrain,
            out int reads)
        {
            reads = _readsSinceSample;
            _readsSinceSample = 0;
            if (!ReferenceEquals(craft, _craft) || !ReferenceEquals(body, _body) || seconds - _lastSample > MaxGapSeconds)
            {
                // A grid taken for another craft, over another body or on an earlier descent describes nowhere this one is going.
                _held = null;
                _next = null;
                _craft = craft;
                _body = body;
            }
            _lastSample = seconds;

            var site = LandingViewGrid.Patch.Square(0, 0, siteHalfExtent);
            if (!(LandingViewGrid.Seen(look) is { } seen)
                || !LandingViewGrid.Wanted(_held != null || _next != null, site, seen))
            {
                _held = null;
                _next = null;
                return null;
            }

            if (_next == null && LandingViewGrid.NeedsRefresh(
                    _held?.From(siteLatitude, siteLongitude, look.Radius),
                    _held == null ? 0 : seconds - _held.At + EarlySeconds,
                    seen))
            {
                _next = new Taking(
                    LandingViewGrid.Cover(seen), siteLatitude, siteLongitude, look.Radius, seconds, terrain);
            }
            return _held?.Whole;
        }

        /// <summary>
        /// One frame's share of the grid being taken, which the next sample sends once
        /// every row is in. Returns the terrain reads made.
        /// </summary>
        public int Frame()
        {
            if (_next is not { } next)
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
            _readsSinceSample += reads;
            if (next.Sweep.Heights is { } heights)
            {
                next.Whole = new Grid(
                    heights, next.MiddleLatitude, next.MiddleLongitude, 2 * next.Square.HalfExtent);
                _held = next;
                _next = null;
            }
            return reads;
        }
    }
}
