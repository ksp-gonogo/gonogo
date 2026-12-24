using System.Collections.Generic;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>What a saved part's engines can push with and how many it seats, where a loaded part would be asked.</summary>
    public class SavedPartStateRulesTests
    {
        private static SavedPartRules.SavedEngine Engine(bool ignited, bool flameout = false, double maxThrust = 60, bool settled = true) =>
            new SavedPartRules.SavedEngine(ignited, flameout, maxThrust, settled);

        private static double? Thrust(params SavedPartRules.SavedEngine[] engines) =>
            SavedPartRules.AvailableThrust(new List<SavedPartRules.SavedEngine>(engines));

        [Fact]
        public void AvailableThrustIsTheSumOfTheEnginesLeftLit()
        {
            Assert.Equal(260.0, Thrust(Engine(true), Engine(true, maxThrust: 200), Engine(false, maxThrust: 1000)));
        }

        [Fact]
        public void ACraftWithNoEngineLitHasNoneWhateverItsEnginesCouldBe()
        {
            Assert.Equal(0.0, Thrust());
            Assert.Equal(0.0, Thrust(Engine(false, settled: false), Engine(true, flameout: true, settled: false)));
        }

        [Fact]
        public void ALitEngineWhoseThrustTheSaveDoesNotSettleLeavesTheSumUnknown()
        {
            Assert.Null(Thrust(Engine(true), Engine(true, settled: false)));
        }

        [Fact]
        public void APartThatDoesNotInflateSeatsWhatItsPrefabDoes()
        {
            Assert.Equal(3, SavedPartRules.SeatCapacity(prefabCapacity: 3, inflatedCapacity: 0, inflated: false));
        }

        [Fact]
        public void AnInflatablePartSeatsNobodyUntilItIsOpen()
        {
            Assert.Equal(0, SavedPartRules.SeatCapacity(prefabCapacity: 0, inflatedCapacity: 4, inflated: false));
            Assert.Equal(0, SavedPartRules.SeatCapacity(prefabCapacity: 4, inflatedCapacity: 4, inflated: false));
            Assert.Equal(4, SavedPartRules.SeatCapacity(prefabCapacity: 0, inflatedCapacity: 4, inflated: true));
        }
    }
}
