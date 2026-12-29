using System;
using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>
    /// The inertia of a part whose solid shapes are filled evenly, as the physics
    /// engine works it out for a body from its colliders.
    /// </summary>
    internal static class SolidInertia
    {
        /// <summary>
        /// The tensor's xx, yy, zz, xy, xz and yz about the shapes' shared centre
        /// for each tonne of mass (m²), or null when no shape encloses any volume.
        /// Each shape is convex: its points as x, y, z in turn, and its triangles
        /// as three point indices each.
        /// </summary>
        public static double[]? PerTonne(IReadOnlyList<(float[] Positions, int[] Triangles)> solids)
        {
            var volume = 0.0;
            var first = new double[3];
            var second = new double[3, 3];
            foreach (var (positions, triangles) in solids)
            {
                var inside = Middle(positions);
                for (var i = 0; i + 2 < triangles.Length; i += 3)
                {
                    AddTetrahedron(positions, triangles, i, inside, ref volume, first, second);
                }
            }

            if (volume <= 1e-12)
            {
                return null;
            }

            double Spread(int r, int c) => (second[r, c] / volume) - (first[r] / volume * (first[c] / volume));
            var all = Spread(0, 0) + Spread(1, 1) + Spread(2, 2);
            return new[] { all - Spread(0, 0), all - Spread(1, 1), all - Spread(2, 2), -Spread(0, 1), -Spread(0, 2), -Spread(1, 2) };
        }

        private static double[] Middle(float[] positions)
        {
            var middle = new double[3];
            for (var i = 0; i < positions.Length; i++)
            {
                middle[i % 3] += positions[i] / (positions.Length / 3.0);
            }

            return middle;
        }

        /* The volume between a triangle and a point inside a convex solid never overlaps another's, whichever way round the triangle is wound. */
        private static void AddTetrahedron(float[] positions, int[] triangles, int at, double[] inside, ref double volume, double[] first, double[,] second)
        {
            var corners = new double[4, 3];
            for (var axis = 0; axis < 3; axis++)
            {
                corners[3, axis] = inside[axis];
                for (var corner = 0; corner < 3; corner++)
                {
                    corners[corner, axis] = positions[(triangles[at + corner] * 3) + axis];
                }
            }

            double Edge(int corner, int axis) => corners[corner, axis] - inside[axis];
            var filled = Math.Abs(
                (Edge(0, 0) * ((Edge(1, 1) * Edge(2, 2)) - (Edge(1, 2) * Edge(2, 1))))
                - (Edge(0, 1) * ((Edge(1, 0) * Edge(2, 2)) - (Edge(1, 2) * Edge(2, 0))))
                + (Edge(0, 2) * ((Edge(1, 0) * Edge(2, 1)) - (Edge(1, 1) * Edge(2, 0))))) / 6.0;
            volume += filled;
            for (var r = 0; r < 3; r++)
            {
                var sum = corners[0, r] + corners[1, r] + corners[2, r] + corners[3, r];
                first[r] += filled * sum / 4.0;
                for (var c = 0; c < 3; c++)
                {
                    var across = corners[0, c] + corners[1, c] + corners[2, c] + corners[3, c];
                    var squares = 0.0;
                    for (var corner = 0; corner < 4; corner++)
                    {
                        squares += corners[corner, r] * corners[corner, c];
                    }

                    second[r, c] += filled * ((sum * across) + squares) / 20.0;
                }
            }
        }
    }
}
