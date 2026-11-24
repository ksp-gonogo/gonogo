using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Xunit;

namespace Sitrep.Propagation.Tests
{
    /// <summary>
    /// The instants a spaced path is asked at, and the closed-form answer at them.
    /// </summary>
    public class PathInstantsTests
    {
        private const double Mu = 3.5316e12;

        private static readonly KeplerProvider Provider = new KeplerProvider();

        private static PropagationSeed SeedOn(OrbitElements orbit, double ut)
        {
            var target = PropagationTarget.Vessel("craft", 1, orbit);
            return new PropagationSeed(Provider.Solve(target, ut), 1, ut, Mu);
        }

        /// <summary>The longest gap between neighbouring points over the shortest.</summary>
        private static double ChordRatio(PropagationSeed seed, IReadOnlyList<double> uts)
        {
            var path = ((IPropagationStatesAt)Provider).StatesAt(seed, 1, uts, PropagationCertification.Unbounded);
            Assert.True(path.Solved, path.Refusal);
            var chords = path.States.Zip(path.States.Skip(1), (a, b) =>
                new Vector3d(b.X - a.X, b.Y - a.Y, b.Z - a.Z).Magnitude()).ToList();
            return chords.Max() / chords.Min();
        }

        [Fact]
        public void AnEccentricOrbitGetsItsPointsAsEvenlyAlongItAsThroughItsTime()
        {
            var orbit = new OrbitElements(5_000_000.0, 0.7, 0.3, 1.0, 2.0, 2.5, 0.0, Mu);
            var period = 2.0 * Math.PI * Math.Sqrt(Math.Pow(orbit.Sma, 3) / Mu);
            var seed = SeedOn(orbit, 0.0);

            var byAnomaly = PathInstants.EvenInAnomaly(seed.State, Mu, 0.0, 10.0, period, 120);
            var byTime = PathInstants.EvenInTime(10.0, period, 120);

            Assert.True(ChordRatio(seed, byAnomaly) < 1.5, $"by anomaly {ChordRatio(seed, byAnomaly)}");
            Assert.True(ChordRatio(seed, byTime) > 5.0, $"by time {ChordRatio(seed, byTime)}");
        }

        [Theory]
        [InlineData(5_000_000.0, 0.7)]
        [InlineData(700_000.0, 0.0)]
        [InlineData(-2_000_000.0, 1.4)]
        public void TheInstantsRiseFromTheStartAskedToTheEndAsked(double sma, double ecc)
        {
            var seed = SeedOn(new OrbitElements(sma, ecc, 0.2, 0.4, 0.6, 0.3, 100.0, Mu), 100.0);

            var uts = PathInstants.EvenInAnomaly(seed.State, Mu, 100.0, 250.0, 3_250.0, 64);

            Assert.Equal(64, uts.Count);
            Assert.Equal(250.0, uts[0]);
            Assert.Equal(3_250.0, uts[uts.Count - 1]);
            for (var i = 1; i < uts.Count; i++)
            {
                Assert.True(uts[i] > uts[i - 1], $"instant {i} at {uts[i]} after {uts[i - 1]}");
            }
        }

        [Fact]
        public void ACircularOrbitHasNoAnomalyToSpreadBySoItsPointsAreEvenInTime()
        {
            var seed = new PropagationSeed(
                new StateVector(new Vector3d(700_000.0, 0.0, 0.0), new Vector3d(0.0, Math.Sqrt(Mu / 700_000.0), 0.0)), 1, 0.0, Mu);

            Assert.Equal(
                PathInstants.EvenInTime(0.0, 600.0, 7),
                PathInstants.EvenInAnomaly(seed.State, Mu, 0.0, 0.0, 600.0, 7));
        }

        [Fact]
        public void TheStatesAtTheInstantsAreTheConicThroughTheSeed()
        {
            var orbit = new OrbitElements(1_500_000.0, 0.3, 0.5, 1.1, 2.2, 3.3, 100.0, Mu);
            var target = PropagationTarget.Vessel("craft", 1, orbit);
            var seed = SeedOn(orbit, 100.0);
            var uts = new[] { 100.0, 400.0, 2_000.0, 9_000.0 };

            var path = ((IPropagationStatesAt)Provider).StatesAt(seed, 1, uts, PropagationCertification.CertifiedOnly);

            Assert.True(path.Solved, path.Refusal);
            Assert.Equal(uts, path.States.Select(s => s.Ut));
            foreach (var point in path.States)
            {
                var expected = Provider.Solve(target, point.Ut).Position;
                var off = new Vector3d(point.X - expected.X, point.Y - expected.Y, point.Z - expected.Z);
                Assert.True(off.Magnitude() < 1e-3, "off by " + off.Magnitude() + " m at " + point.Ut);
            }
        }

        [Fact]
        public void TheProviderKeepsTheSeamsConformance()
        {
            var orbit = new OrbitElements(1_500_000.0, 0.3, 0.5, 1.1, 2.2, 3.3, 100.0, Mu);
            var seed = SeedOn(orbit, 100.0);
            Sitrep.Contract.TestSupport.PropagationStatesAtConformance.AssertPropagationStatesAtContract(
                Provider, seed, 1, new[] { 100.0, 400.0, 2_000.0, 9_000.0 });
        }

        [Fact]
        public void AnInstantBeforeTheSeedIsRefused()
        {
            var seed = SeedOn(new OrbitElements(700_000.0, 0.1, 0.0, 0.0, 0.0, 0.0, 100.0, Mu), 100.0);

            var path = ((IPropagationStatesAt)Provider).StatesAt(seed, 1, new[] { 50.0, 200.0 }, PropagationCertification.Unbounded);

            Assert.False(path.Solved);
            Assert.False(string.IsNullOrEmpty(path.Refusal));
        }
    }
}
