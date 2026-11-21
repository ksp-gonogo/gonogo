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
            public Sum(double transmit, double relay)
            {
                Transmit = transmit;
                Relay = relay;
            }

            public double Transmit { get; }

            public double Relay { get; }
        }

        public static Sum Combine(IReadOnlyList<EditorAntenna> antennas, bool relayEnabler, double rangeModifier)
        {
            var hasTransmit = false;
            var hasRelay = false;
            double maxTransmit = 0.0, sumTransmit = 0.0, sumTransmitExp = 0.0, bestCombinableTransmit = 0.0;
            double maxRelay = 0.0, sumRelay = 0.0, sumRelayExp = 0.0, bestCombinableRelay = 0.0;
            foreach (var antenna in antennas)
            {
                var power = antenna.Power;
                if (!antenna.Relay)
                {
                    if (power > maxTransmit)
                    {
                        hasTransmit = true;
                        maxTransmit = power;
                    }

                    if (!antenna.Combinable)
                    {
                        continue;
                    }

                    sumTransmit += power;
                    sumTransmitExp += power * antenna.CombinableExponent;
                    if (power > bestCombinableTransmit)
                    {
                        bestCombinableTransmit = power;
                    }

                    continue;
                }

                if (power > maxRelay)
                {
                    hasRelay = true;
                    maxRelay = power;
                }

                if (!antenna.Combinable)
                {
                    continue;
                }

                sumRelay += power;
                sumRelayExp += power * antenna.CombinableExponent;
                if (power > bestCombinableRelay)
                {
                    bestCombinableRelay = power;
                }
            }

            double transmit = 0.0;
            if (hasTransmit)
            {
                var combined = sumTransmit + sumRelay;
                var best = Math.Max(bestCombinableTransmit, bestCombinableRelay);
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

                transmit = sumTransmit > 0.0 && combined > maxTransmit ? combined : maxTransmit;
            }

            double relay = 0.0;
            if (hasRelay)
            {
                relay = sumRelay > maxRelay ? sumRelay : maxRelay;
            }

            if (relayEnabler && transmit > relay)
            {
                relay = transmit;
                transmit = 0.0;
            }

            return new Sum(transmit * rangeModifier, relay * rangeModifier);
        }
    }
}
