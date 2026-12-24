using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>A module's state as its saved values tell it, in the words a loaded part reports.</summary>
    public class PartModuleStatesTests
    {
        private static ConfigNode Saved(params string[] pairs)
        {
            var node = new ConfigNode("MODULE");
            for (var i = 0; i < pairs.Length; i += 2)
            {
                node.AddValue(pairs[i], pairs[i + 1]);
            }
            return node;
        }

        [Theory]
        [InlineData("True", "False", "active", null)]
        [InlineData("False", "False", "inactive", null)]
        [InlineData("True", "True", "active", true)]
        public void AnEngineSaysWhetherItIsLitAndWhetherItFlamedOut(string ignited, string flameout, string state, bool? flamedOut)
        {
            var row = PartModuleStates.SavedEngine(Saved("EngineIgnited", ignited, "flameout", flameout));

            Assert.Equal("engine", row!["type"]);
            Assert.Equal(state, row["state"]);
            Assert.Equal(flamedOut, row["flameout"]);
            Assert.Null(row["tracking"]);
        }

        [Fact]
        public void ADrillSaysWhetherItIsRunning()
        {
            Assert.Equal("active", PartModuleStates.SavedDrill(Saved("IsActivated", "True"))!["state"]);
            Assert.Equal("inactive", PartModuleStates.SavedDrill(Saved("IsActivated", "False"))!["state"]);
        }

        [Theory]
        [InlineData("STOWED", "stowed")]
        [InlineData("ACTIVE", "armed")]
        [InlineData("SEMIDEPLOYED", "extended")]
        [InlineData("DEPLOYED", "extended")]
        [InlineData("CUT", "broken")]
        public void AParachuteSaysHowFarItHasOpened(string saved, string state)
        {
            Assert.Equal(state, PartModuleStates.SavedParachute(Saved("persistentState", saved))!["state"]);
        }

        [Fact]
        public void LandingGearSaysWhereItsLegIs()
        {
            Assert.Equal("extended", PartModuleStates.SavedLandingGear(Saved("stateString", "Deployed"))!["state"]);
            Assert.Equal("retracted", PartModuleStates.SavedLandingGear(Saved("stateString", "Retracted"))!["state"]);
        }

        [Theory]
        [InlineData("EXTENDED", true, true)]
        [InlineData("EXTENDED", false, false)]
        [InlineData("RETRACTED", true, false)]
        public void ASolarPanelTracksTheSunOnlyWhenOutAndBuiltTo(string saved, bool turns, bool tracking)
        {
            var row = PartModuleStates.SavedDeployable("solarPanel", Saved("deployState", saved), turns);

            Assert.Equal(tracking, row!["tracking"]);
        }

        [Fact]
        public void AModuleThatSavedNoStateSaysNothing()
        {
            Assert.Null(PartModuleStates.SavedEngine(Saved()));
            Assert.Null(PartModuleStates.SavedEngine(null));
            Assert.Null(PartModuleStates.SavedDrill(Saved()));
            Assert.Null(PartModuleStates.SavedParachute(Saved("persistentState", "HALFWAY")));
            Assert.Null(PartModuleStates.SavedLandingGear(Saved("stateString", "")));
            Assert.Null(PartModuleStates.SavedDeployable("antenna", Saved(), null));
            Assert.Null(PartModuleStates.SavedCargoBay(Saved("aniState", "LOCKED"), 0f));
        }

        [Theory]
        [InlineData("LOCKED", "0", "True", 0f, "retracted")]
        [InlineData("LOCKED", "1", "False", 0f, "extended")]
        [InlineData("LOCKED", "1", "False", 1f, "retracted")]
        [InlineData("LOCKED", "0.5", "False", 0f, "unknown")]
        [InlineData("MOVING", "0.5", "False", 0f, "deploying")]
        [InlineData("MOVING", "0.5", "True", 0f, "retracting")]
        public void ACargoBaySaysWhereItsDoorsAre(string aniState, string animTime, string animSwitch, float closed, string state)
        {
            var row = PartModuleStates.SavedCargoBay(Saved("aniState", aniState, "animTime", animTime, "animSwitch", animSwitch), closed);

            Assert.Equal("cargoBay", row!["type"]);
            Assert.Equal(state, row["state"]);
        }

        [Theory]
        [InlineData("LOCKED", "1", true)]
        [InlineData("LOCKED", "0.4", false)]
        [InlineData("FIXED", "0", true)]
        public void AnInflatablePartIsOpenAtTheEndOfItsAnimation(string aniState, string animTime, bool inflated)
        {
            Assert.Equal(inflated, PartModuleStates.SavedInflated(Saved("aniState", aniState, "animTime", animTime)));
        }
    }
}
