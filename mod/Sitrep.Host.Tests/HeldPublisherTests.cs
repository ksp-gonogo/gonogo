using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Core;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class HeldPublisherTests
    {
        /// <summary>A publisher in front of a 30 UT keyframe channel at 1x, recording the UTs it emits at.</summary>
        private sealed class Channel : IChannelPublisher
        {
            private double _realSec;
            private readonly ChannelEmitter _emitter;
            public readonly List<double> EmittedAt = new List<double>();

            public Channel() => _emitter = new ChannelEmitter(
                new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                () => _realSec);

            public void Publish(object? payload, double ut)
            {
                _realSec = ut;
                if (_emitter.Decide("topic", payload, ut).ShouldEmit)
                {
                    EmittedAt.Add(ut);
                }
            }
        }

        [Fact]
        public void AValueOfferedAgainWhileItHoldsIsKeyframedOnTheDeclaredInterval()
        {
            var channel = new Channel();
            var held = new HeldPublisher(channel);

            held.Publish(new Dictionary<string, object?> { ["a"] = 1 }, 0);
            for (var ut = 1; ut <= 90; ut++)
            {
                held.Repeat(ut);
            }

            Assert.Equal(new double[] { 0, 30, 60, 90 }, channel.EmittedAt);
        }

        [Fact]
        public void NothingIsOfferedBeforeAValueIsPublishedOrAfterItIsForgotten()
        {
            var channel = new Channel();
            var held = new HeldPublisher(channel);

            held.Repeat(0);
            held.Publish("a", 1);
            held.Forget();
            held.Repeat(100);

            Assert.Equal(new double[] { 1 }, channel.EmittedAt);
        }
    }
}
