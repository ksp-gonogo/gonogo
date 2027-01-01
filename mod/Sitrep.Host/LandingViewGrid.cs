using System;

namespace Sitrep.Host
{
    /// <summary>
    /// Pure, KSP-free geometry for the second terrain grid on <c>vessel.landing</c>:
    /// a square of heights over the ground inside the circle the craft looks
    /// through, which the grid about the site may not reach or may hold too
    /// coarsely.
    ///
    /// <para>The circle is the one Landing Status draws: seen from the craft, aimed
    /// at the predicted site, as wide as <see cref="FieldOfViewDegrees"/> gives.
    /// <c>golden-fixtures/landing-view.json</c> holds the two to one answer.</para>
    /// </summary>
    public static class LandingViewGrid
    {
        /// <summary>The field of view when the craft is at the ground, degrees.</summary>
        public const double FovFloorDegrees = 20.0;

        /// <summary>How much wider the view is, degrees, for a craft far above the ground.</summary>
        public const double FovSpanDegrees = 50.0;

        /// <summary>The height, metres, at which the view has opened half of its span.</summary>
        public const double FovKneeMeters = 1500.0;

        /// <summary>How much wider than the circle's ground the grid is taken, as a multiple: room for ground that is not level, and for the craft to move before the next one.</summary>
        public const double Margin = 1.15;

        /// <summary>The least half width of the grid, metres: closer points than this gives tell nothing more of the ground.</summary>
        public const double MinHalfExtentMeters = 30.0;

        /// <summary>The grid is taken once the site's own points are this many times further apart than its own would be.</summary>
        public const double CoarseToStart = 1.5;

        /// <summary>The grid is no longer taken once the site's own points are less than this many times further apart than its own.</summary>
        public const double CoarseToStop = 1.2;

        /// <summary>A site grid with its points no further apart than this, metres, is fine enough whatever the circle's width.</summary>
        public const double FineCellMeters = 10.0;

        /// <summary>The room the site's grid must have round the circle before this one stops, as a multiple of the circle's reach.</summary>
        public const double RoomToStop = 1.05;

        /// <summary>The longest a grid is kept, seconds, once the circle has moved or changed size.</summary>
        public const double RefreshSeconds = 1.0;

        /// <summary>The share of a grid's outer points past which it holds no height to read between, each side.</summary>
        private const double Rim = 1.0 / LandingSiteGrid.Size;

        /// <summary>Rays followed round the circle.</summary>
        private const int Rays = 64;

        /// <summary>The field of view, degrees, of a craft this high above the ground.</summary>
        public static double FieldOfViewDegrees(double heightMeters)
        {
            var h = Math.Max(0.0, heightMeters);
            return FovFloorDegrees + FovSpanDegrees * h / (h + FovKneeMeters);
        }

        /// <summary>Where the craft looks from and at, in metres east and north of the predicted site.</summary>
        public readonly struct Look
        {
            public Look(
                double distanceMeters,
                double bearingDegrees,
                double altitude,
                double heightMeters,
                double siteElevation,
                double lowestElevation,
                double radius)
            {
                DistanceMeters = distanceMeters;
                BearingDegrees = bearingDegrees;
                Altitude = altitude;
                HeightMeters = heightMeters;
                SiteElevation = siteElevation;
                LowestElevation = lowestElevation;
                Radius = radius;
            }

            /// <summary>Ground distance from the craft to the site, metres.</summary>
            public double DistanceMeters { get; }

            /// <summary>Bearing from the craft to the site, degrees clockwise from north.</summary>
            public double BearingDegrees { get; }

            /// <summary>The craft's altitude above sea level, metres.</summary>
            public double Altitude { get; }

            /// <summary>The craft's height above the ground, metres, which sets the field of view.</summary>
            public double HeightMeters { get; }

            /// <summary>The elevation of what is seen at the site, metres: the sea's surface over an ocean.</summary>
            public double SiteElevation { get; }

            /// <summary>The lowest ground known about the site, metres: the circle falls furthest away over it.</summary>
            public double LowestElevation { get; }

            /// <summary>The body's radius, metres.</summary>
            public double Radius { get; }
        }

        /// <summary>A rectangle of ground, metres east and north of the predicted site.</summary>
        public readonly struct Patch
        {
            public Patch(double west, double east, double south, double north)
            {
                West = west;
                East = east;
                South = south;
                North = north;
            }

            public double West { get; }
            public double East { get; }
            public double South { get; }
            public double North { get; }

            public double MiddleEast => (West + East) / 2;
            public double MiddleNorth => (South + North) / 2;

            /// <summary>Half the longer side, metres.</summary>
            public double HalfExtent => Math.Max(East - West, North - South) / 2;

            /// <summary>The square a grid of this half width covers.</summary>
            public static Patch Square(double middleEast, double middleNorth, double halfExtent) => new Patch(
                middleEast - halfExtent, middleEast + halfExtent, middleNorth - halfExtent, middleNorth + halfExtent);

            /// <summary>Whether a grid over this patch has a height to read everywhere in <paramref name="other"/>, and would with its width divided by <paramref name="room"/>.</summary>
            public bool Holds(Patch other, double room = 1.0)
            {
                var reach = HalfExtent * (1 - Rim) / room;
                return other.West >= MiddleEast - reach && other.East <= MiddleEast + reach
                    && other.South >= MiddleNorth - reach && other.North <= MiddleNorth + reach;
            }
        }

        /// <summary>
        /// The ground inside the circle, as a rectangle about it: where its rays meet
        /// level ground at the site's elevation and at the lowest known, each falling
        /// away with the body's curve. A ray that passes over the horizon is ended at
        /// the horizon. Null when the craft is not above the ground.
        /// </summary>
        public static Patch? Seen(Look look)
        {
            var bearing = look.BearingDegrees * Math.PI / 180.0;
            double sin = Math.Sin(bearing), cos = Math.Cos(bearing);
            var drift = look.DistanceMeters;
            double craftEast = -drift * sin, craftNorth = -drift * cos;
            var bend = look.Radius > 0 ? 1 / (2 * look.Radius) : 0.0;

            // Ahead and up, in the plane through the craft and the site.
            var down = look.SiteElevation - bend * drift * drift - look.Altitude;
            var length = Math.Sqrt(drift * drift + down * down);
            if (!(length > 0) || double.IsInfinity(length))
            {
                return null;
            }
            double ahead = drift / length, rise = down / length;
            var tan = Math.Tan(FieldOfViewDegrees(look.HeightMeters) * Math.PI / 360.0);

            double west = double.PositiveInfinity, east = double.NegativeInfinity;
            double south = double.PositiveInfinity, north = double.NegativeInfinity;
            foreach (var level in new[] { look.SiteElevation, Math.Min(look.SiteElevation, look.LowestElevation) })
            {
                var over = look.Altitude - level;
                if (!(over > 0))
                {
                    continue;
                }
                for (var i = 0; i < Rays; i++)
                {
                    var turn = 2 * Math.PI * i / Rays;
                    double across = tan * Math.Cos(turn), up = tan * Math.Sin(turn);
                    var along = ahead - up * rise;
                    var climb = rise + up * ahead;
                    var levelSquared = along * along + across * across;
                    var reach = ReachOnLevel(over, climb, bend * levelSquared, levelSquared);
                    var e = craftEast + reach * (along * sin + across * cos);
                    var n = craftNorth + reach * (along * cos - across * sin);
                    west = Math.Min(west, e);
                    east = Math.Max(east, e);
                    south = Math.Min(south, n);
                    north = Math.Max(north, n);
                }
            }
            return west <= east ? new Patch(west, east, south, north) : (Patch?)null;
        }

        /// <summary>How many of its own lengths a ray runs before it meets ground <paramref name="over"/> metres below its start that falls away by <paramref name="bend"/> a length squared, or to the horizon when it meets none.</summary>
        private static double ReachOnLevel(double over, double climb, double bend, double levelSquared)
        {
            var root = climb * climb - 4 * bend * over;
            if (climb < 0 && root >= 0)
            {
                return 2 * over / (-climb + Math.Sqrt(root));
            }
            // A body of unknown radius has no horizon to end at.
            return bend > 0 && levelSquared > 0 ? Math.Sqrt(over / bend) : 0.0;
        }

        /// <summary>The square of ground to take a grid over, for a circle that falls on <paramref name="seen"/>.</summary>
        public static Patch Cover(Patch seen) => Patch.Square(
            seen.MiddleEast,
            seen.MiddleNorth,
            Math.Max(MinHalfExtentMeters, seen.HalfExtent * Margin / (1 - Rim)));

        /// <summary>
        /// Whether the grid is taken at all. It is when the site's grid misses part of
        /// the circle or holds it too coarsely, and stays until the site's grid does
        /// clearly better than that, so it does not come and go about one line.
        /// </summary>
        public static bool Wanted(bool taking, Patch site, Patch seen)
        {
            if (!site.Holds(seen, taking ? RoomToStop : 1.0))
            {
                return true;
            }
            var cell = LandingSiteGrid.CellMeters(site.HalfExtent);
            return cell > FineCellMeters
                && cell > (taking ? CoarseToStop : CoarseToStart) * LandingSiteGrid.CellMeters(Cover(seen).HalfExtent);
        }

        /// <summary>
        /// Whether the grid should be taken again: after
        /// <see cref="LandingSiteGrid.MinRefreshSeconds"/> when the circle has left the
        /// one held, and after <see cref="RefreshSeconds"/> when it has moved a point's
        /// width or its size has changed by a tenth. A circle that stays put needs no
        /// other, since the ground does not move.
        /// </summary>
        public static bool NeedsRefresh(Patch? held, double secondsSinceLast, Patch seen)
        {
            if (!(held is { } grid)) return true;
            if (secondsSinceLast < LandingSiteGrid.MinRefreshSeconds) return false;
            if (!grid.Holds(seen)) return true;
            if (secondsSinceLast < RefreshSeconds) return false;
            var cover = Cover(seen);
            var moved = Math.Max(
                Math.Abs(cover.MiddleEast - grid.MiddleEast), Math.Abs(cover.MiddleNorth - grid.MiddleNorth));
            return moved > LandingSiteGrid.CellMeters(grid.HalfExtent)
                || Math.Abs(cover.HalfExtent - grid.HalfExtent) > 0.1 * grid.HalfExtent;
        }

        /// <summary>A grid over <paramref name="square"/>, its points placed from the site at a latitude and longitude as the site's own grid places them, to a tenth of a metre of height.</summary>
        public static LandingSiteGrid.Sweep Sweep(
            Patch square, double siteLatitude, double siteLongitude, double radius, Func<double, double, double> terrain) =>
            new LandingSiteGrid.Sweep((row, column) =>
            {
                var (east, north) = LandingSiteGrid.Offset(row, column, square.HalfExtent);
                var (latitude, longitude) = LandingTerrain.Offset(
                    radius, siteLatitude, siteLongitude, square.MiddleEast + east, square.MiddleNorth + north);
                return Math.Round(terrain(latitude, longitude), 1);
            });
    }
}
