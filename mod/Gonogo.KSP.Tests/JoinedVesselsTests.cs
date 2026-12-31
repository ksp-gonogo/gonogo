using System;
using Gonogo.KSP.Tests.CurrencyDelay;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>A vessel that docked, or a kerbal who boarded, is handed to the contact look with the vessel it joined.</summary>
    public class JoinedVesselsTests
    {
        [Fact]
        public void EachIsHandedOverOnce()
        {
            JoinedVessels.Take();
            JoinedVessels.Note("tug", "station");

            Assert.Equal("station", JoinedVessels.Take()["tug"]);
            Assert.Empty(JoinedVessels.Take());
        }

        /// <summary>The handlers need a live scene, so this reads their source.</summary>
        [Fact]
        public void DockingAndBoardingAreBothNotedAndTheLookHandsThemOver()
        {
            var flight = CurrencyDelaySourceText.ReadRelative("FlightUplink.cs");
            var look = CurrencyDelaySourceText.ReadRelative("ContactPlanUplink.cs");

            Assert.Contains("JoinedVessels.Note(vessel.id.ToString(), joined.VesselId);", flight, StringComparison.Ordinal);
            Assert.Contains("JoinedVessels.Note(vessel.id.ToString(), boarded.id.ToString());", flight, StringComparison.Ordinal);
            Assert.Contains("Joined = JoinedVessels.Take(),", look, StringComparison.Ordinal);
        }
    }
}
