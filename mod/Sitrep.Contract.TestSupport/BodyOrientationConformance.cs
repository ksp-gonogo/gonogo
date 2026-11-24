using System;
using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="IBodyOrientationProvider"/> promises, for an implementer to
    /// run against their own provider: how a body is turned at an instant is a unit
    /// rotation or not known, and the same instant gets the same answer.
    /// </summary>
    public static class BodyOrientationConformance
    {
        /// <summary>
        /// Asserts the contract for one body over a span: every answer is null or a
        /// finite unit quaternion, an instant asked again gets the same answer, and a
        /// provider that answers one instant of the span answers all of them. A body
        /// the provider does not model answers null throughout, never a rotation that
        /// stands for no turning.
        /// </summary>
        /// <param name="provider">The implementation under test.</param>
        /// <param name="bodyIndex">The body to ask about, by its propagation index.</param>
        /// <param name="fromUt">The start of the span.</param>
        /// <param name="toUt">The end of the span; must be after <paramref name="fromUt"/>.</param>
        public static void AssertBodyOrientationContract(
            IBodyOrientationProvider provider, int bodyIndex, double fromUt, double toUt)
        {
            Assert.NotNull(provider);
            Assert.True(toUt > fromUt, "the span to ask over must end after it starts");
            var name = provider.GetType().Name;

            const int samples = 16;
            var answered = 0;
            for (var i = 0; i <= samples; i++)
            {
                var ut = fromUt + ((toUt - fromUt) * i / samples);
                var first = provider.BodyOrientation(bodyIndex, ut);
                var second = provider.BodyOrientation(bodyIndex, ut);
                Assert.True(
                    Equals(first, second),
                    name + ".BodyOrientation(" + bodyIndex + ", " + ut + ") gave two different answers. A body's "
                    + "turning is a function of time, so a place fixed to it must land in one spot.");
                if (first is Rotation q)
                {
                    answered++;
                    var norm = Math.Sqrt((q.X * q.X) + (q.Y * q.Y) + (q.Z * q.Z) + (q.W * q.W));
                    Assert.True(
                        !double.IsNaN(norm) && !double.IsInfinity(norm) && Math.Abs(norm - 1.0) < 1e-6,
                        name + ".BodyOrientation(" + bodyIndex + ", " + ut + ") is not a unit quaternion, its length "
                        + "is " + norm + ". A rotation that is not a unit one would stretch the place it carries.");
                }
            }

            Assert.True(
                answered == 0 || answered == samples + 1,
                name + " answered " + answered + " of " + (samples + 1) + " instants for body " + bodyIndex
                + ". A body is modelled or it is not: a provider that answers some instants of a span "
                + "and not others leaves a place fixed to the body jumping between known and not known.");
        }
    }
}
