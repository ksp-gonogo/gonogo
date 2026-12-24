using System;
using System.Collections.Generic;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>When a craft that is not the flown one is next read, and what its controls may say.</summary>
    public class CraftLaneReadsTests
    {
        private static readonly Guid One = new Guid("11111111-0000-0000-0000-000000000000");
        private static readonly Guid Another = new Guid("22222222-0000-0000-0000-000000000000");

        [Fact]
        public void EachCraftIsDueOnItsOwnClock()
        {
            var clock = new CraftReadClock();
            Assert.True(clock.Due(One, 100, 30));

            clock.Note(One, 100);

            Assert.False(clock.Due(One, 129, 30));
            Assert.True(clock.Due(One, 130, 30));
            Assert.True(clock.Due(Another, 101, 30));
        }

        [Fact]
        public void AReadingAheadOfTheClockIsFromAnAbandonedTimelineSoTheCraftIsDue()
        {
            var clock = new CraftReadClock();
            clock.Note(One, 500);

            Assert.True(clock.Due(One, 499, 30));
        }

        [Fact]
        public void ACraftThatIsGoneIsForgotten()
        {
            var clock = new CraftReadClock();
            clock.Note(One, 100);
            clock.Note(Another, 100);

            clock.KeepOnly(new HashSet<Guid> { Another });

            Assert.True(clock.Due(One, 101, 30));
            Assert.False(clock.Due(Another, 101, 30));
        }

        private static Dictionary<string, object?> Control() => new Dictionary<string, object?>
        {
            ["sas"] = true,
            ["sasAvailable"] = false,
            ["sasUnavailableReason"] = "no pilot",
            ["sasMode"] = "Prograde",
            ["sasModesAvailable"] = new List<object?>(),
            ["speedMode"] = "Orbit",
            ["precisionControl"] = true,
            ["throttle"] = 0.0,
        };

        [Fact]
        public void ALoadedCraftSaysNothingOfTheFlownCraftsNavballOrInput()
        {
            var control = CraftLaneControl.OfAnotherCraft(Control(), loaded: true);

            Assert.False(control.ContainsKey("speedMode"));
            Assert.False(control.ContainsKey("precisionControl"));
            Assert.Equal("Prograde", control["sasMode"]);
            Assert.Equal(true, control["sas"]);
            Assert.Equal(0.0, control["throttle"]);
        }

        [Fact]
        public void ACraftOnRailsKeepsItsAutopilotModeAndSaysNothingOfWhatItsPartsAllow()
        {
            var control = CraftLaneControl.OfAnotherCraft(Control(), loaded: false);

            Assert.False(control.ContainsKey("sasAvailable"));
            Assert.False(control.ContainsKey("sasUnavailableReason"));
            Assert.False(control.ContainsKey("sasModesAvailable"));
            Assert.Equal("Prograde", control["sasMode"]);
            Assert.Equal(true, control["sas"]);
        }
    }
}
