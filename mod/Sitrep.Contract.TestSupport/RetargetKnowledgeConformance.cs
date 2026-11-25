using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="IRetargetKnowledge"/> promises, for an implementer to run
    /// against their own backend: whether a retarget model can say what turning a dish
    /// would do, and whether the peer can receive, is a pure question of time and
    /// position.
    /// </summary>
    public static class RetargetKnowledgeConformance
    {
        /// <summary>
        /// Asserts that each question never throws over a run of instants and gives the
        /// same answer when an instant is asked again after others. The planner marks
        /// the stretches answered false as not known, so an answer that changes with call
        /// order would move them.
        /// </summary>
        /// <param name="knowledge">The retarget model's knowledge under test, which is the model itself when it implements both.</param>
        /// <param name="positions">Where every node and body is, as the planner would supply it, the two ends included as <c>"from"</c> and <c>"to"</c>.</param>
        /// <param name="dishId">A dish of the node that would turn.</param>
        /// <param name="peerId">The node the dish would be turned to.</param>
        /// <param name="nodeId">The node that turns, as the peer's sender.</param>
        /// <param name="fromUt">The start of the span.</param>
        /// <param name="toUt">The end of the span; must be after <paramref name="fromUt"/>.</param>
        public static void AssertRetargetKnowledgeContract(
            IRetargetKnowledge knowledge,
            IContactPositions positions,
            string dishId,
            string peerId,
            string nodeId,
            double fromUt,
            double toUt)
        {
            Assert.NotNull(knowledge);
            Assert.NotNull(positions);
            Assert.True(toUt > fromUt, "the span to ask over must end after it starts");
            var name = knowledge.GetType().Name;

            const int samples = 64;
            var aimed = new bool[samples + 1];
            var peer = new bool[samples + 1];
            for (var i = 0; i <= samples; i++)
            {
                var ut = fromUt + ((toUt - fromUt) * i / samples);
                aimed[i] = knowledge.MarginIfAimedAtKnown(dishId, peerId, ut, End(positions, "from", ut), End(positions, "to", ut), positions);
                peer[i] = knowledge.PeerReceiveKnown(peerId, nodeId, ut, End(positions, "to", ut), End(positions, "from", ut), positions);
            }

            for (var i = samples; i >= 0; i--)
            {
                var ut = fromUt + ((toUt - fromUt) * i / samples);
                var aimedAgain = knowledge.MarginIfAimedAtKnown(dishId, peerId, ut, End(positions, "from", ut), End(positions, "to", ut), positions);
                var peerAgain = knowledge.PeerReceiveKnown(peerId, nodeId, ut, End(positions, "to", ut), End(positions, "from", ut), positions);
                Assert.True(
                    aimedAgain == aimed[i],
                    name + ".MarginIfAimedAtKnown(" + ut + ") answered " + aimed[i] + " and then " + aimedAgain
                    + " when asked again after other instants. Whether a turn can be judged is a function of time and position alone.");
                Assert.True(
                    peerAgain == peer[i],
                    name + ".PeerReceiveKnown(" + ut + ") answered " + peer[i] + " and then " + peerAgain
                    + " when asked again after other instants. Whether the peer's side can be judged is a function of time and position alone.");
            }
        }

        private static Vector3d End(IContactPositions positions, string id, double ut) =>
            positions.NodeAt(id, ut) ?? new Vector3d(0, 0, 0);
    }
}
