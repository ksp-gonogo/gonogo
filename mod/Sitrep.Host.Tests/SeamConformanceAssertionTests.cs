using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Contract.TestSupport;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The conformance assertions for the two propagation seams that start from a state,
    /// run against a provider that keeps its promises, and for the one that answers about
    /// the seed's own body instead of the body asked for, so an assertion that passes
    /// everything fails here.
    /// The editor-links and maneuver-author seams are held the same way by
    /// <c>NewSeamConformanceTests</c>.
    /// </summary>
    public class SeamConformanceAssertionTests
    {
        private const double Mu = 3.5316e12;

        private static PropagationSeed Seed() => new PropagationSeed(
            new StateVector(new Vector3d(700_000.0, 0.0, 0.0), new Vector3d(0.0, 2246.0, 0.0)), 1, 100.0, Mu);

        private static PropagatedPath Line(PropagationSeed seed, int centre, double toUt, int maxPoints)
        {
            if (toUt <= seed.Ut)
            {
                return PropagatedPath.Refused("The span ends before the state it starts from.");
            }

            var count = Math.Min(maxPoints == 0 ? PropagatedPath.DefaultPoints : maxPoints, 5);
            var path = new PropagatedPath
            {
                Solved = true,
                Kind = TrajectoryKind.Integrated,
                CentreBodyIndex = centre,
                ReachedUt = toUt,
            };
            for (var i = 0; i < count; i++)
            {
                var t = seed.Ut + (toUt - seed.Ut) * i / (count - 1);
                path.States.Add(new BodyState { Ut = t, X = 700_000.0 + i, Y = 2246.0 * (t - seed.Ut), Z = 0.0 });
            }

            return path;
        }

        private class About : IPropagationFromStateAbout
        {
            public virtual PropagatedPath PropagateFromState(
                PropagationSeed seed, int centreBodyIndex, double toUt, int maxPoints, PropagationCertification certification) =>
                Line(seed, centreBodyIndex, toUt, maxPoints);
        }

        private sealed class AboutThatNamesTheSeedsBody : About
        {
            public override PropagatedPath PropagateFromState(
                PropagationSeed seed, int centreBodyIndex, double toUt, int maxPoints, PropagationCertification certification) =>
                Line(seed, seed.ParentBodyIndex, toUt, maxPoints);
        }

        [Fact]
        public void AnAboutProviderThatKeepsItsPromisesPasses() =>
            PropagationFromStateAboutConformance.AssertPropagationFromStateAboutContract(new About(), Seed(), 2, 400.0);

        [Fact]
        public void AnAboutProviderThatAnswersAboutTheSeedsBodyInsteadFails() =>
            Assert.ThrowsAny<Exception>(() =>
                PropagationFromStateAboutConformance.AssertPropagationFromStateAboutContract(
                    new AboutThatNamesTheSeedsBody(), Seed(), 2, 400.0));

        private static readonly List<ThrustWindow> Burn = new List<ThrustWindow>
        {
            new ThrustWindow { Ut = 100.0, ForceY = 60.0, Mass = 4.0, MassFlow = 17.0 },
            new ThrustWindow { Ut = 102.0, ForceY = 60.0, Mass = 3.966, MassFlow = 17.0 },
        };

        private class Thrust : IPropagationUnderThrust
        {
            public virtual PropagatedPath PropagateUnderThrust(
                PropagationSeed seed, int centreBodyIndex, IReadOnlyList<ThrustWindow> burn, double toUt, int maxPoints) =>
                burn == null || burn.Count == 0
                    ? PropagatedPath.Refused("There is no burn to fly.")
                    : Line(seed, centreBodyIndex, toUt, maxPoints);
        }

        [Fact]
        public void AThrustProviderThatKeepsItsPromisesPasses() =>
            PropagationUnderThrustConformance.AssertPropagationUnderThrustContract(new Thrust(), Seed(), 1, Burn, 104.0);

        private sealed class ThrustThatCoastsAnEmptyBurn : Thrust
        {
            public override PropagatedPath PropagateUnderThrust(
                PropagationSeed seed, int centreBodyIndex, IReadOnlyList<ThrustWindow> burn, double toUt, int maxPoints) =>
                Line(seed, centreBodyIndex, toUt, maxPoints);
        }

        [Fact]
        public void AThrustProviderThatAnswersAnEmptyBurnAsACoastFails() =>
            Assert.ThrowsAny<Exception>(() =>
                PropagationUnderThrustConformance.AssertPropagationUnderThrustContract(
                    new ThrustThatCoastsAnEmptyBurn(), Seed(), 1, Burn, 104.0));
    }
}
