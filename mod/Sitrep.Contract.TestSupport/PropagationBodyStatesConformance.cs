using System;
using System.Collections.Generic;
using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="IPropagationBodyStates"/> promises, for an implementer to run
    /// against their own provider and for core to run against the one it is handed.
    /// </summary>
    public static class PropagationBodyStatesConformance
    {
        /// <summary>
        /// Asserts the contract for one body placed about another: the same ask gets the
        /// same answer; an answer holds one finite state for each instant asked, at that
        /// instant, in the order asked, relative to the body named; a refusal holds no
        /// states and says why; and an ask with no instants is refused rather than
        /// answered or thrown.
        /// </summary>
        /// <param name="provider">The implementation under test.</param>
        /// <param name="bodyIndex">A body the provider is expected to place.</param>
        /// <param name="centreBodyIndex">The body the states are to be relative to.</param>
        /// <param name="uts">Two or more instants, in rising order, within the span the provider answers.</param>
        public static void AssertPropagationBodyStatesContract(
            IPropagationBodyStates provider, int bodyIndex, int centreBodyIndex, IReadOnlyList<double> uts)
        {
            Assert.NotNull(provider);
            var name = provider.GetType().Name;
            Assert.True(uts.Count >= 2, "the assertion needs two or more instants to tell an order");

            var first = provider.BodyStatesAt(bodyIndex, centreBodyIndex, uts);
            var second = provider.BodyStatesAt(bodyIndex, centreBodyIndex, uts);
            Assert.True(
                PropagationFromStateConformance.Same(first, second),
                name + " gave two different answers to the same question. A body's place is deterministic, "
                + "so two callers asking alike must place it alike.");

            if (first.Solved)
            {
                Assert.True(
                    first.States.Count == uts.Count,
                    name + " answered " + first.States.Count + " states for " + uts.Count + " instants. "
                    + "A table that cannot cover every instant is refused whole.");
                Assert.Equal(centreBodyIndex, first.CentreBodyIndex);
                for (var i = 0; i < uts.Count; i++)
                {
                    var s = first.States[i];
                    Assert.True(
                        Math.Abs(s.Ut - uts[i]) < 1e-6,
                        name + " placed instant " + i + " at " + s.Ut + " rather than the " + uts[i] + " asked for.");
                    Assert.True(
                        Finite(s.X) && Finite(s.Y) && Finite(s.Z) && Finite(s.Vx) && Finite(s.Vy) && Finite(s.Vz),
                        name + " placed the body with a figure that is not a number at instant " + i + ".");
                }
            }
            else
            {
                AssertRefused(name, first);
            }

            var none = provider.BodyStatesAt(bodyIndex, centreBodyIndex, Array.Empty<double>());
            Assert.False(none.Solved, name + " answered an ask with no instants. That ask is refused.");
            AssertRefused(name, none);
        }

        private static void AssertRefused(string name, PropagatedPath refused)
        {
            Assert.True(refused.States.Count == 0, name + " refused but still gave states. A refusal holds none.");
            Assert.False(
                string.IsNullOrWhiteSpace(refused.Refusal),
                name + " refused without saying why. The words are what the operator reads.");
        }

        private static bool Finite(double v) => !double.IsNaN(v) && !double.IsInfinity(v);
    }
}
