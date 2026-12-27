using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class RunningFlowTests
    {
        // A Poodle after a burn at 13% throttle: the figures the game left on it once the throttle was cut.
        private const float LeftOutputRate = 1.039999008178711f;
        private const double LeftLiquidFuel = 0.017043810072539634;
        private const double LeftOxidizer = 0.020831324425341302;
        private const float Step = 0.02f;

        [Fact]
        public void AnAlternatorOnAnEngineMakingNoThrustProducesNothing()
        {
            Assert.Equal(0.0, RunningFlow.Alternator(LeftOutputRate, 0f));
        }

        [Fact]
        public void AnAlternatorOnABurningEngineProducesTheGamesOwnFigure()
        {
            Assert.Equal(LeftOutputRate, RunningFlow.Alternator(LeftOutputRate, 0.13f), 6);
        }

        [Fact]
        public void AWheelNothingSteersDrawsNothingWhateverItsLastPulseDrew()
        {
            Assert.Equal(0.0, RunningFlow.ReactionWheel(0.12, active: true, sasOnly: false, sasOn: true, inputSum: 0f));
        }

        [Fact]
        public void AWheelBeingSteeredDrawsTheGamesOwnFigure()
        {
            Assert.Equal(0.12, RunningFlow.ReactionWheel(0.12, active: true, sasOnly: false, sasOn: false, inputSum: 0.5f));
            Assert.Equal(0.12, RunningFlow.ReactionWheel(0.12, active: true, sasOnly: true, sasOn: true, inputSum: 0.5f));
        }

        [Fact]
        public void AWheelSwitchedOffOrLeftToSasWhileSasIsOffDrawsNothing()
        {
            Assert.Equal(0.0, RunningFlow.ReactionWheel(0.12, active: false, sasOnly: false, sasOn: true, inputSum: 0.5f));
            Assert.Equal(0.0, RunningFlow.ReactionWheel(0.12, active: true, sasOnly: true, sasOn: false, inputSum: 0.5f));
        }

        [Fact]
        public void AnEngineMakingNoThrustUsesNoPropellant()
        {
            Assert.Equal(0.0, RunningFlow.Propellant(LeftLiquidFuel, ignited: true, flameout: false, finalThrust: 0f, Step));
            Assert.Equal(0.0, RunningFlow.Propellant(LeftOxidizer, ignited: true, flameout: false, finalThrust: 0f, Step));
        }

        [Fact]
        public void AnEngineShutDownOrFlamedOutUsesNoPropellant()
        {
            Assert.Equal(0.0, RunningFlow.Propellant(LeftLiquidFuel, ignited: false, flameout: false, finalThrust: 32.5f, Step));
            Assert.Equal(0.0, RunningFlow.Propellant(LeftLiquidFuel, ignited: true, flameout: true, finalThrust: 32.5f, Step));
        }

        [Fact]
        public void ABurningEngineUsesItsPropellantInUnitsASecond()
        {
            // 250 kN at 350 s is 14.57 units a second at full throttle, 0.9 parts in 2 of it liquid fuel; 13% of that is 0.852.
            Assert.Equal(0.852, RunningFlow.Propellant(LeftLiquidFuel, ignited: true, flameout: false, finalThrust: 32.5f, Step), 3);
            Assert.Equal(1.042, RunningFlow.Propellant(LeftOxidizer, ignited: true, flameout: false, finalThrust: 32.5f, Step), 3);
        }

        [Fact]
        public void AStepWithNoLengthGivesNoRate()
        {
            Assert.Equal(0.0, RunningFlow.Propellant(LeftLiquidFuel, ignited: true, flameout: false, finalThrust: 32.5f, 0f));
        }
    }
}
