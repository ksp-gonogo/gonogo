using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Gonogo.KSP
{
    /// <summary>
    /// A craft's transmit and relay power as stock CommNet sums its antennas
    /// (<c>CommNetVessel.UpdateComm</c>), for a craft that is not a live vessel.
    ///
    /// <para>Each antenna is either a relay or not. The strongest of each kind
    /// stands alone, and the combinable ones of both kinds are added and weighted
    /// by their exponents into one figure; the combined figure replaces the
    /// strongest transmit antenna only when it is the larger. A relay-enabling
    /// part moves the transmit power over to the relay side when that is the
    /// larger. The difficulty's range modifier scales both.</para>
    ///
    /// <para>The relay sum is weighted by the exponents only on the path where
    /// the craft has a transmit antenna, as in the game; the figure is carried
    /// across exactly as the game carries it.</para>
    ///
    /// <para>KSP-free, like <see cref="CommNetReach"/>: the antennas are read
    /// from the editor ship where the game state is, and the arithmetic is
    /// exercised headlessly.</para>
    /// </summary>
    public static class CommNetAntennaPower
    {
        /// <summary>The summed powers of a craft's antennas.</summary>
        public readonly struct Sum
        {
            public Sum(double transmit, double relay, IReadOnlyList<CommsStockCurveKey>? transmitCurve = null, IReadOnlyList<CommsStockCurveKey>? relayCurve = null)
            {
                Transmit = transmit;
                Relay = relay;
                TransmitCurve = transmitCurve;
                RelayCurve = relayCurve;
            }

            public double Transmit { get; }

            public double Relay { get; }

            /// <summary>The range curve of the antenna that sets <see cref="Transmit"/>, or null.</summary>
            public IReadOnlyList<CommsStockCurveKey>? TransmitCurve { get; }

            /// <summary>The range curve of the antenna that sets <see cref="Relay"/>, or null.</summary>
            public IReadOnlyList<CommsStockCurveKey>? RelayCurve { get; }
        }

        /// <summary>
        /// The craft's powers and range curves. <paramref name="antennas"/> must be in the
        /// order the game walks them (the last part first, each part's modules last first),
        /// because the antenna that wins a tie is the first one met.
        ///
        /// <para>The curve of each side follows the game's own choice. A side that is not
        /// combined takes the strongest antenna's curve. A relay side that is combined takes
        /// the best combinable relay's. A transmit side that is combined takes the best
        /// combinable antenna's, of either kind, whichever is stronger, and a non-combinable
        /// antenna's curve is never used for a combined figure.</para>
        /// </summary>
        public static Sum Combine(IReadOnlyList<EditorAntenna> antennas, bool relayEnabler, double rangeModifier)
        {
            var hasTransmit = false;
            var hasRelay = false;
            double maxTransmit = 0.0, sumTransmit = 0.0, sumTransmitExp = 0.0, bestCombinableTransmit = 0.0;
            double maxRelay = 0.0, sumRelay = 0.0, sumRelayExp = 0.0, bestCombinableRelay = 0.0;
            IReadOnlyList<CommsStockCurveKey>? strongestTransmitCurve = null, bestCombinableTransmitCurve = null;
            IReadOnlyList<CommsStockCurveKey>? strongestRelayCurve = null, bestCombinableRelayCurve = null;
            var anyCombinableTransmit = false;
            var anyCombinableRelay = false;
            foreach (var antenna in antennas)
            {
                var power = antenna.Power;
                if (!antenna.Relay)
                {
                    if (power > maxTransmit)
                    {
                        hasTransmit = true;
                        maxTransmit = power;
                        strongestTransmitCurve = antenna.RangeCurve;
                    }

                    if (!antenna.Combinable)
                    {
                        continue;
                    }

                    sumTransmit += power;
                    sumTransmitExp += power * antenna.CombinableExponent;
                    if (!anyCombinableTransmit || power > bestCombinableTransmit)
                    {
                        anyCombinableTransmit = true;
                        bestCombinableTransmit = power;
                        bestCombinableTransmitCurve = antenna.RangeCurve;
                    }

                    continue;
                }

                if (power > maxRelay)
                {
                    hasRelay = true;
                    maxRelay = power;
                    strongestRelayCurve = antenna.RangeCurve;
                }

                if (!antenna.Combinable)
                {
                    continue;
                }

                sumRelay += power;
                sumRelayExp += power * antenna.CombinableExponent;
                if (!anyCombinableRelay || power > bestCombinableRelay)
                {
                    anyCombinableRelay = true;
                    bestCombinableRelay = power;
                    bestCombinableRelayCurve = antenna.RangeCurve;
                }
            }

            double transmit = 0.0;
            IReadOnlyList<CommsStockCurveKey>? transmitCurve = null;
            if (hasTransmit)
            {
                var combined = sumTransmit + sumRelay;
                var transmitIsBest = bestCombinableTransmit > bestCombinableRelay;
                var best = transmitIsBest ? bestCombinableTransmit : bestCombinableRelay;
                if (combined > 0.0)
                {
                    if (combined != best)
                    {
                        combined = best * Math.Pow(combined / best, (sumTransmitExp + sumRelayExp) / combined);
                    }

                    if (sumRelay > 0.0 && sumRelay != bestCombinableRelay)
                    {
                        sumRelay = bestCombinableRelay * Math.Pow(sumRelay / bestCombinableRelay, sumRelayExp / sumRelay);
                    }
                }

                if (sumTransmit > 0.0 && combined > maxTransmit)
                {
                    transmit = combined;
                    transmitCurve = anyCombinableRelay && !transmitIsBest ? bestCombinableRelayCurve : bestCombinableTransmitCurve;
                }
                else
                {
                    transmit = maxTransmit;
                    transmitCurve = strongestTransmitCurve;
                }
            }

            double relay = 0.0;
            IReadOnlyList<CommsStockCurveKey>? relayCurve = null;
            if (hasRelay)
            {
                if (sumRelay > maxRelay)
                {
                    relay = sumRelay;
                    relayCurve = bestCombinableRelayCurve;
                }
                else
                {
                    relay = maxRelay;
                    relayCurve = strongestRelayCurve;
                }
            }

            if (relayEnabler && transmit > relay)
            {
                relay = transmit;
                relayCurve = transmitCurve;
                transmit = 0.0;
                transmitCurve = null;
            }

            return new Sum(transmit * rangeModifier, relay * rangeModifier, transmit > 0.0 ? transmitCurve : null, relay > 0.0 ? relayCurve : null);
        }
    }
}
