using System;
using Gonogo.KSP.Tests.CurrencyDelay;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The terrain ring reads the sea floor over an ocean, so the landing slope must be
    /// fitted through the call that raises it to the water's surface.
    ///
    /// <para>Source text, not behaviour: the sample reads live PQS terrain and cannot be
    /// compiled into this project.</para>
    /// </summary>
    public class LandingSlopeIsOfTheSurfaceTests
    {
        [Fact]
        public void the_landing_slope_is_told_whether_the_body_has_an_ocean()
        {
            var source = CurrencyDelaySourceText.ReadRelative("KspHost.cs");
            var body = CurrencyDelaySourceText.MethodBody(source, "private static void SampleTerrain(");

            Assert.Contains("LandingTerrain.FitSurface(samples, body.ocean)", body, StringComparison.Ordinal);
            Assert.DoesNotContain("LandingTerrain.FitPlane(", body, StringComparison.Ordinal);
        }
    }
}
