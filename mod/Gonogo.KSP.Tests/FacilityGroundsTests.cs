using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Gonogo.KSP.Career;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The grounds an upgrade is refused for are the ones the game's own upgrade
    /// menu sweeps, read out of the installed build's IL on both sides. Sweeping
    /// one level higher reaches the whole space centre, so a craft on the pad is
    /// then reported as standing on every building.
    /// </summary>
    public class FacilityGroundsTests
    {
        [Fact]
        public void TheGroundsSweptAreTheOnesTheUpgradeMenuSweeps()
        {
            var stock = IlSteps.Of(typeof(SpaceCenterBuilding).GetMethod(
                "WarnOfObstructingVessels", BindingFlags.NonPublic | BindingFlags.Instance)!).ToList();
            var sweep = stock.IndexOf("call KSPUtil.FindTagsInChildren");
            Assert.True(sweep >= 2, "the upgrade menu no longer sweeps tags");

            var ours = IlSteps.Of(typeof(FacilityGrounds).GetMethod(
                nameof(FacilityGrounds.Root), BindingFlags.Public | BindingFlags.Static)!).ToList();

            Assert.Equal(Members(stock.GetRange(sweep - 2, 2)), Members(ours));
        }

        private static List<string> Members(IEnumerable<string> steps) =>
            steps.Select(s => s.Substring(s.IndexOf(' ') + 1)).ToList();
    }
}
