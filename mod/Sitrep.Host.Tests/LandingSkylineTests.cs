using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class LandingSkylineTests
    {
        private const double Radius = 200_000.0;
        private const int WholeProfile = LandingHorizon.AzimuthCount * LandingHorizon.RangeSamples;

        private readonly object _craft = new object();
        private readonly object _body = new object();

        private static double Hills(double latitude, double longitude) =>
            400.0 * Math.Sin(latitude * 40.0) * Math.Cos(longitude * 55.0);

        /// <summary>The craft's height when a flight starts. Low, it moves a tenth of its height in a second, and its skyline is due every second.</summary>
        private double _startHeight = 400.0;

        /// <summary>A craft crossing the ground at 60 m/s and falling at 5 m/s.</summary>
        private LandingSkyline.Eye EyeAt(double t, object? craft = null, object? body = null, Func<double, double, double>? terrain = null)
        {
            var longitude = 10.0 + 60.0 * t / Radius * (180.0 / Math.PI);
            return new LandingSkyline.Eye(craft ?? _craft, body ?? _body, 5.0, longitude, _startHeight - 5.0 * t, _startHeight - 5.0 * t, Radius, terrain ?? Hills);
        }

        private static double[] ProfileFrom(LandingSkyline.Eye eye) => LandingHorizon.Profile(
            (azimuth, range) =>
            {
                var p = LandingGroundTrack.Destination(eye.Latitude, eye.Longitude, azimuth, range, eye.Radius);
                return eye.TerrainAt(p.lat, p.lon);
            },
            eye.Altitude,
            eye.Radius,
            LandingHorizon.RangeLimit(eye.HeightAboveTerrain, eye.Radius));

        private sealed class Flight
        {
            public readonly List<int> FrameReads = new List<int>();
            public readonly List<double> SweepStarts = new List<double>();
            public readonly List<(double at, double[] angles)> Sent = new List<(double at, double[] angles)>();
        }

        /// <summary>Flies at a steady frame rate, with a sample every <paramref name="interval"/> seconds taken before that frame's share.</summary>
        private Flight Fly(LandingSkyline skyline, double seconds, double framesPerSecond, double interval, double samplesUntil = double.MaxValue)
        {
            var flight = new Flight();
            var nextSample = 0.0;
            for (var frame = 0; frame / framesPerSecond < seconds; frame++)
            {
                var t = frame / framesPerSecond;
                if (t >= nextSample - 1e-9 && t <= samplesUntil)
                {
                    flight.Sent.Add((t, skyline.Sample(EyeAt(t), t, out _)));
                    nextSample += interval;
                }
                var before = flight.FrameReads.Count > 0 ? flight.FrameReads[flight.FrameReads.Count - 1] : 0;
                var reads = skyline.Frame(EyeAt(t), t);
                if (reads > 0 && before == 0)
                {
                    flight.SweepStarts.Add(t);
                }
                flight.FrameReads.Add(reads);
            }
            return flight;
        }

        /// <summary>How old each sent profile is, found by the moment of the flight whose skyline it is.</summary>
        private double AgeOf((double at, double[] angles) sent, double framesPerSecond)
        {
            for (var frame = (int)Math.Round(sent.at * framesPerSecond); frame >= 0; frame--)
            {
                var t = frame / framesPerSecond;
                if (ProfileFrom(EyeAt(t)).SequenceEqual(sent.angles))
                {
                    return sent.at - t;
                }
            }
            throw new InvalidOperationException("the profile sent at " + sent.at + " s is not the skyline of any one moment of the flight");
        }

        [Theory]
        [InlineData(1.0)]
        [InlineData(0.1)]
        public void OneFrameReadsASmallShareOfTheSkyline(double interval)
        {
            var flight = Fly(new LandingSkyline(), 12.0, 60.0, interval);

            Assert.InRange(flight.FrameReads.Max(), 1, 4 * LandingHorizon.RangeSamples);
            Assert.True(flight.SweepStarts.Count >= 9, "the skyline must go on being retaken, and was started " + flight.SweepStarts.Count + " times");
        }

        [Theory]
        [InlineData(5.0)]
        [InlineData(2.0)]
        public void ASlowFrameIsNotFollowedByALongRead(double framesPerSecond)
        {
            var flight = Fly(new LandingSkyline(), 12.0, framesPerSecond, 1.0);

            Assert.InRange(flight.FrameReads.Max(), 1, LandingSkyline.MaxBearingsPerFrame * LandingHorizon.RangeSamples);
        }

        [Theory]
        [InlineData(20.0)]
        [InlineData(60.0)]
        [InlineData(144.0)]
        public void AtOneSampleASecondEverySampleCarriesASkylineFromHalfASecondBefore(double framesPerSecond)
        {
            var flight = Fly(new LandingSkyline(), 8.0, framesPerSecond, 1.0);

            Assert.Equal(0.0, AgeOf(flight.Sent[0], framesPerSecond));
            foreach (var sent in flight.Sent.Skip(1))
            {
                Assert.InRange(AgeOf(sent, framesPerSecond), 0.4, LandingSkyline.LeadSeconds + 0.01);
            }
        }

        [Fact]
        public void HighUpWhereASkylineIsKeptForTwoSamplesItIsHalfASecondOlderThanWhenReadInTheSample()
        {
            _startHeight = 10_000.0;
            var flight = Fly(new LandingSkyline(), 9.0, 60.0, 1.0);

            // Read in the sample, these ages are 0 and 1.
            var ages = flight.Sent.Skip(2).Select(sent => AgeOf(sent, 60.0)).ToArray();
            Assert.All(ages.Where((_, i) => i % 2 == 0), age => Assert.InRange(age, 0.4, 0.51));
            Assert.All(ages.Where((_, i) => i % 2 == 1), age => Assert.InRange(age, 1.4, 1.51));
        }

        [Fact]
        public void AtTenSamplesASecondTheSkylineIsNeverOlderThanASecondAndAHalf()
        {
            var flight = Fly(new LandingSkyline(), 6.0, 60.0, 0.1);

            Assert.All(flight.Sent, sent => Assert.InRange(AgeOf(sent, 60.0), 0.0, 1.5));
        }

        [Fact]
        public void TheFirstSkylineForACraftIsReadInItsSample()
        {
            var skyline = new LandingSkyline();

            Assert.Equal(ProfileFrom(EyeAt(0.0)), skyline.Sample(EyeAt(0.0), 0.0, out var reads));
            Assert.Equal(WholeProfile, reads);
        }

        [Theory]
        // With a sweep part read, and with one whole and waiting for its sample.
        [InlineData(true, 1.7)]
        [InlineData(false, 1.7)]
        [InlineData(true, 1.95)]
        [InlineData(false, 1.95)]
        public void AnotherCraftOrBodyIsNeverSentASkylineReadForTheLast(bool otherCraft, double after)
        {
            var skyline = new LandingSkyline();
            Fly(skyline, after, 60.0, 1.0);
            var other = otherCraft
                ? EyeAt(2.0, craft: new object(), terrain: (_, _) => 50.0)
                : EyeAt(2.0, body: new object(), terrain: (_, _) => 50.0);

            Assert.Equal(0, skyline.Frame(other, 1.96));
            Assert.Equal(ProfileFrom(other), skyline.Sample(other, 2.0, out _));
            Assert.Equal(ProfileFrom(other), skyline.Sample(other, 2.1, out _));
        }

        [Fact]
        public void WhenTheSamplesStopTheReadingStopsAfterTheSweepUnderWay()
        {
            var flight = Fly(new LandingSkyline(), 30.0, 60.0, 1.0, samplesUntil: 3.0);

            Assert.True(flight.SweepStarts.Last() < 4.0, "a sweep started at " + flight.SweepStarts.Last() + " s with nothing sampling");
        }

        [Fact]
        public void ASkylineLeftOverFromBeforeALongGapIsRetakenAtOnce()
        {
            var skyline = new LandingSkyline();
            Fly(skyline, 1.95, 60.0, 1.0);

            Assert.Equal(ProfileFrom(EyeAt(30.0)), skyline.Sample(EyeAt(30.0), 30.0, out _));
        }

        [Fact]
        public void AReadThatFailsLeavesTheLastSkylineStanding()
        {
            var skyline = new LandingSkyline();
            var first = skyline.Sample(EyeAt(0.0), 0.0, out _);

            Assert.Throws<InvalidOperationException>(
                () => skyline.Frame(EyeAt(0.9, terrain: (_, _) => throw new InvalidOperationException()), 0.9));

            Assert.Same(first, skyline.Sample(EyeAt(1.0), 1.0, out _));
        }

        [Fact]
        public void EachSampleReportsTheReadsMadeSinceTheLast()
        {
            var skyline = new LandingSkyline();
            skyline.Sample(EyeAt(0.0), 0.0, out _);
            var frames = 0;
            for (var t = 0.0; t < 1.0; t += 1 / 60.0)
            {
                frames += skyline.Frame(EyeAt(t), t);
            }

            skyline.Sample(EyeAt(1.0), 1.0, out var reads);

            Assert.Equal(WholeProfile, frames);
            Assert.Equal(frames, reads);
        }
    }
}
