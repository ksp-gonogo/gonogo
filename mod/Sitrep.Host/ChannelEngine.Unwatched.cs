using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;

namespace Sitrep.Host
{
    public sealed partial class ChannelEngine
    {
        /// <summary>How often, in UT, what was kept with nobody watching is trimmed to what is still crossing.</summary>
        private const double UnwatchedTrimIntervalUt = 10.0;

        /*
         * The topics whose newest reading was published with no screen subscribed. No
         * read moves a cursor on one, so the archive's own prune leaves it whole and it
         * is trimmed here. Courier-thread-only.
         */
        private readonly HashSet<string> _keptUnwatched = new HashSet<string>(StringComparer.Ordinal);
        private double _nextUnwatchedTrimUt = double.NegativeInfinity;

        /// <summary>
        /// Courier thread: whether a reading published on a topic nobody is
        /// subscribed to is recorded all the same, because its signal is on its way
        /// to the centres and a screen may open before it lands. Only a Delayed topic
        /// of a craft has a signal to keep. A state topic is kept once per
        /// <see cref="WarmIntervalUt"/>; an event, and a report of the link itself,
        /// each time it is said.
        ///
        /// <para>Never a cursor-relative stream (one that names its keyframes), whose
        /// producer repaints for a new subscriber, and never an opaque payload.</para>
        /// </summary>
        private bool KeepsUnwatched(string topic, double ut)
        {
            var declaration = DeclarationOf(topic);
            if (declaration == null && FindDynamicNamespaceForTopic(topic) is string prefix)
            {
                declaration = _dynamicNamespaces[prefix];
            }
            if (declaration == null
                || declaration.Delay != DelayRole.Delayed
                || declaration.OpaquePayload
                || declaration.IsKeyframe != null
                || !IsChannelAvailable(topic))
            {
                return false;
            }
            var node = NodeFor(topic);
            if (node != NodeId && !node.StartsWith(FleetNodePrefix, StringComparison.Ordinal))
            {
                return false;
            }
            // With no delay to any centre a signal has landed as it is sent, so nothing is ever crossing.
            if (!(Longest(_network.StampFor(node)) > 0.0))
            {
                return false;
            }
            if (!_channelDeclarations.ContainsKey(topic))
            {
                EnsureDynamicTopicDeclared(FindDynamicNamespaceForTopic(topic)!, topic);
            }
            if (declaration.Delivery == Delivery.LossyLatest && !IsFreezeExempt(topic) && !WarmSampleDue(topic, ut))
            {
                return false;
            }
            _keptUnwatched.Add(topic);
            return true;
        }

        /// <summary>
        /// Courier thread, each tick: drops what was kept with nobody watching once
        /// it has landed at every centre. A state topic keeps its newest reading for
        /// whoever joins; an event that landed with nobody there to see it is let go,
        /// so it is not shown later as news.
        /// </summary>
        private void TrimUnwatched(double ut)
        {
            if (_keptUnwatched.Count == 0 || ut < _nextUnwatchedTrimUt)
            {
                return;
            }
            _nextUnwatchedTrimUt = ut + UnwatchedTrimIntervalUt;
            foreach (var topic in _keptUnwatched.ToList())
            {
                if (_subscriptions.IsSubscribed(topic) || DeclarationOf(topic) == null)
                {
                    _keptUnwatched.Remove(topic);
                    continue;
                }
                var node = NodeFor(topic);
                /*
                 * A craft gone from the roster has lost its delays, so nothing here can say
                 * what is still crossing: its release lets go of it all once the last has
                 * landed. An event taken out of contact has not been sent yet.
                 */
                if (_craftDeparted.ContainsKey(node) || _recordings.ContainsKey(topic) || _untimed.ContainsKey(topic))
                {
                    continue;
                }
                var cutoff = ut - Longest(_network.StampFor(node)) - 2 * WarmIntervalUt;
                if (DeliveryFor(topic) == Delivery.LossyLatest)
                {
                    _courier.TrimTopic(node, topic, cutoff);
                    continue;
                }
                if (_lastRecordedUt.TryGetValue(topic, out var newest) && newest < cutoff && !_courier.IsCrossing(node, topic))
                {
                    _courier.ForgetTopic(node, topic);
                    _keptUnwatched.Remove(topic);
                }
            }
        }
    }
}
