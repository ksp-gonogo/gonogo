using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// A publisher that keeps the value it last offered, so a producer that
    /// reads its source only on a change can offer it again. A channel's
    /// keyframe goes out only when a value is offered to it, so a value nobody
    /// offers again is never resent. Publishing thread only.
    /// </summary>
    public sealed class HeldPublisher : IChannelPublisher
    {
        private readonly IChannelPublisher _publisher;
        private bool _held;
        private object? _payload;

        public HeldPublisher(IChannelPublisher publisher) => _publisher = publisher;

        public void Publish(object? payload, double ut)
        {
            _held = true;
            _payload = payload;
            _publisher.Publish(payload, ut);
        }

        /// <summary>Offers the held value as the value at <paramref name="ut"/>, or nothing when none is held.</summary>
        public void Repeat(double ut)
        {
            if (_held)
            {
                _publisher.Publish(_payload, ut);
            }
        }

        /// <summary>Drops the held value, for one that no longer describes the game.</summary>
        public void Forget()
        {
            _held = false;
            _payload = null;
        }
    }
}
