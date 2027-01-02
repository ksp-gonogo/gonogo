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
    /// compiled into this project. The skyline's own rules are run in LandingSkylineTests.</para>
    /// </summary>
    public class LandingTerrainCacheIsPerCraftTests
    {
        private static readonly string Source = CurrencyDelaySourceText.ReadRelative("KspHost.cs");

        [Theory]
        [InlineData("private static void SampleSiteGrid(", "siteGrid", "siteGridHeights = null;")]
        public void a_cache_or_a_sweep_from_another_craft_or_body_is_dropped(string method, string prefix, string drop)
        {
            var body = CurrencyDelaySourceText.MethodBody(Source, method);

            Assert.Contains("if (vessel.id != " + prefix + "Vessel || !ReferenceEquals(body, " + prefix + "Body))", body, StringComparison.Ordinal);
            Assert.Contains(drop, body, StringComparison.Ordinal);
            Assert.Contains(
                "if (" + prefix + "Sweep != null && (vessel.id != " + prefix + "SweepVessel || !ReferenceEquals(body, " + prefix + "SweepBody)))",
                body,
                StringComparison.Ordinal);
            Assert.Contains(prefix + "Sweep = null;", body, StringComparison.Ordinal);

            // A sweep is started for the craft and body in hand, and the cache takes both from the sweep it finished.
            Assert.Contains(prefix + "SweepVessel = vessel.id;", body, StringComparison.Ordinal);
            Assert.Contains(prefix + "SweepBody = body;", body, StringComparison.Ordinal);
            Assert.Contains(prefix + "Vessel = " + prefix + "SweepVessel;", body, StringComparison.Ordinal);
            Assert.Contains(prefix + "Body = " + prefix + "SweepBody;", body, StringComparison.Ordinal);
        }

        [Theory]
        [InlineData("private static void SampleSiteGrid(", "siteGridSweep.Heights is { } heights", "siteGridHeights = heights;")]
        public void only_a_finished_sweep_is_sent(string method, string finished, string published)
        {
            var body = CurrencyDelaySourceText.MethodBody(Source, method);

            var gate = body.IndexOf(finished, StringComparison.Ordinal);
            Assert.True(gate >= 0 && body.IndexOf(published, StringComparison.Ordinal) > gate, "a sweep's values must be sent only once it has finished");
        }

        [Fact]
        public void the_view_grid_is_read_over_frames_and_dropped_when_the_vessel_is_loaded_again()
        {
            var sample = CurrencyDelaySourceText.MethodBody(Source, "private static void SampleViewGrid(");
            // A load gives the same id to a new vessel object, so the object is what marks the craft.
            Assert.DoesNotContain("vessel.id", sample, StringComparison.Ordinal);
            Assert.DoesNotContain("landingView.Frame(", sample, StringComparison.Ordinal);

            var frame = CurrencyDelaySourceText.MethodBody(Source, "internal static void ReadLandingViewOn(");
            Assert.Contains("landingView.Frame(", frame, StringComparison.Ordinal);
            Assert.Contains("KspHost.ReadLandingViewOn();", CurrencyDelaySourceText.ReadRelative("GonogoAddon.cs"), StringComparison.Ordinal);
        }

        [Fact]
        public void the_site_grid_and_every_site_figure_are_read_in_the_sample_and_never_between_samples()
        {
            var frame = CurrencyDelaySourceText.MethodBody(Source, "internal static void ReadLandingSkylineOn(");
            Assert.Contains("landingSkyline.Frame(", frame, StringComparison.Ordinal);
            Assert.DoesNotContain("siteGrid", frame, StringComparison.Ordinal);
            Assert.DoesNotContain("result", frame, StringComparison.Ordinal);

            var grid = CurrencyDelaySourceText.MethodBody(Source, "private static void SampleSiteGrid(");
            Assert.Contains(
                "LandingSweepPacing.PerSample(LandingSiteGrid.Size, interval, LandingSiteGrid.MinRefreshSeconds)", grid, StringComparison.Ordinal);
            Assert.Equal(2, Source.Split(new[] { "siteGridSweep.Advance(", "siteGridSweep = new " }, StringSplitOptions.None).Length - 1);
        }
    }
}
