using System;
using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="IRetargetKnowledge"/> promises, for an implementer to run against
    /// their own dish-turning model: whether a turn can be placed at an instant is a pure
    /// question of time and position, and where it can, the model's own margin is a
    /// finite number.
    /// </summary>
    public static class RetargetKnowledgeConformance
    {
        /// <summary>
        /// Asserts the contract over a span: neither question throws, each gives the same
        /// answer when an instant is asked again after others, and, for a model that is also
        /// an <see cref="IRetargetModel"/>, an instant it says it knows gives a finite margin
        /// where it is asked for one.
        /// </summary>
        /// <param name="knowledge">The model's knowledge under test, which is the model itself when it implements both.</param>
        /// <param name="dishId">A dish the model can turn.</param>
        /// <param name="peerId">A node the dish would be turned to.</param>
        /// <param name="nodeId">The node that turns.</param>
        /// <param name="positions">Where every node and body is, as the planner would supply it, the dish's node as <paramref name="nodeId"/> and the peer as <paramref name="peerId"/>.</param>
        /// <param name="fromUt">The start of the span.</param>
        /// <param name="toUt">The end of the span; must be after <paramref name="fromUt"/>.</param>
        public static void AssertRetargetKnowledgeContract(
            IRetargetKnowledge knowledge, string dishId, string peerId, string nodeId, IContactPositions positions, double fromUt, double toUt)
        {
            Assert.NotNull(knowledge);
            Assert.NotNull(positions);
            Assert.True(toUt > fromUt, "the span to ask over must end after it starts");
            var name = knowledge.GetType().Name;
            var model = knowledge as IRetargetModel;

            const int samples = 32;
            var aimed = new bool[samples + 1];
            var received = new bool[samples + 1];
            for (var i = 0; i <= samples; i++)
            {
                var ut = fromUt + ((toUt - fromUt) * i / samples);
                var node = positions.NodeAt(nodeId, ut) ?? new Vector3d(0, 0, 0);
                var peer = positions.NodeAt(peerId, ut) ?? new Vector3d(0, 0, 0);
                aimed[i] = knowledge.MarginIfAimedAtKnown(dishId, peerId, ut, node, peer, positions);
                received[i] = knowledge.PeerReceiveKnown(peerId, nodeId, ut, peer, node, positions);
                if (model != null && aimed[i])
                {
                    var margin = model.MarginIfAimedAt(dishId, peerId, ut, node, peer, positions);
                    Assert.True(
                        !double.IsNaN(margin) && !double.IsInfinity(margin),
                        name + " said it knew the turn at " + ut + " and then gave a margin of " + margin
                        + ". A turn it knows has a finite margin.");
                }
            }

            for (var i = samples; i >= 0; i--)
            {
                var ut = fromUt + ((toUt - fromUt) * i / samples);
                var node = positions.NodeAt(nodeId, ut) ?? new Vector3d(0, 0, 0);
                var peer = positions.NodeAt(peerId, ut) ?? new Vector3d(0, 0, 0);
                Assert.True(
                    knowledge.MarginIfAimedAtKnown(dishId, peerId, ut, node, peer, positions) == aimed[i],
                    name + ".MarginIfAimedAtKnown(" + ut + ") changed its answer when asked again after other instants. "
                    + "Whether a turn can be placed is a function of time and position alone.");
                Assert.True(
                    knowledge.PeerReceiveKnown(peerId, nodeId, ut, peer, node, positions) == received[i],
                    name + ".PeerReceiveKnown(" + ut + ") changed its answer when asked again after other instants.");
            }
        }
    }
}
