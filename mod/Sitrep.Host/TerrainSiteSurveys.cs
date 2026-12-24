using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>A body's ground, as its readers need it.</summary>
    public sealed class SiteBody
    {
        public SiteBody(
            double radius,
            bool hasOcean,
            Func<double, double, double> floor,
            Func<double, double, string?> biome)
        {
            Radius = radius;
            HasOcean = hasOcean;
            Floor = floor;
            Biome = biome;
        }

        /// <summary>Metres.</summary>
        public double Radius { get; }

        public bool HasOcean { get; }

        /// <summary>The terrain's height at a latitude and longitude, the sea bed's under an ocean.</summary>
        public Func<double, double, double> Floor { get; }

        public Func<double, double, string?> Biome { get; }

        /// <summary>The height of what is stood on at a latitude and longitude, with the sea's surface in place of its bed.</summary>
        public double Surface(double latitude, double longitude)
        {
            var height = Floor(latitude, longitude);
            return HasOcean ? Math.Max(0d, height) : height;
        }
    }

    /// <summary>
    /// Answers <c>system.terrain.site</c>. The ground is read a slice a call,
    /// no more than one slice in <see cref="SliceSeconds"/> however many
    /// screens are calling, and the last few answers are kept, so screens
    /// asking about one place share one reading of it.
    /// </summary>
    public sealed class TerrainSiteSurveys
    {
        /// <summary>The command's id.</summary>
        public const string Command = "system.terrain.site";

        /// <summary>The least time between two slices of a survey.</summary>
        public const double SliceSeconds = 0.04;

        /// <summary>Rows of the square read in one slice.</summary>
        public const int RowsPerSlice = 4;

        /// <summary>The metres from a place to the points its slope is read at.</summary>
        public const double FootprintMeters = 100.0;

        private const int Kept = 4;
        private const int MostWaiting = 4;

        private readonly Func<string, SiteBody?> _bodyOf;
        private readonly Func<double> _seconds;
        private readonly List<Survey> _done = new List<Survey>();
        private readonly List<TerrainSiteRequest> _waiting = new List<TerrainSiteRequest>();
        private Survey? _current;
        private double _lastSlice = double.NegativeInfinity;

        public TerrainSiteSurveys(Func<string, SiteBody?> bodyOf, Func<double> seconds)
        {
            _bodyOf = bodyOf;
            _seconds = seconds;
        }

        public CommandResult<TerrainSite> Handle(TerrainSiteRequest? args)
        {
            var body = args == null || string.IsNullOrEmpty(args.Body) ? null : _bodyOf(args.Body);
            if (body == null)
            {
                return CommandResult<TerrainSite>.Fail(CommandErrorCode.NotFound);
            }
            if (!IsFinite(args!.Latitude) || !IsFinite(args.Longitude)
                || !IsFinite(args.FromLatitude) || !IsFinite(args.FromLongitude))
            {
                return CommandResult<TerrainSite>.Fail(CommandErrorCode.Range);
            }

            var kept = _done.Find(s => s.Answers(args));
            if (kept != null)
            {
                return CommandResult<TerrainSite>.Ok(kept.Result);
            }

            if (_current == null || !_current.Answers(args))
            {
                var at = _waiting.FindIndex(w => w.Asker == args.Asker);
                if (at >= 0) _waiting[at] = args;
                else _waiting.Add(args);
                if (_waiting.Count > MostWaiting) _waiting.RemoveAt(0);
            }

            Advance();

            kept = _done.Find(s => s.Answers(args));
            return CommandResult<TerrainSite>.Ok(kept?.Result ?? new TerrainSite());
        }

        private void Advance()
        {
            var now = _seconds();
            if (now - _lastSlice < SliceSeconds) return;
            while (_current == null && _waiting.Count > 0)
            {
                var next = _waiting[0];
                _waiting.RemoveAt(0);
                var body = _bodyOf(next.Body);
                if (body != null && !_done.Exists(s => s.Answers(next)))
                {
                    _current = new Survey(next, body);
                }
            }
            if (_current == null) return;

            _lastSlice = now;
            if (!_current.Advance()) return;
            _done.Add(_current);
            if (_done.Count > Kept) _done.RemoveAt(0);
            _current = null;
        }

        private static bool IsFinite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);

        /// <summary>One place being read, or read.</summary>
        private sealed class Survey
        {
            private readonly TerrainSiteRequest _args;
            private readonly SiteBody _body;
            private readonly double _halfExtent;
            private readonly LandingSiteGrid.Sweep _grid;
            private bool _aboutDone;

            public Survey(TerrainSiteRequest args, SiteBody body)
            {
                _args = args;
                _body = body;
                _halfExtent = HalfExtent(args, body);
                _grid = new LandingSiteGrid.Sweep((row, column) =>
                {
                    var (east, north) = LandingSiteGrid.Offset(row, column, _halfExtent);
                    var (latitude, longitude) = LandingTerrain.Offset(
                        body.Radius, args.Latitude, args.Longitude, east, north);
                    return body.Floor(latitude, longitude);
                });
            }

            public TerrainSite Result { get; } = new TerrainSite();

            /// <summary>Whether this survey's reading serves for <paramref name="args"/>: the same ground to within a quarter of the square's spacing.</summary>
            public bool Answers(TerrainSiteRequest args)
            {
                if (args.Body != _args.Body) return false;
                var near = LandingSiteGrid.CellMeters(_halfExtent) / 4;
                var half = HalfExtent(args, _body);
                return LandingGroundTrack.DistanceMeters(
                        _args.Latitude, _args.Longitude, args.Latitude, args.Longitude, _body.Radius) <= near
                    && LandingGroundTrack.DistanceMeters(
                        _args.FromLatitude, _args.FromLongitude, args.FromLatitude, args.FromLongitude, _body.Radius)
                        <= LandingSiteGrid.CellMeters(_halfExtent)
                    && Math.Abs(half - _halfExtent) <= LandingSiteGrid.ExtentChangeFraction * _halfExtent;
            }

            /// <summary>Reads one more slice, and says whether that was the last.</summary>
            public bool Advance()
            {
                if (!_aboutDone)
                {
                    ReadPlace();
                    ReadStrip();
                    _aboutDone = true;
                }
                _grid.Advance(RowsPerSlice);
                if (_grid.Heights is not { } heights) return false;

                Result.SiteHeights = heights;
                Result.SiteHeightsSize = LandingSiteGrid.Size;
                Result.SiteHeightsExtentMeters = 2 * _halfExtent;
                Result.Ready = true;
                return true;
            }

            private void ReadPlace()
            {
                Result.Latitude = _args.Latitude;
                Result.Longitude = _args.Longitude;
                Result.TerrainElevation = _body.Floor(_args.Latitude, _args.Longitude);
                Result.Biome = _body.Biome(_args.Latitude, _args.Longitude);
                var ring = LandingTerrain.Ring(
                    _body.Radius, _args.Latitude, _args.Longitude, FootprintMeters, _body.Floor);
                if (LandingTerrain.FitSurface(ring, _body.HasOcean) is { } fit)
                {
                    Result.SlopeAngle = fit.SlopeDeg;
                    Result.SlopeHeading = fit.HeadingDeg;
                    Result.Roughness = fit.Roughness;
                    Result.RoughnessFootprintMeters = FootprintMeters;
                }
            }

            private void ReadStrip()
            {
                var track = LandingGroundTrack.Track(
                    _args.FromLatitude,
                    _args.FromLongitude,
                    _args.Latitude,
                    _args.Longitude,
                    _args.HeightAboveTerrain,
                    _args.VerticalSpeed,
                    _args.SurfaceSpeed,
                    _body.Radius,
                    _body.Floor);
                Result.GroundTrackDistances = track.Distances;
                Result.GroundTrackElevations = track.Elevations;
            }

            private static double HalfExtent(TerrainSiteRequest args, SiteBody body) =>
                LandingSiteGrid.HalfExtentMeters(
                    LandingGroundTrack.DistanceMeters(
                        args.FromLatitude, args.FromLongitude, args.Latitude, args.Longitude, body.Radius),
                    args.HeightAboveTerrain);
        }
    }
}
