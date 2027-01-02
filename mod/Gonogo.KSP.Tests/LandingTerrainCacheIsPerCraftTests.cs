using System;
using Gonogo.KSP.Tests.CurrencyDelay;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The landing site grid is retaken at most once a second and sent again in between. A
    /// grid taken for one craft, or over one body, must never be sent for another.
    ///
    /// <para>Source text, not behaviour: the sample reads live PQS terrain and cannot be
    /// compiled into this project. The grids' own rules are run in LandingSiteSamplerTests and
    /// LandingViewGridTests, and the skyline's in LandingSkylineTests.</para>
    /// </summary>
    public class LandingTerrainCacheIsPerCraftTests
    {
        private static readonly string Source = CurrencyDelaySourceText.ReadRelative("KspHost.cs");

        [Theory]
        [InlineData("private static void SampleSiteGrid(", "landingGround.Site.Sample(")]
        [InlineData("private static void SampleViewGrid(", "landingGround.View.Sample(")]
        public void a_sample_reads_no_grid_itself_and_marks_the_craft_by_its_vessel_object(string method, string sampled)
        {
            var sample = CurrencyDelaySourceText.MethodBody(Source, method);

            Assert.Contains(sampled, sample, StringComparison.Ordinal);
            // A load gives the same id to a new vessel object, so the object is what marks the craft.
            Assert.DoesNotContain("vessel.id", sample, StringComparison.Ordinal);
            Assert.DoesNotContain(".Frame(", sample, StringComparison.Ordinal);
            Assert.DoesNotContain("Advance(", sample, StringComparison.Ordinal);
        }

        [Fact]
        public void the_grids_are_read_one_share_a_frame()
        {
            var frame = CurrencyDelaySourceText.MethodBody(Source, "internal static void ReadLandingGroundOn(");

            Assert.Contains("landingGround.Frame()", frame, StringComparison.Ordinal);
            Assert.Equal(1, Count(Source, "landingGround.Frame("));
            Assert.Equal(1, Count(CurrencyDelaySourceText.ReadRelative("GonogoAddon.cs"), "KspHost.ReadLandingGroundOn();"));
        }

        [Fact]
        public void the_site_grid_is_sent_with_the_place_it_was_read_for()
        {
            var sample = CurrencyDelaySourceText.MethodBody(Source, "private static void SampleSiteGrid(");

            Assert.Contains("result[\"siteHeightsLatitude\"] = grid.Latitude;", sample, StringComparison.Ordinal);
            Assert.Contains("result[\"siteHeightsLongitude\"] = grid.Longitude;", sample, StringComparison.Ordinal);
        }

        [Fact]
        public void the_skyline_is_read_on_between_samples_and_touches_nothing_else()
        {
            var frame = CurrencyDelaySourceText.MethodBody(Source, "internal static void ReadLandingSkylineOn(");

            Assert.Contains("landingSkyline.Frame(", frame, StringComparison.Ordinal);
            Assert.DoesNotContain("landingGround", frame, StringComparison.Ordinal);
            Assert.DoesNotContain("result", frame, StringComparison.Ordinal);
        }

        private static int Count(string text, string what) =>
            text.Split(new[] { what }, StringSplitOptions.None).Length - 1;
    }
}
