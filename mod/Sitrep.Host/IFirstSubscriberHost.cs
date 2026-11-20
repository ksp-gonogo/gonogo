using System;

namespace Sitrep.Host
{
    /// <summary>
    /// A host that tells an Uplink when a topic gains its first subscriber, which is when the host hands that subscriber nothing from
    /// what it archived while the topic was last read. Not part of the published contract: only an Uplink compiled with the host uses it.
    /// </summary>
    public interface IFirstSubscriberHost
    {
        /// <summary>
        /// Registers <paramref name="callback"/>, called on the Courier thread with the topic each time a topic goes from no subscriber to one.
        /// It must not touch the game.
        /// </summary>
        void OnFirstSubscriber(Action<string> callback);
    }
}
