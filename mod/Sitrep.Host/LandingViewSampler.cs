using System;

namespace Sitrep.Host
{
    /// <summary>
    /// Keeps the grid of ground inside the craft's circle of view for the craft last
    /// sampled: decides when it is taken, reads it a few rows a sample, and holds the
    /// last whole one in between. KSP-free, so the terrain is handed in.
    /// </summary>
    public sealed class LandingViewSampler
    {
        /// <summary>The longest this grid waits for the site's own grid to finish before it reads alongside it, seconds.</summary>
        private const double MostWaitSeconds = 1.0;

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
        /// the first one is not whole yet. <paramref name="reads"/> is the terrain reads
        /// this took: none on a sample where <paramref name="siteReading"/> says the
        /// site's grid read its own rows, unless this one has waited too long.
        /// </summary>
        public Grid? Sample(
            object craft,
            object body,
            double seconds,
            double siteLatitude,
            double siteLongitude,
            LandingViewGrid.Look look,
            double siteHalfExtent,
            bool siteReading,
            Func<double, double, double> terrain,
            out int reads)
        {
            reads = 0;
            if (!Equals(craft, _craft) || !ReferenceEquals(body, _body))
            {
                // A grid taken for another craft or over another body describes nowhere this one is going.
                _held = null;
                _next = null;
                _lastSample = null;
                _craft = craft;
                _body = body;
            }
            // The first sample has none before it to pace by, and reads one row.
            var rows = _lastSample is { } last
                ? LandingSweepPacing.PerSample(
                    LandingSiteGrid.Size, seconds - last, LandingSiteGrid.MinRefreshSeconds)
                : 1;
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
                    _held == null ? 0 : seconds - _held.At,
                    seen))
            {
                _next = new Taking(
                    LandingViewGrid.Cover(seen), siteLatitude, siteLongitude, look.Radius, seconds, terrain);
            }
            if (_next != null && (!siteReading || seconds - _next.At > MostWaitSeconds))
            {
                reads = _next.Sweep.Advance(rows);
                if (_next.Sweep.Heights is { } heights)
                {
                    _next.Whole = new Grid(
                        heights, _next.MiddleLatitude, _next.MiddleLongitude, 2 * _next.Square.HalfExtent);
                    _held = _next;
                    _next = null;
                }
            }
            return _held?.Whole;
        }
    }
}
