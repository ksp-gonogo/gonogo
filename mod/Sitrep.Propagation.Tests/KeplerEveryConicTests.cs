using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Contract.TestSupport;
using Xunit;

namespace Sitrep.Propagation.Tests
{
    /// <summary>
    /// The stock provider answers every state a flight can reach: straight-up coasts,
    /// escape paths, parabolas and burns, including one through periapsis.
    /// </summary>
    public class KeplerEveryConicTests
    {
        private const double Mu = 3.5316e12;
        private const double Radius = 700_000.0;

        private static readonly KeplerProvider Provider = new KeplerProvider();

        private static PropagationSeed Seed(Vector3d r, Vector3d v, double ut = 100.0) =>
            new PropagationSeed(new StateVector(r, v), 1, ut, Mu);

        private static Vector3d P(BodyState s) => new Vector3d(s.X, s.Y, s.Z);

        private static Vector3d V(BodyState s) => new Vector3d(s.Vx, s.Vy, s.Vz);

        private static double Energy(BodyState s) =>
            (V(s).MagnitudeSquared() / 2.0) - (Mu / P(s).Magnitude());

        [Fact]
        public void AStraightUpCoastRisesToItsApexAndFallsBackOnTheSameLine()
        {
            var speed = 1_000.0;
            var seed = Seed(new Vector3d(Radius, 0, 0), new Vector3d(speed, 0, 0));
            var energy = (speed * speed / 2.0) - (Mu / Radius);
            var apex = -Mu / energy;

            var path = Provider.PropagateFromState(seed, 100.0 + 250.0, 251, PropagationCertification.CertifiedOnly);

            Assert.True(path.Solved, path.Refusal);
            Assert.All(path.States, s => Assert.True(Math.Abs(s.Y) + Math.Abs(s.Z) < 1e-6));
            Assert.All(path.States, s => Assert.InRange(Energy(s), energy - 1e-3, energy + 1e-3));
            Assert.InRange(path.States.Max(s => s.X), apex - 50.0, apex + 1e-3);
            Assert.True(path.States.Last().Vx < 0.0, "the craft should be falling by the end");
        }

        [Fact]
        public void ARadialFallEndsJustShortOfTheCentreAndSaysWhere()
        {
            var seed = Seed(new Vector3d(Radius, 0, 0), new Vector3d(0, 0, 0));
            var fall = Math.PI * Math.Sqrt(Math.Pow(Radius / 2.0, 3) / Mu);

            var path = Provider.PropagateFromState(seed, 100.0 + (fall * 2.0), 64, PropagationCertification.CertifiedOnly);

            Assert.True(path.Solved, path.Refusal);
            Assert.InRange(path.ReachedUt!.Value, 100.0 + (fall * 0.999), 100.0 + fall);
            Assert.All(path.States, s => Assert.True(s.X > 0.0));
        }

        [Fact]
        public void AnEscapePathKeepsItsEnergyAndLeaves()
        {
            var escape = Math.Sqrt(2.0 * Mu / Radius);
            var seed = Seed(new Vector3d(Radius, 0, 0), new Vector3d(0, escape * 1.3, 0));

            var path = Provider.PropagateFromState(seed, 100.0 + 20_000.0, 64, PropagationCertification.CertifiedOnly);

            Assert.True(path.Solved, path.Refusal);
            var energy = Energy(path.States[0]);
            Assert.All(path.States, s => Assert.InRange(Energy(s), energy - 1e-2, energy + 1e-2));
            Assert.True(P(path.States.Last()).Magnitude() > 10.0 * Radius);
        }

        [Fact]
        public void AParabolaIsFollowed()
        {
            var seed = Seed(new Vector3d(Radius, 0, 0), new Vector3d(0, Math.Sqrt(2.0 * Mu / Radius), 0));

            var path = Provider.PropagateFromState(seed, 100.0 + 5_000.0, 32, PropagationCertification.CertifiedOnly);

            Assert.True(path.Solved, path.Refusal);
            Assert.All(path.States, s => Assert.InRange(Energy(s), -1e-2, 1e-2));
        }

        [Fact]
        public void AWindowOfNoForceThroughPeriapsisStaysOnTheConic()
        {
            var seed = Seed(new Vector3d(Radius, 0, 0), new Vector3d(0, 2_900.0, 0));
            var burn = new List<ThrustWindow> { new ThrustWindow { Ut = 100.0, Mass = 4.0 } };

            var flown = Provider.PropagateUnderThrust(seed, 1, burn, 100.0 + 600.0, 13);
            var conic = Provider.PropagateFromState(seed, 100.0 + 600.0, 13, PropagationCertification.CertifiedOnly);

            Assert.True(flown.Solved, flown.Refusal);
            for (var i = 0; i < 13; i++)
            {
                Assert.True((P(flown.States[i]) - P(conic.States[i])).Magnitude() < 0.01);
            }
        }

        [Fact]
        public void ABurnThroughPeriapsisGainsTheWorkItsForceDoes()
        {
            var seed = Seed(new Vector3d(Radius, 0, 0), new Vector3d(0, 2_900.0, 0));
            var burn = new List<ThrustWindow>
            {
                new ThrustWindow { Ut = 100.0, ForceY = 40.0, Mass = 4.0 },
            };

            var path = Provider.PropagateUnderThrust(seed, 1, burn, 100.0 + 20.0, 401);

            Assert.True(path.Solved, path.Refusal);
            var work = 0.0;
            for (var i = 1; i < path.States.Count; i++)
            {
                var a = path.States[i - 1];
                var b = path.States[i];
                work += 10.0 * (b.Y - a.Y);
            }
            Assert.Equal(Energy(path.States[0]) + work, Energy(path.States.Last()), 3);
        }

        [Fact]
        public void TheStockProviderKeepsTheUnderThrustContract()
        {
            var seed = Seed(new Vector3d(Radius, 0, 0), new Vector3d(0, 2_246.0, 0));
            var burn = new List<ThrustWindow>
            {
                new ThrustWindow { Ut = 100.0, ForceY = 60.0, Mass = 4.0, MassFlow = 17.0 },
                new ThrustWindow { Ut = 102.0, ForceY = 60.0, Mass = 3.966, MassFlow = 17.0 },
            };

            PropagationUnderThrustConformance.AssertPropagationUnderThrustContract(Provider, seed, 1, burn, 160.0);
        }

        [Fact]
        public void FarFromGravityABurnGivesTheRocketEquationsSpeed()
        {
            var seed = new PropagationSeed(
                new StateVector(new Vector3d(1e12, 0, 0), new Vector3d(0, 0, 0)), 1, 0.0, 1.0);
            var burn = new List<ThrustWindow>
            {
                new ThrustWindow { Ut = 0.0, ForceY = 60.0, Mass = 4.0, MassFlow = 20.0 },
                new ThrustWindow { Ut = 50.0, ForceY = 60.0, Mass = 3.0, MassFlow = 20.0 },
            };

            var path = Provider.PropagateUnderThrust(seed, 1, burn, 100.0, 3);

            Assert.True(path.Solved, path.Refusal);
            var expected = (60_000.0 / 20.0) * Math.Log(4.0 / 2.0);
            Assert.Equal(expected, path.States.Last().Vy, 3);
        }

        [Fact]
        public void ABurnThatUsesMoreMassThanTheCraftHasIsRefused()
        {
            var seed = Seed(new Vector3d(Radius, 0, 0), new Vector3d(0, 2_246.0, 0));
            var burn = new List<ThrustWindow>
            {
                new ThrustWindow { Ut = 100.0, ForceY = 40.0, Mass = 1.0, MassFlow = 100.0 },
            };

            var path = Provider.PropagateUnderThrust(seed, 1, burn, 100.0 + 60.0, 8);

            Assert.False(path.Solved);
            Assert.Empty(path.States);
            Assert.Equal("The burn uses more mass than the craft has.", path.Refusal);
        }

        [Fact]
        public void ABurnAboutAnotherBodyIsRefused()
        {
            var seed = Seed(new Vector3d(Radius, 0, 0), new Vector3d(0, 2_246.0, 0));
            var burn = new List<ThrustWindow> { new ThrustWindow { Ut = 100.0, ForceY = 1.0, Mass = 1.0 } };

            var path = Provider.PropagateUnderThrust(seed, 2, burn, 110.0, 8);

            Assert.False(path.Solved);
            Assert.False(string.IsNullOrEmpty(path.Refusal));
        }
    }
}
