using System;
using Sitrep.Contract;
using Sitrep.Propagation;
using Sitrep.Propagation.Visibility;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The game states where an orbit ends only once its patched conic solver has
    /// run on it, which it does not until the save has patched conics unlocked.
    /// </summary>
    public class LightSweepLimitTests
    {
        private const double KerbinRadius = 600_000.0;
        private const double KerbinSphere = 84_159_286.0;
        private const double KerbinMu = 3.5316e12;
        private const double Ut = 5_000.0;

        private static Orbit Circular100Km()
        {
            var orbit = new Orbit();
            orbit.semiMajorAxis = 700_000.0;
            orbit.eccentricity = 0.0;
            return orbit;
        }

        private static LightPredictionResult Sweep(double? limit)
        {
            var provider = new KeplerProvider(new[]
            {
                new SystemBody(-1, null),
                new SystemBody(0, new OrbitElements(13_599_840_256.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.1723328e18)),
            });
            var geometry = SunLineOfSightGeometry.ForOrbit(
                provider,
                PropagationTarget.Vessel("probe", 1, new OrbitElements(700_000.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu)),
                PropagationFrame.CentredOn(1),
                0,
                new[] { new OccludingBody(1, KerbinRadius) });
            return LightPrediction.Predict(geometry, Ut, surface: false, limit);
        }

        /// <summary>The patch a level 1 Tracking Station career reports for a 100 km orbit: it starts and ends at zero, with both transitions initial.</summary>
        [Fact]
        public void AnOrbitNoSolverHasRunOnStillHasItsSunriseAndSunset()
        {
            var orbit = Circular100Km();
            Assert.Equal(Orbit.PatchTransitionType.INITIAL, orbit.patchStartTransition);
            Assert.Equal(Orbit.PatchTransitionType.INITIAL, orbit.patchEndTransition);
            Assert.Equal(0.0, orbit.StartUT);
            Assert.Equal(0.0, orbit.EndUT);

            var found = Sweep(LightSweepLimit.For(orbit, Ut, KerbinSphere));

            Assert.Equal(LightBasis.Orbit, found.Basis);
            Assert.NotNull(found.NextSunriseUt);
            Assert.NotNull(found.NextSunsetUt);
        }

        [Fact]
        public void AnOrbitNoSolverHasRunOnThatLeavesTheSphereOfInfluenceIsWithheld()
        {
            var orbit = Circular100Km();
            orbit.semiMajorAxis = 60_000_000.0;
            orbit.eccentricity = 0.9;

            Assert.Equal(Ut, LightSweepLimit.For(orbit, Ut, KerbinSphere));
        }

        [Fact]
        public void AnOrbitTheSolverFoundClosedHasNoLimit()
        {
            var orbit = Circular100Km();
            orbit.patchEndTransition = Orbit.PatchTransitionType.FINAL;

            Assert.Null(LightSweepLimit.For(orbit, Ut, KerbinSphere));
        }

        [Theory]
        [InlineData(Orbit.PatchTransitionType.ENCOUNTER)]
        [InlineData(Orbit.PatchTransitionType.ESCAPE)]
        [InlineData(Orbit.PatchTransitionType.MANEUVER)]
        public void APatchThatEndsLimitsTheSweepToItsEnd(Orbit.PatchTransitionType transition)
        {
            var orbit = Circular100Km();
            orbit.patchEndTransition = transition;
            orbit.EndUT = Ut + 600.0;

            Assert.Equal(Ut + 600.0, LightSweepLimit.For(orbit, Ut, KerbinSphere));
        }
    }
}
