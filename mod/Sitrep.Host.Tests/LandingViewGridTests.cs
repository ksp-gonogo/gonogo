using System;
using System.IO;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Text.Json;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The second terrain grid on <c>vessel.landing</c>: where the craft's circle of
    /// view falls, when a grid over it is wanted, and when it is taken again.
    /// </summary>
    public class LandingViewGridTests
    {
        private const double Mun = 200_000;

        private static LandingViewGrid.Look Look(
            double distance, double height, double bearing = 90, double site = 0, double? lowest = null, double radius = Mun) =>
            new LandingViewGrid.Look(distance, bearing, height, height, site, lowest ?? site, radius);

        private static LandingViewGrid.Patch SiteGrid(double distance, double height) =>
            LandingViewGrid.Patch.Square(0, 0, LandingSiteGrid.HalfExtentMeters(distance, height));

        private static string Fixture([CallerFilePath] string source = "") =>
            File.ReadAllText(Path.Combine(Path.GetDirectoryName(source)!, "..", "golden-fixtures", "landing-view.json"));

        /// <summary>The app draws the circle and the mod reads the ground in it, so the two must put it in one place.</summary>
        [Fact]
        public void FindsTheCircleWhereTheAppDrawsIt()
        {
            using var document = JsonDocument.Parse(Fixture());
            var cases = document.RootElement.EnumerateObject().ToList();
            Assert.True(cases.Count >= 6);
            foreach (var one in cases)
            {
                double Of(string name) => one.Value.GetProperty(name).GetDouble();
                var seen = LandingViewGrid.Seen(new LandingViewGrid.Look(
                    Of("driftMeters"), Of("driftBearingDeg"), Of("altitudeAsl"), Of("aglMeters"),
                    Of("siteElevation"), Of("siteElevation"), Of("bodyRadiusMeters")))!.Value;
                Assert.Equal(Of("fov"), LandingViewGrid.FieldOfViewDegrees(Of("aglMeters")), 3);
                var near = 0.01 * seen.HalfExtent;
                Assert.InRange(seen.West, Of("west") - near, Of("west") + near);
                Assert.InRange(seen.East, Of("east") - near, Of("east") + near);
                Assert.InRange(seen.South, Of("south") - near, Of("south") + near);
                Assert.InRange(seen.North, Of("north") - near, Of("north") + near);
            }
        }

        [Fact]
        public void EndsARayThatPassesOverTheGroundAtTheHorizon()
        {
            var seen = LandingViewGrid.Seen(Look(60_000, 2_000))!.Value;
            var horizon = Math.Sqrt(2 * Mun * 2_000);
            Assert.InRange(seen.East + 60_000, 0.9 * horizon, 1.001 * horizon);
        }

        [Fact]
        public void TakesInTheGroundTheCircleReachesOverALowerFloor()
        {
            var level = LandingViewGrid.Seen(Look(4_000, 2_000))!.Value;
            var valley = LandingViewGrid.Seen(Look(4_000, 2_000, lowest: -500))!.Value;
            Assert.True(valley.East > level.East);
            Assert.True(valley.West <= level.West);
        }

        [Fact]
        public void SeesNothingFromBelowTheGround()
        {
            Assert.Null(LandingViewGrid.Seen(Look(500, -10)));
        }

        [Theory]
        [InlineData(0, 50)]
        [InlineData(300, 800)]
        [InlineData(9_000, 2_500)]
        [InlineData(40_000, 6_000)]
        public void TheGridHoldsTheWholeCircleWithRoomToSpare(double distance, double height)
        {
            var seen = LandingViewGrid.Seen(Look(distance, height, bearing: 37))!.Value;
            Assert.True(LandingViewGrid.Cover(seen).Holds(seen, 1.1));
        }

        [Fact]
        public void IsWantedWhereTheSitesGridMissesPartOfTheCircle()
        {
            var seen = LandingViewGrid.Seen(Look(12_000, 3_000))!.Value;
            Assert.True(LandingViewGrid.Wanted(false, LandingViewGrid.Patch.Square(0, 0, seen.East * 0.9), seen));
        }

        [Fact]
        public void IsNotWantedLowOverTheSiteWhereItsOwnPointsAreClose()
        {
            var seen = LandingViewGrid.Seen(Look(5, 40))!.Value;
            Assert.False(LandingViewGrid.Wanted(false, SiteGrid(5, 40), seen));
        }

        [Fact]
        public void DoesNotComeAndGoAboutOneSpacing()
        {
            var seen = LandingViewGrid.Patch.Square(0, 0, 1_000);
            var half = LandingViewGrid.Cover(seen).HalfExtent;
            var between = LandingViewGrid.Patch.Square(0, 0, half * 1.35);
            Assert.False(LandingViewGrid.Wanted(false, between, seen));
            Assert.True(LandingViewGrid.Wanted(true, between, seen));
            Assert.True(LandingViewGrid.Wanted(false, LandingViewGrid.Patch.Square(0, 0, half * 1.6), seen));
            Assert.False(LandingViewGrid.Wanted(true, LandingViewGrid.Patch.Square(0, 0, half * 1.1), seen));
        }

        [Fact]
        public void IsTakenAgainOnlyOnceTheCircleHasMovedOrChangedSize()
        {
            var seen = LandingViewGrid.Patch.Square(500, 0, 1_000);
            var held = LandingViewGrid.Cover(seen);
            var cell = LandingSiteGrid.CellMeters(held.HalfExtent);
            Assert.True(LandingViewGrid.NeedsRefresh(null, 0, seen));
            Assert.False(LandingViewGrid.NeedsRefresh(held, 3_600, seen));
            var moved = LandingViewGrid.Patch.Square(500 + 1.2 * cell, 0, 1_000);
            Assert.False(LandingViewGrid.NeedsRefresh(held, 0.5, moved));
            Assert.True(LandingViewGrid.NeedsRefresh(held, 1.0, moved));
            Assert.True(LandingViewGrid.NeedsRefresh(held, 1.0, LandingViewGrid.Patch.Square(500, 0, 850)));
            var left = LandingViewGrid.Patch.Square(1_000, 0, 1_000);
            Assert.False(LandingViewGrid.NeedsRefresh(held, 0.2, left));
            Assert.True(LandingViewGrid.NeedsRefresh(held, 0.3, left));
        }

        private sealed class Flight
        {
            public readonly LandingViewSampler Sampler = new LandingViewSampler();
            public readonly object Body = new object();
            public double Now = 1_000;
            public int Reads;
            private readonly object _craft = new object();

            /// <summary>One sample, then the frames until the next.</summary>
            public LandingHeldGrid.Grid? Step(
                double distance, double height, object? craft = null, int frames = 1, double longitude = 10)
            {
                Now += 0.05;
                var grid = Sampler.Sample(
                    craft ?? _craft, Body, Now, 0, longitude, Look(distance, height),
                    LandingViewGrid.Patch.Square(0, 0, LandingSiteGrid.HalfExtentMeters(distance, height)),
                    (latitude, lon) => lon * 1_000 + 0.123, out _);
                Reads = 0;
                for (var i = 0; i < frames; i++)
                {
                    Reads += Sampler.Frame();
                }
                return grid;
            }

            public LandingHeldGrid.Grid Whole(double distance, double height)
            {
                for (var i = 0; i < 100; i++)
                {
                    if (Step(distance, height) is { } grid) return grid;
                }
                throw new InvalidOperationException("never whole");
            }
        }

        [Fact]
        public void ReadsAFewRowsAFrameAndSaysWhereTheGridLies()
        {
            var flight = new Flight();
            Assert.Null(flight.Step(12_000, 3_000));
            Assert.Equal(LandingHeldGrid.MaxRowsPerFrame * LandingSiteGrid.Size, flight.Reads);
            var grid = flight.Whole(12_000, 3_000);

            Assert.Equal(LandingSiteGrid.Size * LandingSiteGrid.Size, grid.Heights.Length);
            Assert.All(grid.Heights, h => Assert.Equal(Math.Round(h, 1), h));
            // Heights here rise with longitude alone, so the four points about the middle average to the middle's own.
            const int half = LandingSiteGrid.Size / 2;
            double At(int row, int column) => grid.Heights[row * LandingSiteGrid.Size + column];
            var middle = (At(half - 1, half - 1) + At(half - 1, half) + At(half, half - 1) + At(half, half)) / 4;
            Assert.Equal(grid.Longitude * 1_000, middle, 0);
            Assert.Equal(0, grid.Latitude, 6);
        }

        [Fact]
        public void NoSampleAndNoFrameReadsMoreThanAFewRows()
        {
            var flight = new Flight();
            var read = 0;
            for (var i = 0; i < 5; i++)
            {
                flight.Now += 0.95;
                flight.Step(12_000, 3_000, frames: 0);
                for (var frame = 0; frame < 60; frame++)
                {
                    var reads = flight.Sampler.Frame();
                    Assert.InRange(reads, 0, 6 * LandingSiteGrid.Size);
                    read += reads;
                }
            }
            Assert.Equal(LandingSiteGrid.Size * LandingSiteGrid.Size, read);
        }

        [Fact]
        public void IsWholeForTheSampleAfterTheOneItStartedAtAndNotBefore()
        {
            var flight = new Flight();
            var frames = LandingSiteGrid.Size / LandingHeldGrid.MaxRowsPerFrame;
            Assert.Null(flight.Step(12_000, 3_000, frames: frames - 1));
            Assert.Null(flight.Step(12_000, 3_000, frames: 1));
            Assert.NotNull(flight.Step(12_000, 3_000));
        }

        [Fact]
        public void AGridIsSentWithThePlaceItWasReadForAfterTheSiteMoves()
        {
            var flight = new Flight();
            var first = flight.Whole(12_000, 3_000);

            var moved = flight.Step(12_000, 3_000, frames: 0, longitude: 40)!;

            Assert.Equal(first.Longitude, moved.Longitude);
            Assert.Equal(first.Heights, moved.Heights);
        }

        [Fact]
        public void ReadsNothingMoreForACircleThatStaysPut()
        {
            var flight = new Flight();
            flight.Whole(12_000, 3_000);
            for (var i = 0; i < 100; i++)
            {
                Assert.NotNull(flight.Step(12_000, 3_000));
                Assert.Equal(0, flight.Reads);
            }
        }

        [Fact]
        public void DropsAnotherCraftsGrid()
        {
            var flight = new Flight();
            flight.Whole(12_000, 3_000);
            Assert.Null(flight.Step(12_000, 3_000, craft: "another"));
        }

        [Fact]
        public void DropsTheGridOfACraftLoadedAgain()
        {
            var flight = new Flight();
            var before = Guid.NewGuid();
            var after = new Guid(before.ToByteArray());
            flight.Step(12_000, 3_000, craft: before, frames: 24);
            Assert.Null(flight.Step(12_000, 3_000, craft: after));
        }

        [Fact]
        public void ForgetsAGridFromBeforeAGapInTheSamples()
        {
            var flight = new Flight();
            flight.Whole(12_000, 3_000);
            flight.Now += LandingViewSampler.MaxGapSeconds + 1;
            Assert.Null(flight.Step(12_000, 3_000));
        }

        [Fact]
        public void SendsNoneWhereTheSitesGridServes()
        {
            var flight = new Flight();
            Assert.Null(flight.Step(5, 40));
            Assert.Equal(0, flight.Reads);
        }

        [Theory]
        [InlineData(0, 20)]
        [InlineData(60, 179.99)]
        [InlineData(-60, 20)]
        [InlineData(80, -179.99)]
        [InlineData(-80, 20)]
        public void AHeldGridIsPlacedFromASiteThatHasMovedWhereItWasRead(double latitude, double longitude)
        {
            const double radius = 200_000;
            var held = new LandingHeldGrid();
            held.For(new object(), new object());
            var square = LandingViewGrid.Patch.Square(0, 0, 500);
            held.Begin(square, latitude, longitude, radius, 0,
                LandingViewGrid.Sweep(square, latitude, longitude, radius, (_, __) => 0));
            for (var i = 0; i < LandingSiteGrid.Size && held.Reading; i++)
            {
                held.Frame();
            }

            var (siteLatitude, siteLongitude) = LandingTerrain.Offset(radius, latitude, longitude, 900, -700);
            var moved = held.From(siteLatitude, siteLongitude, radius)!.Value;
            var (la, lo) = LandingTerrain.Offset(
                radius, siteLatitude, siteLongitude, moved.MiddleEast, moved.MiddleNorth);

            Assert.InRange(LandingGroundTrack.DistanceMeters(latitude, longitude, la, lo, radius), 0, 0.1);
        }
    }
}
