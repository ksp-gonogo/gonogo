using System;
using System.Collections.Generic;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// Unit tests for the pure terrain plane-fit (<see cref="LandingTerrain"/>):
    /// slope, downhill heading, and residual roughness from sampled heights.
    /// </summary>
    public class LandingTerrainTests
    {
        /// <summary>A 3x3 grid at +/- 5 m, heights from h(east, north).</summary>
        private static List<LandingTerrain.Sample> Grid(Func<double, double, double> h)
        {
            var samples = new List<LandingTerrain.Sample>();
            foreach (var e in new[] { -5.0, 0.0, 5.0 })
                foreach (var n in new[] { -5.0, 0.0, 5.0 })
                    samples.Add(new LandingTerrain.Sample(e, n, h(e, n)));
            return samples;
        }

        [Fact]
        public void FlatTerrainIsZeroSlopeZeroRoughnessNoHeading()
        {
            var fit = LandingTerrain.FitPlane(Grid((_, _) => 100.0));
            Assert.NotNull(fit);
            Assert.Equal(0.0, fit!.Value.SlopeDeg, 6);
            Assert.Equal(0.0, fit.Value.Roughness, 6);
            Assert.Null(fit.Value.HeadingDeg); // below the noise floor
        }

        [Fact]
        public void UniformInclineRisingNorthFallsSouth()
        {
            // h rises 0.5 m per m north => slope atan(0.5) = 26.565 deg, downhill
            // = south (180 deg), a perfect plane so zero residual roughness.
            var fit = LandingTerrain.FitPlane(Grid((_, n) => 100.0 + 0.5 * n));
            Assert.NotNull(fit);
            Assert.Equal(26.57, fit!.Value.SlopeDeg, 2);
            Assert.NotNull(fit.Value.HeadingDeg);
            Assert.Equal(180.0, fit.Value.HeadingDeg!.Value, 2);
            Assert.Equal(0.0, fit.Value.Roughness, 6);
        }

        [Fact]
        public void UniformInclineRisingEastFallsWest()
        {
            var fit = LandingTerrain.FitPlane(Grid((e, _) => 100.0 + 0.5 * e));
            Assert.NotNull(fit);
            Assert.Equal(26.57, fit!.Value.SlopeDeg, 2);
            Assert.Equal(270.0, fit.Value.HeadingDeg!.Value, 2); // downhill = west
        }

        [Fact]
        public void RoughnessIsResidualAfterRemovingTheSlopePlane()
        {
            // A tilted plane plus a single 3 m bump: slope is still ~the tilt,
            // and the roughness captures the bump, not the tilt.
            var samples = Grid((_, n) => 100.0 + 0.5 * n);
            samples[0] = new LandingTerrain.Sample(
                samples[0].East, samples[0].North, samples[0].Height + 3.0);
            var fit = LandingTerrain.FitPlane(samples);
            Assert.NotNull(fit);
            // Tilt dominates the slope; the bump barely moves it.
            Assert.True(fit!.Value.SlopeDeg > 20 && fit.Value.SlopeDeg < 33);
            // Residual roughness is well above zero because of the bump.
            Assert.True(fit.Value.Roughness > 0.5);
        }

        [Fact]
        public void ReturnsNullBelowThreeSamples()
        {
            Assert.Null(
                LandingTerrain.FitPlane(
                    new List<LandingTerrain.Sample>
                    {
                        new(0, 0, 1),
                        new(1, 0, 1),
                    }));
        }

        [Fact]
        public void OverTheSeaTheSurfaceIsLevelWhateverTheFloorDoes()
        {
            var floor = Grid((e, n) => -40.0 + 0.5 * e + (n > 0 ? 3.0 : 0.0));
            var fit = LandingTerrain.FitSurface(floor, hasOcean: true);
            Assert.NotNull(fit);
            Assert.Equal(0.0, fit!.Value.SlopeDeg, 6);
            Assert.Equal(0.0, fit.Value.Roughness, 6);
            Assert.Null(fit.Value.HeadingDeg);
        }

        [Fact]
        public void GroundBelowZeroOnABodyWithNoOceanKeepsItsSlope()
        {
            var fit = LandingTerrain.FitSurface(Grid((_, n) => -40.0 + 0.5 * n), hasOcean: false);
            Assert.Equal(26.57, fit!.Value.SlopeDeg, 2);
        }

        [Fact]
        public void AShoreIsFittedToTheGroundAboveTheWater()
        {
            // Ground rising north through sea level: only the northern row stands above the water.
            var fit = LandingTerrain.FitSurface(Grid((_, n) => 0.5 * n), hasOcean: true);
            Assert.InRange(fit!.Value.SlopeDeg, 1.0, 26.0);
            Assert.Equal(180.0, fit.Value.HeadingDeg!.Value, 2);
        }

        public static IEnumerable<object[]> Places()
        {
            foreach (var latitude in new[] { 0.0, 60.0, -60.0, 80.0, -80.0 })
                foreach (var longitude in new[] { 20.0, 179.9, -179.9 })
                    foreach (var radius in new[] { 60_000.0, 200_000.0, 600_000.0 })
                        yield return new object[] { latitude, longitude, radius };
        }

        private static readonly (double East, double North)[] Steps =
        {
            (30_000, 0), (-30_000, 0), (0, 30_000), (0, -30_000), (21_000, -12_000), (-3, 4), (0, 0),
        };

        [Theory]
        [MemberData(nameof(Places))]
        public void AnOffsetIsAsFarAsItSaysAndComesBackTheSame(double latitude, double longitude, double radius)
        {
            Assert.Equal((latitude, longitude), LandingTerrain.Offset(radius, latitude, longitude, 0, 0));
            foreach (var (east, north) in Steps)
            {
                var (la, lo) = LandingTerrain.Offset(radius, latitude, longitude, east, north);
                Assert.Equal(
                    Math.Sqrt(east * east + north * north),
                    LandingGroundTrack.DistanceMeters(latitude, longitude, la, lo, radius), 2);
                var back = LandingTerrain.OffsetTo(radius, latitude, longitude, la, lo);
                Assert.Equal(east, back.East, 2);
                Assert.Equal(north, back.North, 2);
            }
        }

        [Theory]
        [MemberData(nameof(Places))]
        public void ACraftPlacedByItsCourseAtTheSiteIsOverItsOwnGround(double latitude, double longitude, double radius)
        {
            for (var way = 0; way < 360; way += 30)
            {
                var (craftLat, craftLon) = LandingGroundTrack.Destination(latitude, longitude, way, 30_000, radius);
                var course = LandingGroundTrack.CourseAtSiteDegrees(craftLat, craftLon, latitude, longitude) * Math.PI / 180;
                var (la, lo) = LandingTerrain.Offset(
                    radius, latitude, longitude, -30_000 * Math.Sin(course), -30_000 * Math.Cos(course));
                Assert.InRange(LandingGroundTrack.DistanceMeters(craftLat, craftLon, la, lo, radius), 0, 0.1);
            }
        }

        [Fact]
        public void AnOffsetNearTheEquatorIsTheFlatOneToWithinAHundredMetres()
        {
            const double mun = 200_000;
            foreach (var (east, north) in Steps)
            {
                var (la, lo) = LandingTerrain.Offset(mun, 0, 20, east, north);
                var flatLatitude = north / mun * 180 / Math.PI;
                var flatLongitude = 20 + east / mun * 180 / Math.PI;
                Assert.InRange(LandingGroundTrack.DistanceMeters(flatLatitude, flatLongitude, la, lo, mun), 0, 100);
            }
        }
    }
}
