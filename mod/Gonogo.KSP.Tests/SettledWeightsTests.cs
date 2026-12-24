using System;
using System.Collections.Generic;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The drag cube weights a craft's fingerprint is taken from, which the game
    /// moves on every frame for a panel that turns to the sun.
    /// </summary>
    public class SettledWeightsTests
    {
        /// <summary>The weights the game gives an extended tracking panel's three cubes with its pivot at this heading.</summary>
        private static float[] Panel(double degrees)
        {
            var angle = (float)Math.Abs(Math.Sin(degrees * Math.PI / 180.0));
            return new[] { 0f, angle, 1f - angle };
        }

        /// <summary>How many times the craft is read over these samples of its cubes' weights.</summary>
        private static int Reads(IEnumerable<float[]> samples)
        {
            var settled = new SettledWeights();
            var held = new HeldFlightModel();
            var reads = 0;
            foreach (var weights in samples)
            {
                var key = new FlightModelKey();
                settled.Begin();
                foreach (var weight in weights)
                {
                    key.Add((double)settled.Next(weight));
                }
                held.Take(
                    key.Value,
                    () =>
                    {
                        reads++;
                        return new Dictionary<string, object?>();
                    },
                    0);
            }
            return reads;
        }

        private static IEnumerable<float[]> Turning(double from, double step, int samples)
        {
            for (var i = 0; i < samples; i++)
            {
                yield return Panel(from + step * i);
            }
        }

        [Fact]
        public void APanelCreepingAfterTheSunIsReadOnce()
        {
            Assert.Equal(1, Reads(Turning(40, 0.0005, 700)));
        }

        [Fact]
        public void APanelRockingAcrossAnyWeightIsReadOnce()
        {
            for (var around = 0.0; around <= 90.0; around += 0.05)
            {
                var rocking = new List<float[]> { Panel(around) };
                for (var i = 0; i < 20; i++)
                {
                    rocking.Add(Panel(around + (i % 2 == 0 ? 0.02 : -0.02)));
                }
                Assert.InRange(Reads(rocking), 1, 2);
            }
        }

        [Fact]
        public void APanelTurnedRightRoundIsReadAsItsDragMoves()
        {
            Assert.InRange(Reads(Turning(0, 0.05, 1800)), 80, 101);
        }

        [Fact]
        public void TheWeightAnsweredIsNeverFarFromTheLiveOne()
        {
            var settled = new SettledWeights();
            for (var degrees = 0.0; degrees < 720.0; degrees += 0.13)
            {
                settled.Begin();
                foreach (var weight in Panel(degrees))
                {
                    Assert.InRange(settled.Next(weight) - weight, -SettledWeights.Tolerance, SettledWeights.Tolerance);
                }
            }
        }

        [Fact]
        public void ADeploymentIsReadAgainWhenItEnds()
        {
            var settled = new SettledWeights();
            var answered = 0f;
            foreach (var deployed in new[] { 0f, 0.4f, 0.995f, 1f })
            {
                settled.Begin();
                answered = settled.Next(deployed);
            }

            Assert.Equal(1f, answered);
        }

        [Fact]
        public void ALostPartLeavesTheNextOnesWeightItsOwn()
        {
            var settled = new SettledWeights();
            settled.Begin();
            settled.Next(0.2f);
            settled.Next(0.7f);

            settled.Begin();

            Assert.Equal(0.7f, settled.Next(0.7f));
        }
    }
}
