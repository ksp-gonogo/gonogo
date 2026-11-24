using System.Collections.Generic;
using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="IPropagationUnderThrust"/> promises, for an implementer to run
    /// against their own backend: a path that carries a craft through a burn is a
    /// well-formed path about the body asked for, and the same ask gives the same one.
    /// </summary>
    public static class PropagationUnderThrustConformance
    {
        /// <summary>
        /// Asserts the contract for one burn: the path ascends from the seed, stays
        /// finite and within the point count, ends no later than asked, says what kind
        /// it is, is relative to the body asked for, and is the same on a second ask. A
        /// span that ends at or before the seed is refused with a reason.
        /// </summary>
        /// <param name="provider">The implementation under test.</param>
        /// <param name="seed">A state the provider is expected to answer for.</param>
        /// <param name="centreBodyIndex">The body the points are to be relative to.</param>
        /// <param name="burn">The thrust windows from the seed on.</param>
        /// <param name="toUt">An instant after the seed's, within the span the provider answers.</param>
        public static void AssertPropagationUnderThrustContract(
            IPropagationUnderThrust provider, PropagationSeed seed, int centreBodyIndex, IReadOnlyList<ThrustWindow> burn, double toUt)
        {
            Assert.NotNull(provider);
            var name = provider.GetType().Name;
            Assert.True(toUt > seed.Ut, "the assertion needs an instant after the seed's to ask for");

            const int points = 9;
            var first = provider.PropagateUnderThrust(seed, centreBodyIndex, burn, toUt, points);
            var second = provider.PropagateUnderThrust(seed, centreBodyIndex, burn, toUt, points);
            Assert.True(
                PropagationFromStateConformance.Same(first, second),
                name + " gave two different answers to the same burn. A path is deterministic, so two callers "
                + "asking alike must be able to draw the same curve.");

            PropagationFromStateConformance.AssertWellFormed(name, first, seed, centreBodyIndex, toUt, points);

            var refused = provider.PropagateUnderThrust(seed, centreBodyIndex, burn, seed.Ut, points);
            Assert.False(
                refused.Solved,
                name + " answered a span that ends at the seed. That ask is refused.");
            PropagationFromStateConformance.AssertWellFormed(name, refused, seed, centreBodyIndex, seed.Ut, points);
        }
    }
}
