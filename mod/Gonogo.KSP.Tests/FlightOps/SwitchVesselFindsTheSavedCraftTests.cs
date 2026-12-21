using System;
using System.Collections.Generic;
using System.Linq;
using Gonogo.KSP.Tests.CurrencyDelay;
using Xunit;

namespace Gonogo.KSP.Tests.FlightOps
{
    /// <summary>
    /// A save drops destroyed craft, so a craft's place in the live vessel list is
    /// not its place in the game that gets loaded. <c>ksp.switchVessel</c> has to
    /// load by the latter. The actuator needs a live game, so its use of the lookup
    /// is read off the source.
    /// </summary>
    public class SwitchVesselFindsTheSavedCraftTests
    {
        private static readonly Guid Wreck = Guid.NewGuid();
        private static readonly Guid Target = Guid.NewGuid();
        private static readonly Guid Next = Guid.NewGuid();

        [Fact]
        public void ADestroyedCraftAheadOfTheTargetDoesNotShiftWhichCraftIsLoaded()
        {
            var live = new List<Guid> { Wreck, Target, Next };
            var saved = live.Where(id => id != Wreck).ToList();

            var index = SavedVesselIndex.Of(saved, Target);

            Assert.Equal(Target, saved[index]);
        }

        [Fact]
        public void ACraftTheSaveDoesNotHoldHasNoIndex() =>
            Assert.Equal(-1, SavedVesselIndex.Of(new[] { Next }, Target));

        private static string SwitchVesselBody() =>
            CurrencyDelaySourceText.MethodBody(
                CurrencyDelaySourceText.ReadRelative("KspFlightOpsActuator.cs"),
                "public CommandResult SwitchVessel(string vesselId)");

        [Fact]
        public void NeitherPathLoadsByAPlaceInTheLiveVesselList() =>
            Assert.DoesNotContain("Vessels.IndexOf", SwitchVesselBody());

        [Fact]
        public void TheFlightReloadIsAimedByTheStateItLoads()
        {
            var body = SwitchVesselBody();
            var switched = body.IndexOf("FlightGlobals.SetActiveVessel(found)", StringComparison.Ordinal);
            var aimed = body.IndexOf("FlightDriver.FocusVesselAfterLoad = index;", StringComparison.Ordinal);

            Assert.True(switched >= 0 && aimed > switched, "the game's own index must be replaced after the switch queues its reload");
            Assert.Contains("SavedIndexOf(FlightDriver.FlightStateCache, found)", body);
        }
    }
}
