using System;
using Gonogo.KSP;
using Xunit;
using V = Sitrep.Contract.Vector3d;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// A placed craft is where its orbit puts it at the stamp, not where the game last
    /// moved it. The figures are Deck run 571's: a craft in low Kerbin orbit at 2269 m/s,
    /// read one physics tick (0.0182 s) after the step its position came from.
    /// </summary>
    public class PlacementPositionTests
    {
        private const double Radius = 700_000.0;
        private const double Speed = 2269.0;
        private const double Tick = 0.0182;

        /// <summary>A circular orbit about the origin that covers <see cref="Speed"/> metres a second.</summary>
        private static V Orbit(double ut)
        {
            var angle = Speed * ut / Radius;
            return new V { X = Radius * Math.Cos(angle), Y = Radius * Math.Sin(angle), Z = 0.0 };
        }

        private static double Apart(V a, V b) =>
            Math.Sqrt(((a.X - b.X) * (a.X - b.X)) + ((a.Y - b.Y) * (a.Y - b.Y)) + ((a.Z - b.Z) * (a.Z - b.Z)));

        [Fact]
        public void APositionOneTickBehindTheStampIsPlacedWhereTheOrbitIsAtTheStamp()
        {
            var stamp = 1_000.0;
            var fromTheLastStep = Orbit(stamp - Tick);

            // Taken as reported it is a tick of orbital speed away from the plan's own place for the craft.
            Assert.InRange(Apart(fromTheLastStep, Orbit(stamp)), 40.0, 42.5);

            var placed = PlacementPosition.At(fromTheLastStep, Orbit, stamp, Speed, Tick);

            Assert.Equal(0.0, Apart(placed, Orbit(stamp)));
        }

        [Fact]
        public void UnderWarpAStepIsLongerSoTheLagItExplainsIsLongerToo()
        {
            var stamp = 5_000.0;
            var step = Tick * 100.0;
            var staleByWarp = Orbit(stamp - step);

            var placed = PlacementPosition.At(staleByWarp, Orbit, stamp, Speed, step);

            Assert.Equal(0.0, Apart(placed, Orbit(stamp)));
        }

        [Fact]
        public void APositionMoreThanAStepBehindIsLeftAsReported()
        {
            var twoSteps = Orbit(100.0 - (2 * Tick));

            var placed = PlacementPosition.At(twoSteps, Orbit, 100.0, Speed, Tick);

            Assert.Equal(twoSteps, placed);
        }

        [Fact]
        public void APositionNowhereNearTheOrbitIsLeftAsReported()
        {
            var elsewhere = new V { X = 9_000_000.0, Y = 1.0, Z = 2.0 };

            var placed = PlacementPosition.At(elsewhere, Orbit, 100.0, Speed, Tick);

            Assert.Equal(elsewhere, placed);
        }

        [Fact]
        public void ACraftThatIsNotMovingIsLeftWhereTheGameHasIt()
        {
            var reported = new V { X = Radius, Y = 3.0, Z = 0.0 };

            var placed = PlacementPosition.At(reported, _ => new V { X = Radius, Y = 0.0, Z = 0.0 }, 100.0, 0.0, Tick);

            Assert.Equal(reported, placed);
        }

        [Fact]
        public void TheOrbitIsAskedAtTheStampAndNowhereElse()
        {
            var asked = new System.Collections.Generic.List<double>();
            PlacementPosition.At(Orbit(499.0), ut => { asked.Add(ut); return Orbit(ut); }, 500.0, Speed, Tick);

            Assert.Equal(new[] { 500.0 }, asked.ToArray());
        }

        [Fact]
        public void TheGapToTheOrbitIsTheDistanceCoveredInTheLag()
        {
            var gap = PlacementPosition.GapTo(Orbit(1_000.0 - Tick), Orbit, 1_000.0);

            Assert.InRange(gap, Speed * Tick * 0.99, Speed * Tick * 1.01);
        }
    }
}
