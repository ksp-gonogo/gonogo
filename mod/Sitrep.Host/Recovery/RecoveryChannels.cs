using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Recovery
{
    /// <summary>The declarations of the two recovery channels, which the KSP-side recovery uplink publishes on.</summary>
    public static class RecoveryChannels
    {
        public static List<ChannelDeclaration> Declarations() => new List<ChannelDeclaration>
        {
            Channel(RecoveryTopics.LastSummaryTopic, Delivery.ReliableOrdered, SampleKind.Event),
            Channel(RecoveryTopics.HasRecentTopic, Delivery.ReliableOrdered, SampleKind.Discrete),
        };

        private static ChannelDeclaration Channel(string topic, Delivery delivery, SampleKind kind) => new ChannelDeclaration
        {
            Kind = kind,
            Requires = Requirement.None,
            Topic = topic,
            Delay = DelayRole.Delayed,
            /*
             * A recovery is made at the home command, so the news starts there:
             * known at once at home, after the delay from home anywhere else,
             * and never carried on the craft's signal.
             */
            HeldAtHome = true,
            Delivery = delivery,
            // Keyframe-on-change with a coarse interval: a recovery is a
            // discrete one-shot, so the change-gate + reliable lane deliver
            // each new value and replay the last one to a late subscriber.
            Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
        };
    }
}
