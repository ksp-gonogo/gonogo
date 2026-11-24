using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="IContactLinkKnowledge"/> promises, for an implementer to run
    /// against their own backend: whether the link model can say if two nodes are in
    /// contact at an instant is a pure question of time and position.
    /// </summary>
    public static class ContactLinkKnowledgeConformance
    {
        /// <summary>
        /// Asserts that asking whether the pair is known at each of a run of instants
        /// never throws and gives the same answer when an instant is asked again after
        /// others. The planner marks the stretches answered false as neither contact
        /// nor no contact, so an answer that changes with call order would move them.
        /// </summary>
        /// <param name="knowledge">The link model's knowledge under test, which is the link model itself when it implements both.</param>
        /// <param name="positions">Where every node and body is, as the planner would supply it, the two ends included as <c>"from"</c> and <c>"to"</c>.</param>
        /// <param name="fromUt">The start of the span.</param>
        /// <param name="toUt">The end of the span; must be after <paramref name="fromUt"/>.</param>
        public static void AssertContactLinkKnowledgeContract(
            IContactLinkKnowledge knowledge, IContactPositions positions, double fromUt, double toUt)
        {
            Assert.NotNull(knowledge);
            Assert.NotNull(positions);
            Assert.True(toUt > fromUt, "the span to ask over must end after it starts");
            var name = knowledge.GetType().Name;

            const int samples = 64;
            var first = new bool[samples + 1];
            for (var i = 0; i <= samples; i++)
            {
                var ut = fromUt + ((toUt - fromUt) * i / samples);
                first[i] = knowledge.KnownAt(ut, End(positions, "from", ut), End(positions, "to", ut), positions);
            }

            for (var i = samples; i >= 0; i--)
            {
                var ut = fromUt + ((toUt - fromUt) * i / samples);
                var again = knowledge.KnownAt(ut, End(positions, "from", ut), End(positions, "to", ut), positions);
                Assert.True(
                    again == first[i],
                    name + ".KnownAt(" + ut + ") answered " + first[i] + " and then " + again + " when asked again "
                    + "after other instants. Whether the link is known is a function of time and position alone.");
            }
        }

        private static Vector3d End(IContactPositions positions, string id, double ut) =>
            positions.NodeAt(id, ut) ?? new Vector3d(0, 0, 0);
    }
}
