using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class LandingSiteSamplerTests
    {
        private const double Radius = 600_000.0;
        private const int Points = LandingSiteGrid.Size * LandingSiteGrid.Size;
        private const int FramesPerGrid = LandingSiteGrid.Size / LandingHeldGrid.MaxRowsPerFrame;

        /// <summary>Hills on both axes, so a height tells its own place.</summary>
        private static double Ground(double latitude, double longitude) =>
            1_000 * Math.Sin(latitude * 40) + 700 * Math.Cos(longitude * 55);

        /// <summary>The grid a single pass over a site gives.</summary>
        private static double[] AtOnce(double latitude, double longitude, double halfExtent)
        {
            var heights = new double[Points];
            for (var i = 0; i < Points; i++)
            {
                var (east, north) = LandingSiteGrid.Offset(i / LandingSiteGrid.Size, i % LandingSiteGrid.Size, halfExtent);
                var (la, lo) = LandingTerrain.Offset(Radius, latitude, longitude, east, north);
                heights[i] = Ground(la, lo);
            }
            return heights;
        }

        private sealed class Descent
        {
            public readonly LandingGroundSampler Sampler = new LandingGroundSampler();
            public object Craft = new object();
            public object Body = new object();
            public double Now = 1_000;
            public double Latitude = 2;
            public double Longitude = 10;
            public double HalfExtent = 400;
            public int TerrainReads;

            public LandingHeldGrid.Grid? Sample(double seconds = 1.0)
            {
                Now += seconds;
                var before = TerrainReads;
                var grid = Sampler.Site.Sample(Craft, Body, Now, Latitude, Longitude, HalfExtent, Radius, Read, out _);
                Assert.Equal(before, TerrainReads);
                return grid;
            }

            public int Frames(int count)
            {
                var most = 0;
                for (var i = 0; i < count; i++)
                {
                    var before = TerrainReads;
                    var said = Sampler.Frame();
                    Assert.Equal(TerrainReads - before, said);
                    most = Math.Max(most, said);
                }
                return most;
            }

            public double Read(double latitude, double longitude)
            {
                TerrainReads++;
                return Ground(latitude, longitude);
            }
        }

        [Fact]
        public void NoFrameReadsMoreThanTheCapAndTheSampleReadsNothing()
        {
            var descent = new Descent();
            for (var sample = 0; sample < 5; sample++)
            {
                descent.Sample();
                Assert.InRange(descent.Frames(50), 1, LandingHeldGrid.MaxRowsPerFrame * LandingSiteGrid.Size);
            }
            Assert.Equal(5 * Points, descent.TerrainReads);
        }

        [Fact]
        public void TheFirstGridIsSentOnlyOnceEveryRowIsIn()
        {
            var descent = new Descent();
            Assert.Null(descent.Sample());
            descent.Frames(FramesPerGrid - 1);
            Assert.Null(descent.Sample());
            descent.Frames(1);
            Assert.Equal(AtOnce(2, 10, 400), descent.Sample()!.Heights);
        }

        [Fact]
        public void AGridReadWhileTheSiteMovesIsWholeAndSaysThePlaceItWasReadFor()
        {
            var descent = new Descent();
            var sent = new List<LandingHeldGrid.Grid>();
            for (var sample = 0; sample < 200; sample++)
            {
                descent.Latitude += 0.0004;
                descent.Longitude -= 0.0007;
                descent.HalfExtent *= 0.995;
                // Fewer frames than a grid takes, so every grid is read across samples.
                if (descent.Sample(0.1) is { } grid)
                {
                    sent.Add(grid);
                }
                descent.Frames(2);
            }

            Assert.True(sent.Distinct().Count() > 20);
            Assert.All(sent.Distinct(), grid =>
                Assert.Equal(AtOnce(grid.Latitude, grid.Longitude, grid.ExtentMeters / 2), grid.Heights));
        }

        [Fact]
        public void TheLastWholeGridIsSentUntilTheNextIsWhole()
        {
            var descent = new Descent();
            descent.Sample();
            descent.Frames(FramesPerGrid);
            var first = descent.Sample();
            descent.Frames(FramesPerGrid - 1);
            descent.Latitude += 0.001;

            Assert.Same(first, descent.Sample());
            Assert.Equal(2, first!.Latitude);
            descent.Frames(1);
            Assert.NotSame(first, descent.Sample());
        }

        [Fact]
        public void AnotherCraftOrBodyOrTheSameCraftLoadedAgainIsNeverSentTheGridHeld()
        {
            foreach (var change in new Action<Descent>[]
            {
                d => d.Craft = new object(),
                d => d.Body = new object(),
            })
            {
                var descent = new Descent();
                descent.Sample();
                descent.Frames(FramesPerGrid);
                Assert.NotNull(descent.Sample());
                descent.Frames(2);
                change(descent);
                descent.Latitude = -40;

                Assert.Null(descent.Sample());
                descent.Frames(FramesPerGrid);
                Assert.Equal(-40, descent.Sample()!.Latitude);
            }
        }

        [Fact]
        public void AGridTheSiteHasLeftIsNotSent()
        {
            var descent = new Descent();
            descent.Sample();
            descent.Frames(FramesPerGrid);
            Assert.NotNull(descent.Sample());
            descent.Longitude += 30;
            Assert.Null(descent.Sample());
        }

        [Fact]
        public void AGridLastsAcrossTheFiveSecondsBetweenSamplesNobodyReads()
        {
            var descent = new Descent();
            descent.Sample();
            descent.Frames(FramesPerGrid);
            Assert.NotNull(descent.Sample(ChannelEngine.WarmIntervalUt + 0.2));
        }

        [Fact]
        public void TheTwoGridsShareOneFramesCapAndNeitherKeepsTheOtherWaiting()
        {
            var descent = new Descent();
            var look = new LandingViewGrid.Look(12_000, 90, 3_000, 3_000, 0, 0, Radius);
            LandingHeldGrid.Grid? view = null;
            var sites = 0;
            LandingHeldGrid.Grid? last = null;
            // A slow game: two frames between samples, and the site moving enough to retake its grid each time it may.
            for (var sample = 0; sample < 60; sample++)
            {
                descent.Latitude += 0.2;
                descent.HalfExtent = 15_000;
                var site = descent.Sample(0.3);
                if (site != null && !ReferenceEquals(site, last))
                {
                    sites++;
                    last = site;
                }
                view ??= descent.Sampler.View.Sample(
                    descent.Craft, descent.Body, descent.Now, descent.Latitude, descent.Longitude, look,
                    descent.Sampler.Site.From(descent.Latitude, descent.Longitude, Radius)
                        ?? LandingViewGrid.Patch.Square(0, 0, descent.HalfExtent),
                    descent.Read, out _);
                Assert.InRange(descent.Frames(2), 0, LandingHeldGrid.MaxRowsPerFrame * LandingSiteGrid.Size);
            }
            Assert.NotNull(view);
            Assert.True(sites > 5, "site grids sent: " + sites);
        }

        [Fact]
        public void TerrainThatCannotBeReadDropsThatGridAndKeepsTheLast()
        {
            var descent = new Descent();
            descent.Sample();
            descent.Frames(FramesPerGrid);
            var held = descent.Sampler.Site.Sample(
                descent.Craft, descent.Body, descent.Now + 2, descent.Latitude, descent.Longitude, descent.HalfExtent, Radius,
                (_, __) => throw new InvalidOperationException("no terrain"), out var reads);

            Assert.NotNull(held);
            Assert.Equal(Points, reads);
            Assert.Throws<InvalidOperationException>(() => descent.Sampler.Frame());
            Assert.Equal(0, descent.Sampler.Frame());
            Assert.Same(held, descent.Sample(3));
        }
    }
}
