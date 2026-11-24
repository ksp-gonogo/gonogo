using System;
using Sitrep.Contract;
using Xunit;
using Xunit.Abstractions;

namespace Sitrep.Propagation.Tests
{
    /// <summary>
    /// The next closest approach a client could find from the stock provider's own
    /// sampled paths, refined by asking the provider where each craft is, agrees
    /// with the figure the provider puts on the wire.
    /// </summary>
    public class ClosestApproachFromPathsTests
    {
        private const int Kerbin = 1;
        private const double Mu = 3.5316e12;
        private const double SampleCount = 720;
        /// <summary>The refinement stops once the instant is bracketed this closely, in seconds.</summary>
        private const double TimePrecision = 0.1;
        /// <summary>How close the refined figure must come to the wire's, in metres and seconds.</summary>
        private const double MetresAgreed = 1.0;
        private const double SecondsAgreed = 0.1;

        private readonly ITestOutputHelper _output;

        public ClosestApproachFromPathsTests(ITestOutputHelper output) => _output = output;

        private static readonly PropagationFrame Frame = PropagationFrame.CentredOn(Kerbin);

        private static PropagationTarget Craft(string id, OrbitElements orbit) =>
            PropagationTarget.Vessel(id, Kerbin, orbit);

        /* Where the provider says the craft is at `ut`, by a path asked from its seed to exactly then. */
        private static Vector3d AskAt(KeplerProvider provider, PropagationSeed seed, double ut)
        {
            if (Math.Abs(ut - seed.Ut) < 1e-9)
            {
                return seed.State.Position;
            }
            var path = provider.PropagateFromState(seed, ut, 2, PropagationCertification.CertifiedOnly);
            Assert.True(path.Solved);
            var last = path.States[path.States.Count - 1];
            return new Vector3d(last.X, last.Y, last.Z);
        }

        private static double Apart(Vector3d a, Vector3d b) => (a - b).Magnitude();

        [Theory]
        [InlineData(700_000.0, 0.004, 0.002, 705_000.0, 0.03)]
        [InlineData(690_000.0, 0.010, 0.010, 712_000.0, 0.25)]
        [InlineData(700_000.0, 0.001, 0.000, 700_500.0, 0.002)]
        public void TheSampledPathsRefinedByProviderAsksMeetTheWiresFigure(
            double chaserSma, double chaserEcc, double inclination, double targetSma, double lead)
        {
            var provider = new KeplerProvider();
            var chaserOrbit = new OrbitElements(chaserSma, chaserEcc, inclination, 0.3, 0.7, 1.0, 0.0, Mu);
            var targetOrbit = new OrbitElements(targetSma, 0.0, 0.0, 0.0, 0.0, 1.0 + 0.3 + 0.7 + lead, 0.0, Mu);
            var chaser = Craft("chaser", chaserOrbit);
            var target = Craft("target", targetOrbit);
            const double from = 0.0;
            var to = 3.0 * 2.0 * Math.PI * Math.Sqrt(Math.Pow(targetSma, 3) / Mu);

            var wire = provider.SolveClosestApproach(chaser, target, Frame, from, to);
            Assert.NotNull(wire);

            var chaserSeed = new PropagationSeed(provider.Solve(chaser, Frame, from), Kerbin, from, Mu);
            var targetSeed = new PropagationSeed(provider.Solve(target, Frame, from), Kerbin, from, Mu);
            var count = (int)SampleCount;
            var chaserPath = provider.PropagateFromState(chaserSeed, to, count, PropagationCertification.CertifiedOnly);
            var targetPath = provider.PropagateFromState(targetSeed, to, count, PropagationCertification.CertifiedOnly);
            Assert.Equal(chaserPath.States.Count, targetPath.States.Count);

            /*
             * The next closest approach, as the wire means it: the first sample where the
             * separation stops falling. Then a golden-section search between its
             * neighbours, each probe a provider ask.
             */
            var apartAt = new double[chaserPath.States.Count];
            for (var i = 0; i < apartAt.Length; i++)
            {
                var c = chaserPath.States[i];
                var t = targetPath.States[i];
                apartAt[i] = Math.Sqrt(Math.Pow(c.X - t.X, 2) + Math.Pow(c.Y - t.Y, 2) + Math.Pow(c.Z - t.Z, 2));
            }
            var best = 1;
            while (best < apartAt.Length - 1 && apartAt[best + 1] < apartAt[best])
            {
                best++;
            }
            var bestApart = apartAt[best];
            var low = chaserPath.States[Math.Max(0, best - 1)].Ut;
            var high = chaserPath.States[Math.Min(chaserPath.States.Count - 1, best + 1)].Ut;
            double ApartAt(double ut) =>
                Apart(AskAt(provider, chaserSeed, ut), AskAt(provider, targetSeed, ut));
            var golden = (Math.Sqrt(5.0) - 1.0) / 2.0;
            var a = high - golden * (high - low);
            var b = low + golden * (high - low);
            var fa = ApartAt(a);
            var fb = ApartAt(b);
            var asks = 2;
            while (high - low > TimePrecision)
            {
                if (fa < fb)
                {
                    high = b;
                    b = a;
                    fb = fa;
                    a = high - golden * (high - low);
                    fa = ApartAt(a);
                }
                else
                {
                    low = a;
                    a = b;
                    fa = fb;
                    b = low + golden * (high - low);
                    fb = ApartAt(b);
                }
                asks++;
            }
            var refinedUt = (low + high) / 2.0;
            var refinedApart = ApartAt(refinedUt);

            var seconds = refinedUt - wire!.Time;
            var metres = refinedApart - wire.Distance;
            _output.WriteLine(
                $"wire {wire.Distance:F3} m at {wire.Time:F3} s; sampled minimum {bestApart:F3} m; "
                + $"refined {refinedApart:F3} m at {refinedUt:F3} s after {asks} asks; "
                + $"difference {metres:F3} m and {seconds:F3} s");
            Assert.InRange(Math.Abs(seconds), 0.0, SecondsAgreed);
            Assert.InRange(Math.Abs(metres), 0.0, MetresAgreed);
        }
    }
}
