using System;
using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>
    /// A craft's drag cube weights as its fingerprint takes them: each keeps the
    /// value it last settled at until the game's own is more than
    /// <see cref="Tolerance"/> away. An extended panel that follows the sun has
    /// its weights moved by a hair on every frame, and each new fingerprint costs
    /// a read of the whole craft. Main thread only.
    /// </summary>
    internal sealed class SettledWeights
    {
        /*
         * The game weights a turning panel's two extended cubes by the sine of its
         * heading, so this is 0.6 degrees of turn where the drag moves fastest and
         * 8 where it moves slowest. It is one percent of the difference between the
         * two cubes: 0.12 square metres on the largest stock solar array, of 12.7.
         */
        /// <summary>The furthest the answered weight is from the live one.</summary>
        public const float Tolerance = 0.01f;

        private readonly List<float> _settled = new List<float>();
        private int _next;

        /// <summary>Starts a pass over the craft. Weights are matched to the last pass by their order.</summary>
        public void Begin() => _next = 0;

        /*
         * Measured from the settled value rather than rounded, so a weight resting on
         * the edge of a step does not go back and forth across it. A cube wholly on or
         * off is taken exactly, so a chute or panel that has finished opening is read
         * as finished. A weight matched to another part's, after one is lost, is still
         * answered to within the tolerance.
         */
        /// <summary>The settled value of the next cube's <paramref name="weight"/>.</summary>
        public float Next(float weight)
        {
            if (_next == _settled.Count)
            {
                _settled.Add(weight);
            }
            if (weight == 0f || weight == 1f || !(Math.Abs(weight - _settled[_next]) <= Tolerance))
            {
                _settled[_next] = weight;
            }
            return _settled[_next++];
        }
    }
}
