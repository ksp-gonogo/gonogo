using System;

namespace Sitrep.Host
{
    /// <summary>
    /// The skyline a landing craft sees, kept between samples and read a few bearings a
    /// frame, so no one frame pays for all of it. A profile is read from the place its
    /// sweep started at and is handed out only once whole: until then the last one stands.
    ///
    /// <para>A sweep starts <see cref="LeadSeconds"/> before the next sample is expected
    /// rather than straight after the last, so it is whole in time for that sample and
    /// no older than it has to be. The first profile for a craft, and one for a craft whose
    /// last is older than <see cref="MaxHeldSeconds"/>, is read whole in the sample.</para>
    ///
    /// <para>One thread only, the one that reads terrain.</para>
    /// </summary>
    public sealed class LandingSkyline
    {
        /// <summary>How long before the next expected sample a sweep starts.</summary>
        public const double LeadSeconds = 0.5;

        /// <summary>How long a sweep takes, short of the lead so that a late frame still leaves it whole in time.</summary>
        public const double ReadSeconds = 0.4;

        /// <summary>The most bearings one frame reads, however long the frame before it was.</summary>
        public const int MaxBearingsPerFrame = 12;

        /// <summary>The age past which a held profile is retaken at once rather than sent again.</summary>
        public const double MaxHeldSeconds = 5.0;

        /// <summary>How far short of due a sweep may start, so that uneven samples do not put one off by a whole sample.</summary>
        private const double EarlySeconds = 0.05;

        /// <summary>The longest gap between samples a start is timed by, so one long gap does not put the next sweep off as long.</summary>
        private const double MaxIntervalSeconds = 2.0;

        private double[]? _angles;
        private Eye _from;
        private double _startedAt;

        private LandingHorizon.Sweep? _sweep;
        private Eye _sweepFrom;
        private double _sweepStartedAt;
        private double _bearingsDue;

        private double? _lastSampleAt;
        private double _interval = SampleCadence.IntervalUt;
        private double _lastFrameAt;
        private int _readsSinceSample;

        /// <summary>Where a skyline is seen from.</summary>
        public readonly struct Eye
        {
            /// <param name="craft">The craft, compared by reference: a load brings a new one even for the same craft.</param>
            /// <param name="terrainAt">The height of the surface seen at a latitude and longitude.</param>
            public Eye(
                object craft,
                object body,
                double latitude,
                double longitude,
                double altitude,
                double heightAboveTerrain,
                double radius,
                Func<double, double, double> terrainAt)
            {
                Craft = craft;
                Body = body;
                Latitude = latitude;
                Longitude = longitude;
                Altitude = altitude;
                HeightAboveTerrain = heightAboveTerrain;
                Radius = radius;
                TerrainAt = terrainAt;
            }

            public object Craft { get; }

            public object Body { get; }

            public double Latitude { get; }

            public double Longitude { get; }

            public double Altitude { get; }

            public double HeightAboveTerrain { get; }

            public double Radius { get; }

            public Func<double, double, double> TerrainAt { get; }

            internal bool SamePlaceAs(Eye other) => ReferenceEquals(Craft, other.Craft) && ReferenceEquals(Body, other.Body);
        }

        /// <summary>
        /// The profile to send with a sample taken from <paramref name="eye"/> at
        /// <paramref name="now"/>, in monotonic real seconds.
        /// </summary>
        /// <param name="reads">The terrain reads made since the sample before, this one's included.</param>
        public double[] Sample(Eye eye, double now, out int reads)
        {
            if (_lastSampleAt is { } last)
            {
                _interval = now - last;
            }
            _lastSampleAt = now;

            if (_sweep?.Angles is { } finished)
            {
                Keep(finished);
            }
            if (_angles == null || !_from.SamePlaceAs(eye) || now - _startedAt > MaxHeldSeconds)
            {
                Start(eye, now);
                _readsSinceSample += _sweep!.Advance(LandingHorizon.AzimuthCount);
                Keep(_sweep.Angles!);
            }

            reads = _readsSinceSample;
            _readsSinceSample = 0;
            return _angles!;
        }

        /// <summary>
        /// One frame's share of the reading, with the craft at <paramref name="eye"/>.
        /// Starts a sweep when one is due, and does nothing for a craft no sample has been
        /// taken of. Returns the terrain reads made.
        /// </summary>
        public int Frame(Eye eye, double now)
        {
            var frameSeconds = now - _lastFrameAt;
            _lastFrameAt = now;
            if (_angles == null || !_from.SamePlaceAs(eye) || _lastSampleAt is not { } lastSampleAt)
            {
                return 0;
            }

            if (_sweep == null)
            {
                var nextSampleAt = lastSampleAt + Math.Min(_interval, MaxIntervalSeconds);
                if (now < nextSampleAt - LeadSeconds)
                {
                    return 0;
                }
                var moved = LandingGroundTrack.DistanceMeters(_from.Latitude, _from.Longitude, eye.Latitude, eye.Longitude, eye.Radius);
                // Due is judged at the sample the sweep is for, not at this frame.
                var age = Math.Max(now, nextSampleAt) - _startedAt;
                var movedByThen = now > _startedAt ? moved * age / (now - _startedAt) : moved;
                if (!LandingHorizon.NeedsRefresh(true, age + EarlySeconds, movedByThen, eye.HeightAboveTerrain))
                {
                    return 0;
                }
                Start(eye, now);
            }
            if (_sweep!.Angles != null)
            {
                return 0;
            }

            _bearingsDue = Math.Min(MaxBearingsPerFrame, _bearingsDue + LandingHorizon.AzimuthCount * frameSeconds / ReadSeconds);
            var bearings = (int)_bearingsDue;
            _bearingsDue -= bearings;
            try
            {
                var reads = _sweep.Advance(bearings);
                _readsSinceSample += reads;
                return reads;
            }
            catch
            {
                _sweep = null;
                throw;
            }
        }

        private void Start(Eye eye, double now)
        {
            _sweep = new LandingHorizon.Sweep(
                (azimuth, range) =>
                {
                    var p = LandingGroundTrack.Destination(eye.Latitude, eye.Longitude, azimuth, range, eye.Radius);
                    return eye.TerrainAt(p.lat, p.lon);
                },
                eye.Altitude,
                eye.Radius,
                LandingHorizon.RangeLimit(eye.HeightAboveTerrain, eye.Radius));
            _sweepFrom = eye;
            _sweepStartedAt = now;
            _bearingsDue = 0;
        }

        private void Keep(double[] angles)
        {
            _angles = angles;
            _from = _sweepFrom;
            _startedAt = _sweepStartedAt;
            _sweep = null;
        }
    }
}
