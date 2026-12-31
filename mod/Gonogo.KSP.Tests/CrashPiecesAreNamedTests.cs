using System;
using Gonogo.KSP.Tests.CurrencyDelay;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The crash uplink names a new vessel a broken piece only when a joint gave way or the
    /// part it hung from was destroyed, so a staged, released or undocked craft keeps its own
    /// crash report.
    ///
    /// <para>Source text, not behaviour: the uplink reads live KSP and cannot be compiled into
    /// this project. What a piece's death counts as is tested in <c>BrokenPiecesTests</c>.</para>
    /// </summary>
    public class CrashPiecesAreNamedTests
    {
        private static readonly string Source = CurrencyDelaySourceText.ReadRelative("CrashUplink.cs");

        [Theory]
        [InlineData("onPartWillDie", "OnPartWillDie")]
        [InlineData("onPartDie", "OnPartDie")]
        [InlineData("onJointBreak", "OnJointBreak")]
        [InlineData("onPartDeCouple", "OnPartDeCouple")]
        [InlineData("onPartDeCoupleNewVesselComplete", "OnPartDeCoupleNewVesselComplete")]
        public void the_events_that_tell_a_break_from_a_release_are_hooked(string gameEvent, string handler)
        {
            Assert.Contains("GameEvents." + gameEvent + ".Add(" + handler + ");", Source, StringComparison.Ordinal);
        }

        [Fact]
        public void only_a_torn_joint_or_a_dying_parent_makes_a_piece()
        {
            var decouple = CurrencyDelaySourceText.MethodBody(Source, "private void OnPartDeCouple(Part part)");
            Assert.Contains("part == _tornPart", decouple, StringComparison.Ordinal);
            Assert.Contains("_dyingParts.Contains(parent)", decouple, StringComparison.Ordinal);

            var made = CurrencyDelaySourceText.MethodBody(Source, "private void OnPartDeCoupleNewVesselComplete(Vessel from, Vessel made)");
            Assert.Contains("made.rootPart == _breakingPart", made, StringComparison.Ordinal);
            Assert.DoesNotContain("onVesselsUndocking", Source, StringComparison.Ordinal);
        }

        [Fact]
        public void every_death_is_judged_before_it_is_published()
        {
            var publish = CurrencyDelaySourceText.MethodBody(Source, "private void PublishDeaths(double nowUt)");
            Assert.Contains("_pieces.Judge(", publish, StringComparison.Ordinal);
            Assert.DoesNotContain("PublishCrash(", publish, StringComparison.Ordinal);
        }
    }
}
