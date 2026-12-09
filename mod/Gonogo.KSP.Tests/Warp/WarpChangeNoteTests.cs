using Xunit;

namespace Gonogo.KSP.Tests.Warp
{
    /// <summary>A warp change this mod issues is logged with what asked for it.</summary>
    public class WarpChangeNoteTests
    {
        [Fact]
        public void AnAlarmStopNamesEveryAlarmThatFiredAndTheRungItStoppedFrom()
        {
            Assert.Equal(
                "warp stopped from rung 5: alarm a1, a2 fired",
                WarpChangeNote.AlarmStop(new[] { "a1", "a2" }, 5));
        }

        [Fact]
        public void AnAlarmStopWithNoFiredAlarmNamesTheStepDown()
        {
            Assert.Equal(
                "warp stopped from rung 4: an alarm's step-down",
                WarpChangeNote.AlarmStop(new string[0], 4));
        }

        [Fact]
        public void AnAlarmSlowdownNamesTheRungsAndTheRateTheLeadInstantAllows()
        {
            Assert.Equal(
                "warp slowed from rung 6 to rung 3: an alarm's lead instant allows at most 50x",
                WarpChangeNote.AlarmSlowdown(50, 6, 3));
        }

        [Fact]
        public void ACommandChangeNamesTheCommandAndTheRungItAskedFor()
        {
            Assert.Equal(
                "warp set to rung 2 by command time.setWarpIndex",
                WarpChangeNote.Command("time.setWarpIndex", 2));
        }
    }
}
