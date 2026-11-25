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

        private static CommsStockCurveKey[] Curve(double v) => new[] { new CommsStockCurveKey { Time = 1, Value = v } };

        private static EditorAntenna WithCurve(EditorAntenna a, double v)
        {
            a.RangeCurve = Curve(v);
            return a;
        }

        [Fact]
        public void ARelayEnablerMovesTheTransmitCurveOverToTheRelay()
        {
            var sum = CommNetAntennaPower.Combine(new[] { WithCurve(Antenna(9_000), 0.2) }, true, 1.0);
            Assert.Null(sum.TransmitCurve);
            Assert.Equal(0.2, sum.RelayCurve![0].Value);
        }

        [Fact]
        public void ASideWithNoPowerHasNoCurve()
        {
            var sum = CommNetAntennaPower.Combine(new[] { WithCurve(Antenna(9_000), 0.2) }, false, 1.0);
            Assert.Null(sum.RelayCurve);
        }

        private static EditorAntenna Curved(double power, double curve, bool relay = false, bool combinable = false, double exponent = 0.75) =>
            WithCurve(Antenna(power, relay, combinable, exponent), curve);

        /*
         * The cases below follow CommNetVessel.UpdateComm as decompiled from the shipped
         * Assembly-CSharp: commAntenna2 is the strongest transmit antenna, commAntenna4 the best
         * combinable transmit antenna, commAntenna3 the strongest relay and commAntenna5 the best
         * combinable relay. A combined transmit figure takes commAntenna4's curve, or
         * commAntenna5's where a combinable relay is stronger than every combinable transmit
         * antenna; a combined relay figure takes commAntenna5's; a figure that is not combined
         * takes the strongest antenna's.
         */
        [Fact]
        public void AStrongestTransmitterThatIsNotCombinableKeepsItsCurveWhileThePowerStaysItsOwn()
        {
            // 9 000 is the strongest and not combinable; two combinable at 3 000 and 2 000 combine below it.
            var sum = CommNetAntennaPower.Combine(
                new[] { Curved(9_000, 0.9), Curved(3_000, 0.3, combinable: true), Curved(2_000, 0.2, combinable: true) },
                false,
                1.0);
            Assert.Equal(9_000, sum.Transmit);
            Assert.Equal(0.9, sum.TransmitCurve![0].Value);
        }

        [Fact]
        public void ACombinedTransmitFigureTakesTheBestCombinableAntennasCurveNotTheStrongestOverall()
        {
            // The non-combinable 5 000 is the strongest; the combinable 4 000 and 4 000 add to a figure above it.
            var sum = CommNetAntennaPower.Combine(
                new[] { Curved(5_000, 0.5), Curved(4_000, 0.4, combinable: true), Curved(4_000, 0.41, combinable: true) },
                false,
                1.0);
            Assert.True(sum.Transmit > 5_000);
            Assert.Equal(0.4, sum.TransmitCurve![0].Value);
        }

        [Fact]
        public void TheFirstAntennaMetWinsATieForBestCombinable()
        {
            var sum = CommNetAntennaPower.Combine(
                new[] { Curved(4_000, 0.4, combinable: true), Curved(4_000, 0.41, combinable: true) },
                false,
                1.0);
            Assert.Equal(0.4, sum.TransmitCurve![0].Value);
        }

        [Fact]
        public void ACombinedTransmitFigureTakesACombinableRelaysCurveWhereItIsStrongerThanEveryCombinableTransmitter()
        {
            var sum = CommNetAntennaPower.Combine(
                new[] { Curved(2_000, 0.2, combinable: true), Curved(6_000, 0.6, relay: true, combinable: true) },
                false,
                1.0);
            Assert.True(sum.Transmit > 2_000);
            Assert.Equal(0.6, sum.TransmitCurve![0].Value);
        }

        [Fact]
        public void ACombinedRelayFigureTakesTheBestCombinableRelaysCurveAndAnUncombinedOneTheStrongestRelays()
        {
            var combined = CommNetAntennaPower.Combine(
                new[] { Curved(5_000, 0.5, relay: true), Curved(4_000, 0.4, relay: true, combinable: true), Curved(4_000, 0.41, relay: true, combinable: true) },
                false,
                1.0);
            // No transmit antenna, so the combinable relays add unweighted (8 000, above the strongest 5 000) and take the best combinable relay's curve.
            Assert.Equal(8_000, combined.Relay);
            Assert.Equal(0.4, combined.RelayCurve![0].Value);

            var notEnough = CommNetAntennaPower.Combine(
                new[] { Curved(5_000, 0.5, relay: true), Curved(4_000, 0.4, relay: true, combinable: true) },
                false,
                1.0);
            Assert.Equal(5_000, notEnough.Relay);
            Assert.Equal(0.5, notEnough.RelayCurve![0].Value);

            var withTransmitter = CommNetAntennaPower.Combine(
                new[] { Curved(1_000, 0.1), Curved(5_000, 0.5, relay: true), Curved(4_000, 0.4, relay: true, combinable: true), Curved(4_000, 0.41, relay: true, combinable: true) },
                false,
                1.0);
            Assert.True(withTransmitter.Relay > 5_000);
            Assert.Equal(0.4, withTransmitter.RelayCurve![0].Value);
        }
    }
}
