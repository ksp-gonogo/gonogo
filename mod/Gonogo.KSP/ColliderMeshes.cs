using System;
using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>
    /// The solid a box, sphere or capsule collider stands for, as points and
    /// triangles in the collider's own frame, so every kind of collider reaches
    /// the wire as the one convex mesh form.
    /// </summary>
    internal static class ColliderMeshes
    {
        /* Sides to a round collider's rings: its flats fall 3.4% short of the true radius at most. */
        private const int Sides = 12;

        private static readonly int[] BoxTriangles =
        {
            0, 2, 6, 0, 6, 4,
            1, 5, 7, 1, 7, 3,
            0, 4, 5, 0, 5, 1,
            2, 3, 7, 2, 7, 6,
            0, 1, 3, 0, 3, 2,
            4, 6, 7, 4, 7, 5,
        };

        /// <summary>Whether a collider stops what meets it once its craft is in flight.</summary>
        public static bool IsSolid(bool trigger, bool mainCollider, bool inEditor) =>
            /* The game makes every part's main collider a trigger as the part is created, and solid again only once it starts in flight. */
            !trigger || (mainCollider && inEditor);

        /// <summary>A box of <paramref name="size"/> about <paramref name="centre"/>: eight corners, twelve triangles.</summary>
        public static (float[] Positions, int[] Triangles) Box(float[] centre, float[] size)
        {
            var positions = new float[24];
            for (var corner = 0; corner < 8; corner++)
            {
                for (var axis = 0; axis < 3; axis++)
                {
                    var side = (corner >> axis & 1) == 1 ? 0.5f : -0.5f;
                    positions[corner * 3 + axis] = centre[axis] + side * size[axis];
                }
            }
            return (positions, (int[])BoxTriangles.Clone());
        }

        /// <summary>
        /// A capsule about <paramref name="centre"/> along the axis numbered
        /// <paramref name="direction"/> (0 x, 1 y, 2 z), <paramref name="height"/>
        /// from end to end. A height of twice the radius or less is a sphere.
        /// </summary>
        public static (float[] Positions, int[] Triangles) Capsule(float[] centre, float radius, float height, int direction)
        {
            var straight = Math.Max(0f, height / 2f - radius);
            var rings = new List<(float Along, float Radius)>();
            var tilt = (float)Math.Sqrt(0.5);
            rings.Add((-straight - radius * tilt, radius * tilt));
            rings.Add((-straight, radius));
            if (straight > 0f)
            {
                rings.Add((straight, radius));
            }
            rings.Add((straight + radius * tilt, radius * tilt));

            var along = direction < 0 || direction > 2 ? 1 : direction;
            var across = (along + 1) % 3;
            var third = (along + 2) % 3;
            var positions = new float[(rings.Count * Sides + 2) * 3];
            void Put(int index, float a, float b, float c)
            {
                positions[index * 3 + along] = centre[along] + a;
                positions[index * 3 + across] = centre[across] + b;
                positions[index * 3 + third] = centre[third] + c;
            }

            for (var ring = 0; ring < rings.Count; ring++)
            {
                for (var side = 0; side < Sides; side++)
                {
                    var angle = 2.0 * Math.PI * side / Sides;
                    Put(ring * Sides + side, rings[ring].Along, rings[ring].Radius * (float)Math.Cos(angle), rings[ring].Radius * (float)Math.Sin(angle));
                }
            }
            var low = rings.Count * Sides;
            var high = low + 1;
            Put(low, -straight - radius, 0f, 0f);
            Put(high, straight + radius, 0f, 0f);

            var triangles = new List<int>();
            for (var side = 0; side < Sides; side++)
            {
                var next = (side + 1) % Sides;
                triangles.AddRange(new[] { low, next, side });
                for (var ring = 0; ring + 1 < rings.Count; ring++)
                {
                    var a = ring * Sides + side;
                    var b = ring * Sides + next;
                    var c = (ring + 1) * Sides + side;
                    var d = (ring + 1) * Sides + next;
                    triangles.AddRange(new[] { a, b, d, a, d, c });
                }
                var top = (rings.Count - 1) * Sides;
                triangles.AddRange(new[] { high, top + side, top + next });
            }
            return (positions, triangles.ToArray());
        }
    }
}
