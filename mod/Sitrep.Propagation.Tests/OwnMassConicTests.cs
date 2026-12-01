using System;
using Sitrep.Contract;
using Xunit;

namespace Sitrep.Propagation.Tests
{
    /// <summary>
    /// A body's conic restated about both masses: the state at the instant asked
    /// stays where it was, and so does the plane.
    /// </summary>
    public class OwnMassConicTests
    {
        private const double KerbinMu = 3.5316000e12;
        private const double MunMu = 6.5138398e10;
        private const double SampleUt = 5_000_000.0;

        public static TheoryData<double, double, double, double, double> Orbits => new()
        {
            { 12_000_000.0, 0.0, 0.0, 1.7, KerbinMu },
            { 12_000_000.0, 0.3, 0.4, 0.2, KerbinMu },
            { 47_000_000.0, 0.03, 0.1, 5.9, KerbinMu },
            { 3_200_000.0, 0.9, 2.8, 3.1, 301363211975.098 },
        };

        [Theory]
        [MemberData(nameof(Orbits))]
        public void TheStateAtTheInstantAndThePlaneDoNotMove(
            double sma, double ecc, double inc, double meanAnomaly, double primaryMu)
        {
            var stock = new OrbitElements(sma, ecc, inc, 1.1, 2.3, meanAnomaly, SampleUt - 400.0, primaryMu);
            var ownMu = primaryMu * 0.0184;

            var restated = OwnMassConic.About(stock, ownMu, SampleUt);

            Assert.NotNull(restated);
            var orbit = restated!.Value;
            Assert.Equal(primaryMu + ownMu, orbit.Mu);
            Assert.Equal(stock.Inc, orbit.Inc);
            Assert.Equal(stock.Lan, orbit.Lan);
            Assert.Equal(SampleUt, orbit.Epoch);

            var was = KeplerProvider.StateFrom(stock, SampleUt);
            var now = KeplerProvider.StateFrom(orbit, SampleUt);
            Assert.True(Gap(was.Position, now.Position) < 1e-5, "position moved " + Gap(was.Position, now.Position));
            Assert.True(Gap(was.Velocity, now.Velocity) < 1e-8, "velocity moved " + Gap(was.Velocity, now.Velocity));
        }

        [Fact]
        public void TheMunGoesRoundSoonerAboutBothMasses()
        {
            var stock = new OrbitElements(12_000_000.0, 0.0, 0.0, 0.0, 0.0, 1.7, SampleUt, KerbinMu);

            var orbit = OwnMassConic.About(stock, MunMu, SampleUt)!.Value;

            Assert.True(orbit.Sma < stock.Sma);
            Assert.True(Period(orbit) < Period(stock));
        }

        [Theory]
        [InlineData(double.NaN)]
        [InlineData(double.PositiveInfinity)]
        [InlineData(0.0)]
        [InlineData(-1.0)]
        public void AMassThatIsNotOneLeavesNothingToRestate(double ownMu)
        {
            var stock = new OrbitElements(12_000_000.0, 0.0, 0.0, 0.0, 0.0, 1.7, SampleUt, KerbinMu);

            Assert.Null(OwnMassConic.About(stock, ownMu, SampleUt));
        }

        [Theory]
        [InlineData(-12_000_000.0, 1.4, KerbinMu)]
        [InlineData(12_000_000.0, 1.0, KerbinMu)]
        [InlineData(12_000_000.0, 0.1, 0.0)]
        [InlineData(double.NaN, 0.1, KerbinMu)]
        public void AnOrbitThatDoesNotCloseIsLeftAlone(double sma, double ecc, double mu)
        {
            var stock = new OrbitElements(sma, ecc, 0.0, 0.0, 0.0, 1.7, SampleUt, mu);

            Assert.Null(OwnMassConic.About(stock, MunMu, SampleUt));
        }

        private static double Period(OrbitElements o) => 2.0 * Math.PI * Math.Sqrt(o.Sma * o.Sma * o.Sma / o.Mu);

        private static double Gap(Vector3d a, Vector3d b)
        {
            var x = a.X - b.X;
            var y = a.Y - b.Y;
            var z = a.Z - b.Z;
            return Math.Sqrt((x * x) + (y * y) + (z * z));
        }
    }
}
