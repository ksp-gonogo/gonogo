using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class TerrainSiteSurveysTests
    {
        private double _now;
        private int _reads;
        private readonly TerrainSiteSurveys _surveys;

        public TerrainSiteSurveysTests()
        {
            var body = new SiteBody(
                600_000,
                true,
                (lat, lon) => { _reads++; return 100 + lat * 1000; },
                (lat, lon) => "Grasslands");
            _surveys = new TerrainSiteSurveys(name => name == "Kerbin" ? body : null, () => _now);
        }

        private static TerrainSiteRequest At(double latitude, string asker = "a") => new TerrainSiteRequest
        {
            Asker = asker,
            Body = "Kerbin",
            Latitude = latitude,
            Longitude = 20,
            FromLatitude = latitude,
            FromLongitude = 19.9,
            HeightAboveTerrain = 3_000,
            VerticalSpeed = -50,
            SurfaceSpeed = 120,
        };

        /// <summary>Asks a slice apart until the answer is in, and gives it with the number of asks it took.</summary>
        private (TerrainSite Site, int Asks) Until(TerrainSiteRequest args)
        {
            for (var asks = 1; asks < 100; asks++)
            {
                var site = _surveys.Handle(args).Payload!;
                if (site.Ready) return (site, asks);
                _now += TerrainSiteSurveys.SliceSeconds;
            }
            throw new InvalidOperationException("never answered");
        }

        [Fact]
        public void ReadsTheGroundInSlicesAndAnswersForThePointAskedFor()
        {
            var most = 0;
            var before = 0;
            TerrainSite? site = null;
            for (var i = 0; i < 100 && site?.Ready != true; i++)
            {
                site = _surveys.Handle(At(1)).Payload!;
                most = Math.Max(most, _reads - before);
                before = _reads;
                _now += TerrainSiteSurveys.SliceSeconds;
            }

            Assert.True(site!.Ready);
            Assert.True(most <= 200, $"{most} reads in one call");
            Assert.Equal(1, site.Latitude);
            Assert.Equal(20, site.Longitude);
            Assert.Equal(1100, site.TerrainElevation);
            Assert.Equal("Grasslands", site.Biome);
            Assert.True(site.SlopeAngle > 0);
            Assert.Equal(LandingSiteGrid.Size * LandingSiteGrid.Size, site.SiteHeights!.Length);
            Assert.Equal(LandingSiteGrid.Size, site.SiteHeightsSize);
            Assert.Equal(site.GroundTrackDistances!.Length, site.GroundTrackElevations!.Length);
        }

        [Fact]
        public void GivesTheGroundInTheCircleOfViewWhereTheSquareAboutTheSiteHoldsItCoarsely()
        {
            var site = Until(At(1)).Site;
            Assert.Equal(LandingSiteGrid.Size * LandingSiteGrid.Size, site.ViewHeights!.Length);
            Assert.Equal(LandingSiteGrid.Size, site.ViewHeightsSize);
            Assert.True(site.ViewHeightsExtentMeters < site.SiteHeightsExtentMeters);
            Assert.InRange(site.ViewHeightsLatitude!.Value, 0.99, 1.01);
            Assert.InRange(site.ViewHeightsLongitude!.Value, 19.9, 20.1);
        }

        [Fact]
        public void GivesNoSecondSquareLowOverTheSite()
        {
            var low = At(1);
            low.FromLongitude = 20;
            low.HeightAboveTerrain = 20;
            low.SurfaceSpeed = 2;
            var site = Until(low).Site;
            Assert.NotNull(site.SiteHeights);
            Assert.Null(site.ViewHeights);
            Assert.Null(site.ViewHeightsSize);
        }

        [Fact]
        public void ReadsNothingForASecondCallInTheSameSlice()
        {
            _surveys.Handle(At(1));
            var after = _reads;
            _surveys.Handle(At(1, "b"));
            Assert.Equal(after, _reads);
        }

        [Fact]
        public void SharesOneSweepBetweenScreensAskingAboutTheSamePlace()
        {
            Until(At(1));
            var after = _reads;
            var site = _surveys.Handle(At(1.000001, "b")).Payload!;
            Assert.True(site.Ready);
            Assert.Equal(after, _reads);
        }

        [Fact]
        public void SurveysOnlyTheNewestPlaceAScreenIsWaitingFor()
        {
            _surveys.Handle(At(1));
            _surveys.Handle(At(2, "b"));
            _surveys.Handle(At(3, "b"));
            Until(At(3, "b"));
            Assert.False(_surveys.Handle(At(2, "c")).Payload!.Ready);
        }

        [Fact]
        public void RefusesABodyItDoesNotHave()
        {
            var result = _surveys.Handle(new TerrainSiteRequest { Body = "Nowhere" });
            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
        }
    }
}
