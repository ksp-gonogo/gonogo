using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class SolidInertiaTests
    {
        private static (float[] Positions, int[] Triangles) Box(float x, float y, float z, float dx = 0f, float dy = 0f, float dz = 0f) =>
            ColliderMeshes.Box(new[] { dx, dy, dz }, new[] { x, y, z });

        private static double[] Of(params (float[] Positions, int[] Triangles)[] solids) =>
            SolidInertia.PerTonne(solids) ?? throw new InvalidOperationException("no volume");

        [Fact]
        public void ABoxHasTheInertiaOfAnEvenBoxWhereverItSits()
        {
            var expected = new[] { (4.0 + 9.0) / 12.0, (1.0 + 9.0) / 12.0, (1.0 + 4.0) / 12.0, 0.0, 0.0, 0.0 };
            foreach (var box in new[] { Box(1f, 2f, 3f), Box(1f, 2f, 3f, 5f, -7f, 2f) })
            {
                Assert.All(Of(box).Zip(expected, (got, want) => Math.Abs(got - want)), off => Assert.True(off < 1e-4));
            }
        }

        [Fact]
        public void TwoHalvesOfABoxAreTheWholeBox()
        {
            var whole = Of(Box(2f, 2f, 2f));
            var halves = Of(Box(2f, 1f, 2f, 0f, 0.5f, 0f), Box(2f, 1f, 2f, 0f, -0.5f, 0f));
            Assert.All(halves.Zip(whole, (got, want) => Math.Abs(got - want)), off => Assert.True(off < 1e-5));
        }

        [Fact]
        public void TheWindingOfATriangleDoesNotMatter()
        {
            var (positions, triangles) = Box(1f, 2f, 3f);
            var turned = triangles.ToArray();
            (turned[0], turned[1]) = (turned[1], turned[0]);
            Assert.Equal(Of((positions, triangles)), Of((positions, turned)));
        }

        /* A 1.2 m by 0.35 m computer core, which the game holds at 0.0987, 0.1771 and 0.0987 in flight. */
        [Fact]
        public void ACoresCylinderHasTheInertiaTheGameHoldsForItInFlight()
        {
            const int sides = 20;
            var positions = new List<float>();
            foreach (var y in new[] { -0.1751f, 0.1751f })
            {
                for (var i = 0; i < sides; i++)
                {
                    var turn = 2.0 * Math.PI * i / sides;
                    positions.AddRange(new[] { (float)(0.6001 * Math.Cos(turn)), y, (float)(0.6001 * Math.Sin(turn)) });
                }
            }

            var triangles = new List<int>();
            for (var i = 0; i < sides; i++)
            {
                var next = (i + 1) % sides;
                triangles.AddRange(new[] { i, next, sides + i, next, sides + next, sides + i });
                if (i > 1)
                {
                    triangles.AddRange(new[] { 0, i - 1, i, sides, sides + i - 1, sides + i });
                }
            }

            var got = Of((positions.ToArray(), triangles.ToArray()));
            Assert.Equal(0.0987, got[0], 3);
            Assert.Equal(0.1771, got[1], 3);
            Assert.Equal(0.0987, got[2], 3);
        }

        [Fact]
        public void NoShapeWithAnyVolumeHasNoInertia()
        {
            Assert.Null(SolidInertia.PerTonne(new List<(float[], int[])>()));
            Assert.Null(SolidInertia.PerTonne(new[] { (new float[] { 0, 0, 0, 1, 0, 0, 0, 1, 0 }, new[] { 0, 1, 2 }) }));
        }
    }
}
