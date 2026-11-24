using System;
using System.Collections.Generic;
using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="IPropagationStatesAt"/> promises, for an implementer to run
    /// against their own provider: the states a craft passes through are given at the
    /// instants asked, in the order asked, and an instant the path cannot reach refuses
    /// the whole ask rather than being answered or thrown at.
    /// </summary>
    public static class PropagationStatesAtConformance
    {
        /// <summary>
        /// Asserts the contract for one craft: the same ask gets the same answer; a solved
        /// answer holds one finite state for each instant asked, at that instant, in the
        /// order asked, relative to the body named, and says what kind of path it is; a
        /// refusal holds no states and says why; and an instant before the seed's refuses
        /// the whole ask without throwing.
        /// </summary>
        /// <param name="provider">The implementation under test.</param>
        /// <param name="seed">A state the provider is expected to answer for.</param>
        /// <param name="centreBodyIndex">The body the states are to be relative to.</param>
        /// <param name="uts">Two or more instants in rising order, the first not before the seed's, within the span the provider answers.</param>
        public static void AssertPropagationStatesAtContract(
            IPropagationStatesAt provider, PropagationSeed seed, int centreBodyIndex, IReadOnlyList<double> uts)
        {
            Assert.NotNull(provider);
            var name = provider.GetType().Name;
            Assert.True(uts.Count >= 2, "the assertion needs two or more instants to tell an order");
            Assert.True(uts[0] >= seed.Ut, "the instants must not begin before the seed's");

            var first = provider.StatesAt(seed, centreBodyIndex, uts, PropagationCertification.CertifiedOnly);
            var second = provider.StatesAt(seed, centreBodyIndex, uts, PropagationCertification.CertifiedOnly);
            Assert.True(
                PropagationFromStateConformance.Same(first, second),
                name + " gave two different answers to the same question. A path is deterministic, so two "
                + "callers asking alike must be able to draw the same curve.");
            AssertAnswered(name, first, centreBodyIndex, uts);

            PropagatedPath? before = null;
            Exception? thrown = null;
            try
            {
                before = provider.StatesAt(seed, centreBodyIndex, new[] { seed.Ut - 10.0, uts[uts.Count - 1] }, PropagationCertification.CertifiedOnly);
            }
            catch (Exception ex)
            {
                thrown = ex;
            }

            Assert.True(
                thrown == null,
                name + " threw " + thrown?.GetType().Name + " for an instant before the seed's. An ask it cannot answer is refused, never thrown at.");
            Assert.NotNull(before);
            Assert.False(
                before!.Solved,
                name + " answered an ask that began before the seed's instant. A path that cannot reach every instant is refused whole.");
            AssertAnswered(name, before, centreBodyIndex, uts);
        }

        private static void AssertAnswered(string name, PropagatedPath path, int centreBodyIndex, IReadOnlyList<double> uts)
        {
            Assert.NotNull(path);
            Assert.NotNull(path.States);
            if (!path.Solved)
            {
                Assert.True(
                    path.States.Count == 0 && path.ReachedUt == null,
                    name + " refused with points or a reached instant. A refusal carries none.");
                Assert.True(
                    !string.IsNullOrWhiteSpace(path.Refusal) || path.StillWorking,
                    name + " refused without saying why. The refusal is the sentence shown to the operator.");
                return;
            }

            Assert.True(path.Refusal == null && !path.StillWorking, name + " solved a path and also set a refusal or still-working.");
            Assert.True(
                path.Kind != TrajectoryKind.Unspecified,
                name + " returned a path that does not say whether it is a conic or an integrated one.");
            Assert.Equal(centreBodyIndex, path.CentreBodyIndex);
            Assert.True(
                path.States.Count == uts.Count,
                name + " answered " + path.States.Count + " states for " + uts.Count + " instants. A path that cannot "
                + "reach every instant is refused whole.");
            for (var i = 0; i < uts.Count; i++)
            {
                var s = path.States[i];
                Assert.True(
                    Math.Abs(s.Ut - uts[i]) < 1e-6,
                    name + " put state " + i + " at " + s.Ut + " rather than the " + uts[i] + " asked for.");
                Assert.True(
                    Finite(s.X) && Finite(s.Y) && Finite(s.Z),
                    name + " gave a state that is not a number, at index " + i + ".");
            }
        }

        private static bool Finite(double x) => !double.IsNaN(x) && !double.IsInfinity(x);
    }
}
