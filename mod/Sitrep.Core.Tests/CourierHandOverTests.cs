using System.Collections.Generic;
using Sitrep.Contract;
using Xunit;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// <see cref="Courier.HandOverRecorded"/> delivers one topic's due
    /// deliveries without the clock moving, and nothing that is not due.
    /// </summary>
    public class CourierHandOverTests
    {
        private const string Node = "system";
        private const string AtOnce = "sim.answer";
        private const string Other = "sim.other";
        private const string Near = "near";
        private const string Far = "far";
        private const double FarDelay = 5.0;

        private static (Courier Courier, ManualClock Clock, List<string> Seen) World()
        {
            var clock = new ManualClock(10.0);
            var network = new StubNetwork();
            network.SetDelay(Near, Node, 0.0);
            network.SetDelay(Far, Node, FarDelay);
            var courier = new Courier(clock, network);
            courier.SetSentAtOnce(topic => topic == AtOnce);
            var seen = new List<string>();
            foreach (var topic in new[] { AtOnce, Other })
            {
                foreach (var vantage in new[] { Near, Far })
                {
                    courier.SubscribeStream(Node, topic, vantage, data => seen.Add(vantage + ":" + data.Topic + ":" + data.Payload));
                }
            }
            return (courier, clock, seen);
        }

        [Fact]
        public void OnlyTheNamedTopicsDueDeliveriesAreHandedOver_AndTheClockDoesNotMove()
        {
            var (courier, clock, seen) = World();
            courier.Record(Node, Other, "o1", 10.0, Delivery.ReliableOrdered);
            courier.Record(Node, AtOnce, "a1", 10.0, Delivery.ReliableOrdered);
            courier.Record(Node, AtOnce, "a2", 10.0, Delivery.ReliableOrdered);
            Assert.Empty(seen);

            var handed = courier.HandOverRecorded(Node, AtOnce, 10.0);

            Assert.Equal(2, handed);
            Assert.Equal(new[] { "near:sim.answer:a1", "near:sim.answer:a2" }, seen);
            Assert.Equal(10.0, clock.Now());

            /* What was handed over is not delivered again, and the rest arrives as it always did. */
            seen.Clear();
            clock.AdvanceTo(10.0);
            Assert.Equal(new[] { "near:sim.other:o1" }, seen);
        }

        [Fact]
        public void ASampleUnderADelayIsNeverHandedOverBeforeItsTime()
        {
            var (courier, clock, seen) = World();
            courier.Record(Node, AtOnce, "a1", 10.0, Delivery.ReliableOrdered);

            courier.HandOverRecorded(Node, AtOnce, 10.0);
            Assert.DoesNotContain(seen, s => s.StartsWith(Far));

            /* A later hand-over, still short of the delay, leaves it too. */
            courier.Record(Node, AtOnce, "a2", 10.0 + FarDelay - 0.5, Delivery.ReliableOrdered);
            courier.HandOverRecorded(Node, AtOnce, 10.0 + FarDelay - 0.5);
            Assert.DoesNotContain(seen, s => s.StartsWith(Far));

            clock.AdvanceTo(10.0 + FarDelay);
            Assert.Contains("far:sim.answer:a1", seen);
        }

        /// <summary>
        /// The control for the test above: asked for through a time the delay
        /// has passed by, the same delivery does go, so the test above is held
        /// by the time it passes and can see a sample leaving.
        /// </summary>
        [Fact]
        public void TheSameDelayedSampleGoesOnceAskedForThroughItsArrival()
        {
            var (courier, _, seen) = World();
            courier.Record(Node, AtOnce, "a1", 10.0, Delivery.ReliableOrdered);

            courier.HandOverRecorded(Node, AtOnce, 10.0 + FarDelay);

            Assert.Contains("far:sim.answer:a1", seen);
        }

        [Fact]
        public void ATopicNotNamedIsNeverHandedOver()
        {
            var (courier, _, seen) = World();
            courier.Record(Node, Other, "o1", 10.0, Delivery.ReliableOrdered);

            Assert.Equal(0, courier.HandOverRecorded(Node, Other, double.PositiveInfinity));
            Assert.Empty(seen);
        }

        [Fact]
        public void ATimelineResetForgetsWhatWasWaiting()
        {
            var (courier, _, seen) = World();
            courier.Record(Node, AtOnce, "a1", 10.0, Delivery.ReliableOrdered);
            courier.ResetTimeline(5.0);

            Assert.Equal(0, courier.HandOverRecorded(Node, AtOnce, double.PositiveInfinity));
            Assert.Empty(seen);
        }
    }
}
