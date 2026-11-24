using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="ICommsEditorLinks"/> promises, for an implementer to run
    /// against their own backend: the reach of each ground station from the craft
    /// in the vehicle editor is a finite distance or not known, never a guess, and
    /// the same craft gets the same answer.
    /// </summary>
    public static class CommsEditorLinksConformance
    {
        /// <summary>
        /// Asserts the contract for one craft: an answer names each ground station
        /// once, gives it a finite non-negative reach or none, gives a finite positive
        /// signal speed or none, and is the same on a second ask. A craft with no
        /// antenna is answered with no reach to any station or not answered at all,
        /// and is never thrown at.
        /// </summary>
        /// <param name="source">The backend under test.</param>
        /// <param name="antennas">The antennas of a craft in the editor, as the planner would read them.</param>
        /// <param name="hasRelayEnabler">Whether a part of the craft lets a non-relay antenna relay.</param>
        public static void AssertEditorLinksContract(
            ICommsEditorLinks source, IReadOnlyList<EditorAntenna> antennas, bool hasRelayEnabler)
        {
            Assert.NotNull(source);
            Assert.NotNull(antennas);
            var name = source.GetType().Name;

            var first = source.EditorLinks(antennas, hasRelayEnabler);
            var second = source.EditorLinks(antennas, hasRelayEnabler);
            Assert.True(
                Same(first, second),
                name + " gave two different answers to the same craft. A reach is a function of the antennas, "
                + "so a planner asking twice must be able to draw the same bands.");

            AssertWellFormed(name, first);

            var bare = source.EditorLinks(new List<EditorAntenna>(), false);
            AssertWellFormed(name, bare);
            Assert.True(
                bare == null || bare.Nodes.All(n => n.ReachMeters == null || n.ReachMeters == 0),
                name + " gave a craft with no antenna a reach to a station. A craft that cannot send reaches nothing.");
        }

        private static void AssertWellFormed(string name, CommsEditorLinks? links)
        {
            if (links == null)
            {
                return;
            }

            Assert.NotNull(links.Nodes);
            Assert.True(
                links.SignalSpeed == null || (Finite(links.SignalSpeed.Value) && links.SignalSpeed.Value > 0),
                name + " gave a signal speed that is not finite and positive. It is the speed a signal crosses "
                + "the reach at, or not known.");
            Assert.True(
                links.Nodes.Select(n => n.Id).Distinct(StringComparer.Ordinal).Count() == links.Nodes.Count,
                name + " named a ground station twice. Each station is one row.");
            foreach (var node in links.Nodes)
            {
                Assert.False(string.IsNullOrWhiteSpace(node.Id), name + " gave a ground station with no id.");
                Assert.True(
                    node.ReachMeters == null || (Finite(node.ReachMeters.Value) && node.ReachMeters.Value >= 0),
                    name + " gave station " + node.Id + " a reach of " + node.ReachMeters
                    + ". A reach is a finite distance or not known, and never negative.");
            }
        }

        private static bool Same(CommsEditorLinks? a, CommsEditorLinks? b)
        {
            if (a == null || b == null)
            {
                return a == null && b == null;
            }

            return a.SignalSpeed == b.SignalSpeed
                && a.Nodes.Count == b.Nodes.Count
                && a.Nodes.Zip(b.Nodes, (x, y) => x.Id == y.Id && x.ReachMeters == y.ReachMeters).All(same => same);
        }

        private static bool Finite(double x) => !double.IsNaN(x) && !double.IsInfinity(x);
    }
}
