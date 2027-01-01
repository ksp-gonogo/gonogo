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

            public LandingViewSampler.Grid? Step(
                double distance, double height, object? craft = null, bool siteReading = false, double? half = null)
            {
                Now += 0.05;
                var grid = Sampler.Sample(
                    craft ?? "craft", Body, Now, 0, 10, Look(distance, height),
                    half ?? LandingSiteGrid.HalfExtentMeters(distance, height), siteReading,
                    (latitude, longitude) => longitude * 1_000 + 0.123, out Reads);
                return grid;
            }

            public LandingViewSampler.Grid Whole(double distance, double height)
            {
                for (var i = 0; i < 100; i++)
                {
                    if (Step(distance, height) is { } grid) return grid;
                }
                throw new InvalidOperationException("never whole");
            }
        }

        [Fact]
        public void ReadsAFewRowsASampleAndSaysWhereTheGridLies()
        {
            var flight = new Flight();
            Assert.Null(flight.Step(12_000, 3_000));
            Assert.InRange(flight.Reads, 1, LandingSiteGrid.Size * LandingSiteGrid.Size / 2);
            var grid = flight.Whole(12_000, 3_000);

            Assert.Equal(LandingSiteGrid.Size * LandingSiteGrid.Size, grid.Heights.Length);
            Assert.All(grid.Heights, h => Assert.Equal(Math.Round(h, 1), h));
            // Heights here rise with longitude alone, so the middle of a row is the middle's own.
            var middle = (grid.Heights[11] + grid.Heights[12]) / 2;
            Assert.Equal(grid.Longitude * 1_000, middle, 0);
            Assert.Equal(0, grid.Latitude, 6);
        }

        [Fact]
        public void LeavesTheSamplesTheSitesGridReadsOnToIt()
        {
            var flight = new Flight();
            flight.Step(12_000, 3_000, siteReading: true);
            Assert.Equal(0, flight.Reads);
            flight.Step(12_000, 3_000);
            Assert.True(flight.Reads > 0);
        }

        [Fact]
        public void DoesNotWaitForTheSitesGridForEver()
        {
            var flight = new Flight();
            var read = 0;
            for (var i = 0; i < 40; i++)
            {
                flight.Step(12_000, 3_000, siteReading: true);
                read += flight.Reads;
            }
            Assert.True(read > 0);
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
        public void SendsNoneWhereTheSitesGridServes()
        {
            var flight = new Flight();
            Assert.Null(flight.Step(5, 40));
            Assert.Equal(0, flight.Reads);
        }
    }
}
