using System;
using System.Collections.Generic;
using Sitrep.Core;

namespace Sitrep.Host.Commcast
{
    /// <summary>
    /// Streams whose every sample is said by one command centre to a named set of
    /// others: it crosses from the speaker to each listener at that pair's
    /// signal delay, and a listener outside the set never receives it.
    ///
    /// <para>Implemented by the engine and reached by casting the
    /// <c>IUplinkHost</c> handed to <c>Register</c>, because the only producer is
    /// gonogo's own messaging Uplink.</para>
    /// </summary>
    public interface IAddressedStreamHost
    {
        /// <summary>
        /// Mark a topic the calling Uplink declared as addressed. Registration time
        /// only. Its samples then leave only through <see cref="PublishAddressed"/>.
        /// </summary>
        void DeclareAddressedTopic(string topic);

        /// <summary>
        /// Runs the handler of <paramref name="command"/>, a command the calling
        /// Uplink declared, on the Courier thread and never on the game's main
        /// thread. Registration time only. Required of every command whose
        /// handler calls a method of this interface or of <see cref="ILaneHost"/>
        /// that is Courier thread only.
        /// </summary>
        void RunOnCourierThread(string command);

        /// <summary>
        /// Send <paramref name="payload"/> from <paramref name="fromCentre"/>, valid
        /// at <paramref name="validAtUt"/>, to every centre in
        /// <paramref name="audience"/>. Courier thread only: a command handler that
        /// calls it is declared with <see cref="RunOnCourierThread"/>.
        /// </summary>
        void PublishAddressed(
            string topic,
            object payload,
            double validAtUt,
            string fromCentre,
            IEnumerable<string> audience);

        /// <summary>
        /// Deliver <paramref name="payload"/>, valid at
        /// <paramref name="validAtUt"/>, to each centre in
        /// <paramref name="arrivesAfterSeconds"/> that many seconds later, and to
        /// no other. For a sample whose journey the caller already knows rather
        /// than one said across a distance now: a centre's own reckoning arrives
        /// at that centre after zero. Courier thread only.
        /// </summary>
        void PublishAddressedTo(
            string topic,
            object payload,
            double validAtUt,
            IReadOnlyDictionary<string, double> arrivesAfterSeconds);

        /// <summary>
        /// Calls <paramref name="subscribed"/> on the Courier thread, with the
        /// session's vantage, each time a session subscribes to the addressed
        /// topic <paramref name="topic"/>. A transmission is not state, so a
        /// listener that arrives after one landed is not sent it; a producer
        /// whose samples are state says the current one again for that vantage
        /// from here.
        /// </summary>
        void OnAddressedSubscribed(string topic, Action<string> subscribed);

        /// <summary>
        /// Whether a signal from <paramref name="fromCentre"/> has a routed path to
        /// <paramref name="toCentre"/> right now. A centre always reaches itself.
        /// </summary>
        bool HasRoute(string fromCentre, string toCentre);

        /// <summary>
        /// Every centre a signal from <paramref name="fromCentre"/> has a routed
        /// path to right now, <paramref name="fromCentre"/> itself included.
        /// </summary>
        IReadOnlyCollection<string> ReachedFrom(string fromCentre);

        /// <summary>
        /// The delay a signal leaving <paramref name="fromCentre"/> now is sent
        /// under, per listening vantage: the same stamp a published sample carries.
        /// </summary>
        DelayStamp StampFrom(string fromCentre);
    }
}
