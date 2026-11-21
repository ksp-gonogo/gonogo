using System;
using Gonogo.KSP;
using Sitrep.Contract;
using Xunit;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// A craft's transmit and relay power summed as stock CommNet sums a
    /// vessel's antennas. Each case is one clause of the game's own routine
    /// (<c>CommNetVessel.UpdateComm</c>): the strongest antenna alone, the
    /// combinable ones weighted by their exponents, a relay kept apart from a
    /// transmitter, and a relay-enabling part that moves the transmit power over.
    /// </summary>
    public class CommNetAntennaPowerTests
    {
        private static EditorAntenna Antenna(double power, bool relay = false, bool combinable = false, double exponent = 0.75) =>
            new EditorAntenna { Power = power, Relay = relay, Combinable = combinable, CombinableExponent = exponent };

        [Fact]
        public void ALoneTransmitterIsItsOwnPower()
        {
            var sum = CommNetAntennaPower.Combine(new[] { Antenna(5_000) }, false, 1.0);
            Assert.Equal(5_000, sum.Transmit);
            Assert.Equal(0, sum.Relay);
        }

        [Fact]
        public void ACraftWithNoAntennaHasNoPower()
        {
            var sum = CommNetAntennaPower.Combine(Array.Empty<EditorAntenna>(), false, 1.0);
            Assert.Equal(0, sum.Transmit);
            Assert.Equal(0, sum.Relay);
        }

        [Fact]
        public void CombinableAntennasAddThroughTheirExponent()
        {
            var one = Antenna(500_000, combinable: true);
            var sum = CommNetAntennaPower.Combine(new[] { one, one, one }, false, 1.0);
            Assert.Equal(500_000 * Math.Pow(3.0, 0.75), sum.Transmit, 3);
        }

        [Fact]
        public void ACombinedFigureBelowTheStrongestAntennaLeavesTheStrongestAlone()
        {
            var sum = CommNetAntennaPower.Combine(new[] { Antenna(1_000_000), Antenna(1_000, combinable: true) }, false, 1.0);
            Assert.Equal(1_000_000, sum.Transmit);
        }

        [Fact]
        public void ARelayAntennaIsRelayPowerAndNotTransmitPower()
        {
            var sum = CommNetAntennaPower.Combine(new[] { Antenna(2_000_000, relay: true) }, false, 1.0);
            Assert.Equal(0, sum.Transmit);
            Assert.Equal(2_000_000, sum.Relay);
        }

        [Fact]
        public void ACombinableTransmitterAndRelayCombineTogetherForTheTransmitSide()
        {
            var sum = CommNetAntennaPower.Combine(
                new[] { Antenna(100, combinable: true), Antenna(400, relay: true, combinable: true) },
                false,
                1.0);
            var expected = 400 * Math.Pow(500.0 / 400.0, (100 * 0.75 + 400 * 0.75) / 500.0);
            Assert.Equal(expected, sum.Transmit, 6);
            Assert.Equal(400, sum.Relay);
        }

        [Fact]
        public void ARelayEnablingPartMovesTheLargerTransmitPowerToTheRelaySide()
        {
            var sum = CommNetAntennaPower.Combine(new[] { Antenna(5_000) }, true, 1.0);
            Assert.Equal(0, sum.Transmit);
            Assert.Equal(5_000, sum.Relay);
        }

        [Fact]
        public void TheDifficultysRangeModifierScalesBoth()
        {
            var sum = CommNetAntennaPower.Combine(new[] { Antenna(1_000), Antenna(4_000, relay: true) }, false, 0.5);
            Assert.Equal(500, sum.Transmit);
            Assert.Equal(2_000, sum.Relay);
        }
    }
}
