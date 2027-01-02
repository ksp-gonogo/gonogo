using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Propagation
{
    /// <summary>
    /// The shape of the body tree between two points in it: climb from one to the
    /// common ancestor, then descend to the other.
    ///
    /// <para>Topology only. It says which bodies lie on the path and in what order,
    /// and says nothing about whether their elements can be solved or how big they
    /// are to a radio wave, because its two callers want different answers to both.
    /// <see cref="KeplerProvider"/> walks the path summing conics and so needs every
    /// link to be a bound one; the visibility side walks the same path to pick
    /// occluders and does not care what any of them orbits on.</para>
    ///
    /// <para>Shared rather than written twice for the obvious reason: two walks over
    /// the same parent pointers are free to disagree about the shape of the
    /// hierarchy, and a disagreement there is a position error of whole planetary
    /// radii that still looks like a plausible number.</para>
    /// </summary>
    public static class BodyHierarchy
    {
        /// <summary>
        /// <paramref name="index"/> and every body above it, nearest first, root
        /// last. Null when the index is out of range or the parent pointers loop,
        /// which a malformed table can do and which must not hang a sweep.
        /// </summary>
        public static List<int>? AncestorsOf(int index, IReadOnlyList<SystemBody>? bodies)
        {
            if (bodies == null || index < 0 || index >= bodies.Count)
            {
                return null;
            }

            var chain = new List<int>();
            var walker = index;
            var guard = bodies.Count + 1;
            while (walker >= 0 && guard-- > 0)
            {
                if (walker >= bodies.Count)
                {
                    return null;
                }
                chain.Add(walker);
                walker = bodies[walker].ParentIndex;
            }
            return guard > 0 ? chain : null;
        }

        /// <summary>
        /// The nearest body that is, or is above, both <paramref name="a"/> and
        /// <paramref name="b"/>, or null when no path joins them.
        /// </summary>
        public static int? SharedBy(int a, int b, IReadOnlyList<SystemBody>? bodies)
        {
            if (!TryPathBetween(a, b, bodies, out var climb, out _))
            {
                return null;
            }
            return climb.Count == 0 ? a : bodies![climb[climb.Count - 1]].ParentIndex;
        }

        /// <summary>
        /// The path from <paramref name="fromIndex"/> to <paramref name="toIndex"/>,
        /// split at their common ancestor.
        ///
        /// <para><paramref name="climb"/> is the bodies strictly below the ancestor
        /// on the from branch, nearest <paramref name="fromIndex"/> first. Walking
        /// past one of these subtracts its own orbit, because the frame sits on the
        /// far side of it. <paramref name="descend"/> is the bodies strictly below
        /// the ancestor on the to branch, nearest the ancestor first, each of which
        /// adds its own orbit.</para>
        ///
        /// <para>Both lists empty means the two are the same body. False means there
        /// is no path at all: different systems, or a malformed hierarchy.</para>
        /// </summary>
        public static bool TryPathBetween(
            int fromIndex,
            int toIndex,
            IReadOnlyList<SystemBody>? bodies,
            out List<int> climb,
            out List<int> descend)
        {
            climb = new List<int>();
            descend = new List<int>();
            return TryFillPathBetween(fromIndex, toIndex, bodies, climb, descend);
        }

        /// <summary>
        /// <see cref="TryPathBetween"/> into lists the caller keeps, which are
        /// emptied first and left empty when there is no path. Allocates nothing
        /// once the lists have grown to the longest path asked of them.
        /// </summary>
        internal static bool TryFillPathBetween(
            int fromIndex, int toIndex, IReadOnlyList<SystemBody>? bodies, List<int> climb, List<int> descend)
        {
            climb.Clear();
            descend.Clear();

            if (bodies == null
                || fromIndex < 0 || fromIndex >= bodies.Count
                || toIndex < 0 || toIndex >= bodies.Count)
            {
                return false;
            }
            if (fromIndex == toIndex)
            {
                return true;
            }

            var fromDepth = DepthOf(fromIndex, bodies);
            var toDepth = DepthOf(toIndex, bodies);
            if (fromDepth == null || toDepth == null)
            {
                return false;
            }

            var from = fromIndex;
            var to = toIndex;
            var ahead = fromDepth.Value - toDepth.Value;
            while (from != to)
            {
                if (ahead >= 0)
                {
                    climb.Add(from);
                    from = bodies[from].ParentIndex;
                }
                if (ahead <= 0)
                {
                    descend.Add(to);
                    to = bodies[to].ParentIndex;
                }
                ahead -= Math.Sign(ahead);
                if (from < 0 || to < 0)
                {
                    climb.Clear();
                    descend.Clear();
                    return false;
                }
            }
            descend.Reverse();
            return true;
        }

        /*
         * How many bodies are on the branch from this one to its root, both counted, or null
         * when a parent pointer leaves the table or the pointers loop, which must not hang a sweep.
         */
        private static int? DepthOf(int index, IReadOnlyList<SystemBody> bodies)
        {
            var depth = 0;
            for (var walker = index; walker >= 0; walker = bodies[walker].ParentIndex)
            {
                if (walker >= bodies.Count || depth == bodies.Count)
                {
                    return null;
                }
                depth++;
            }
            return depth;
        }
    }
}
