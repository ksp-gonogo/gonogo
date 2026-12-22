using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="IMeasuredAirForces"/> promises, for an implementer to run
    /// against their own provider: a craft's drag, its lift and every value of its canopies
    /// is a number that is not negative, or not known, and a craft that cannot be
    /// read is answered with null.
    /// </summary>
    public static class MeasuredAirForcesConformance
    {
        /// <summary>
        /// Asserts the contract over one craft. The provider is also an
        /// <see cref="IAerodynamicsModel"/>, without which it is never asked; no
        /// craft at all is answered with null each time; and every number is null or
        /// finite and not negative.
        /// </summary>
        /// <param name="provider">The implementation under test.</param>
        /// <param name="vessel">A craft the provider can read.</param>
        public static void AssertMeasuredAirForcesContract(IMeasuredAirForces provider, object vessel)
        {
            Assert.NotNull(provider);
            var name = provider.GetType().Name;

            Assert.True(
                provider is IAerodynamicsModel,
                name + " measures a craft's drag and lift and does not implement IAerodynamicsModel, so it is never asked.");
            Assert.True(
                provider.DragForceKn(null) == null && provider.LiftForceKn(null) == null && provider.Canopies(null) == null,
                name + " answered for no craft at all. What cannot be read is null, never zero or an empty list.");

            Known(name + ".DragForceKn", provider.DragForceKn(vessel));
            Known(name + ".LiftForceKn", provider.LiftForceKn(vessel));
            var canopies = provider.Canopies(vessel);
            Assert.True(canopies != null, name + ".Canopies gave null for a craft it can read. A craft with none has an empty list.");
            foreach (var canopy in canopies!)
            {
                Assert.True(canopy != null, name + ".Canopies lists a null. A parachute that could not be read has null values.");
                Known(name + " DragCoefficient", canopy!.DragCoefficient);
                Known(name + " PartOpenArea", canopy.PartOpenArea);
                Known(name + " FullyOpenArea", canopy.FullyOpenArea);
                Known(name + " AreaNow", canopy.AreaNow);
                Known(name + " PartOpenSeconds", canopy.PartOpenSeconds);
                Known(name + " FullyOpenSeconds", canopy.FullyOpenSeconds);
                Known(name + " SecondsIntoStage", canopy.SecondsIntoStage);
                Known(name + " FullyOpensBelow", canopy.FullyOpensBelow);
                Known(name + " OpensAtPressure", canopy.OpensAtPressure);
            }
        }

        private static void Known(string what, double? value) =>
            Assert.True(
                value == null || (value.Value >= 0.0 && !double.IsInfinity(value.Value)),
                what + " is " + value + ". A value that is not known is null, never negative, infinite or not a number.");
    }
}
