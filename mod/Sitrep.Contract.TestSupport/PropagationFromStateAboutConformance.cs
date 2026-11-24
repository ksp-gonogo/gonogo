using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="IPropagationFromStateAbout"/> promises, for an implementer to run
    /// against their own provider and for core to run against the one it is handed.
    /// </summary>
    public static class PropagationFromStateAboutConformance
    {
        /// <summary>
        /// Asserts the contract for one seed read about one body: the same ask gets the
        /// same answer, Unspecified is the same ask as CertifiedOnly, a span that ends at
        /// or before the seed is refused rather than answered or thrown, and a path that
        /// is returned is relative to the body that was named, not the seed's own, and
        /// is one a caller can draw. A refusal carries no points and says why.
        /// </summary>
        /// <param name="provider">The implementation under test.</param>
        /// <param name="seed">A state the provider is expected to answer for.</param>
        /// <param name="centreBodyIndex">A body the points are to be relative to, other than the seed's own.</param>
        /// <param name="toUt">An instant after the seed's, within the span the provider answers.</param>
        public static void AssertPropagationFromStateAboutContract(
            IPropagationFromStateAbout provider, PropagationSeed seed, int centreBodyIndex, double toUt)
        {
            Assert.NotNull(provider);
            var name = provider.GetType().Name;
            Assert.True(toUt > seed.Ut, "the assertion needs an instant after the seed's to ask for");
            Assert.True(
                centreBodyIndex != seed.ParentBodyIndex,
                "the assertion needs a body other than the seed's own, or it cannot tell an answer about the body asked from one about the seed's");

            const int points = 9;
            var first = provider.PropagateFromState(seed, centreBodyIndex, toUt, points, PropagationCertification.CertifiedOnly);
            var second = provider.PropagateFromState(seed, centreBodyIndex, toUt, points, PropagationCertification.CertifiedOnly);
            Assert.True(
                PropagationFromStateConformance.Same(first, second),
                name + " gave two different answers to the same question. A path is deterministic, so two "
                + "callers asking alike must be able to draw the same curve.");

            var unspecified = provider.PropagateFromState(seed, centreBodyIndex, toUt, points, PropagationCertification.Unspecified);
            Assert.True(
                unspecified.Solved == first.Solved && unspecified.Kind == first.Kind,
                name + " answered Unspecified differently from CertifiedOnly. Anything other than Unbounded "
                + "asks for the accurate answer, so the two are the same ask.");

            PropagationFromStateConformance.AssertWellFormed(name, first, seed, centreBodyIndex, toUt, points);

            foreach (var refused in new[]
            {
                provider.PropagateFromState(seed, centreBodyIndex, seed.Ut, points, PropagationCertification.CertifiedOnly),
                provider.PropagateFromState(seed, centreBodyIndex, seed.Ut - 10.0, points, PropagationCertification.CertifiedOnly),
            })
            {
                Assert.False(
                    refused.Solved,
                    name + " answered a span that ends at or before the seed. That ask is refused.");
                PropagationFromStateConformance.AssertWellFormed(name, refused, seed, centreBodyIndex, seed.Ut, points);
            }
        }
    }
}
