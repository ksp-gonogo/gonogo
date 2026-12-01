using System.Collections.Generic;
using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="IBodyOwnGravity"/> promises, for an implementer to run
    /// against their own provider: a body's own gravitational parameter is a
    /// positive number or not known, and it does not change between reads.
    /// </summary>
    public static class BodyOwnGravityConformance
    {
        /// <summary>
        /// Asserts the contract over some bodies. The provider also marks itself
        /// <see cref="IIntegratedTrajectorySource"/>, without which it is never
        /// asked; every answer is null or a finite positive number and the same
        /// twice; and an index that names no body answers null.
        /// </summary>
        /// <param name="provider">The implementation under test.</param>
        /// <param name="bodyIndices">Bodies the provider may know, by propagation index.</param>
        public static void AssertBodyOwnGravityContract(IBodyOwnGravity provider, IReadOnlyList<int> bodyIndices)
        {
            Assert.NotNull(provider);
            var name = provider.GetType().Name;

            Assert.True(
                provider is IIntegratedTrajectorySource,
                name + " states a body's own mass and does not implement IIntegratedTrajectorySource, so "
                + "it is never asked: a body under two-body physics follows the game's orbit as it is.");

            foreach (var bodyIndex in bodyIndices)
            {
                var first = provider.BodyOwnGravParameter(bodyIndex);
                Assert.True(
                    Equals(first, provider.BodyOwnGravParameter(bodyIndex)),
                    name + ".BodyOwnGravParameter(" + bodyIndex + ") gave two different answers. A body's mass "
                    + "does not change, and an orbit restated from a changing one moves between reads.");
                Assert.True(
                    first == null || (first.Value > 0.0 && !double.IsInfinity(first.Value)),
                    name + ".BodyOwnGravParameter(" + bodyIndex + ") is " + first + ". A mass that is not known "
                    + "is null, never zero, negative or not a number.");
            }

            foreach (var absent in new[] { -1, int.MaxValue })
            {
                Assert.True(
                    provider.BodyOwnGravParameter(absent) == null,
                    name + ".BodyOwnGravParameter(" + absent + ") answered for an index that names no body.");
            }
        }
    }
}
