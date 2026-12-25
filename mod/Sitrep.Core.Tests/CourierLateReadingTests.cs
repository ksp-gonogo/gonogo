using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Core;
using Xunit;
using StreamData = Sitrep.Contract.StreamData<object?>;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// A reading stated after it was due to arrive. It arrives when it is stated, not at
    /// the instant it was due, and is history when a later one is already there.
    /// </summary>
    public class CourierLateReadingTests
    {
        private const string Node = "lander";
        private const string Centre = "KSC";
        private const string Topic = "dv.summary";
        private const double Delay = 26.0;
        private static readonly DelayStamp Under = new DelayStamp(Delay);

        private static (Courier Courier, ManualClock Clock, List<StreamData> Seen) Listening()
        {
            var clock = new ManualClock();
            var courier = new Courier(clock, new StubNetwork(delay: Delay));
            var seen = new List<StreamData>();
            courier.SubscribeStream(Node, Topic, Centre, seen.Add);
            return (courier, clock, seen);
        }

        [Fact]
        public void AReadingStatedAfterItWasDueArrivesNow()
        {
            var (courier, clock, seen) = Listening();
            clock.AdvanceTo(150.0);

            courier.RecordStatedLater(Node, Topic, 1500.0, 100.0, Under);
            clock.AdvanceTo(151.0);

            var only = Assert.Single(seen);
            Assert.Equal(100.0, only.Meta.ValidAt);
            Assert.Equal(150.0, only.Meta.DeliveredAt);
            Assert.Equal(Staleness.Fresh, only.Meta.Staleness);
        }

        [Fact]
        public void AReadingStatedAfterALaterOneArrivedIsHistory()
        {
            var (courier, clock, seen) = Listening();
            clock.AdvanceTo(110.0);
            courier.Record(Node, Topic, 1400.0, 110.0);
            clock.AdvanceTo(150.0);
            seen.Clear();

            courier.RecordStatedLater(Node, Topic, 1500.0, 100.0, Under);
            clock.AdvanceTo(151.0);

            var only = Assert.Single(seen);
            Assert.Equal(1500.0, only.Payload);
            Assert.Equal(150.0, only.Meta.DeliveredAt);
            Assert.Equal(Staleness.Recorded, only.Meta.Staleness);
        }

        [Fact]
        public void AReadingStatedBeforeItIsDueStillArrivesWhenDue()
        {
            var (courier, clock, seen) = Listening();
            clock.AdvanceTo(120.0);

            courier.RecordStatedLater(Node, Topic, 1500.0, 100.0, Under);
            Assert.Empty(seen);
            clock.AdvanceTo(130.0);

            Assert.Equal(126.0, Assert.Single(seen).Meta.DeliveredAt);
        }

        [Fact]
        public void OfSeveralStatedTogetherOnlyTheNewestArrivedIsCurrent()
        {
            var (courier, clock, seen) = Listening();
            clock.AdvanceTo(150.0);

            foreach (var ut in new[] { 100.0, 110.0, 120.0, 130.0 })
            {
                courier.RecordStatedLater(Node, Topic, ut, ut, Under);
            }
            clock.AdvanceTo(151.0);

            Assert.Equal(new[] { 100.0, 110.0, 120.0 }, seen.ConvertAll(d => d.Meta.ValidAt));
            Assert.All(seen, d => Assert.Equal(150.0, d.Meta.DeliveredAt));
            Assert.Equal(new[] { Staleness.Recorded, Staleness.Recorded, Staleness.Fresh }, seen.ConvertAll(d => d.Meta.Staleness));

            clock.AdvanceTo(160.0);
            Assert.Equal(156.0, seen[3].Meta.DeliveredAt);
            Assert.Equal(Staleness.Fresh, seen[3].Meta.Staleness);
        }

        /// <summary>The two readings as they were seen on the wire, of an instant 49 s before the game's own.</summary>
        [Theory]
        [InlineData("dv.stages")]
        [InlineData("dv.summary")]
        public void ALandersFirstStageFiguresDoNotSayTheyArrivedBeforeTheyWereStated(string topic)
        {
            var clock = new ManualClock();
            var courier = new Courier(clock, new StubNetwork(delay: 25.9390815));
            var seen = new List<StreamData>();
            courier.SubscribeStream(Node, topic, Centre, seen.Add);
            clock.AdvanceTo(587305.5);

            courier.RecordStatedLater(Node, topic, 1500.0, 587256.5400012, new DelayStamp(25.9390815));
            clock.AdvanceTo(587305.6);

            Assert.Equal(587305.5, Assert.Single(seen).Meta.DeliveredAt);
        }

        [Fact]
        public void ACentreWithNoContactWhenItWasReadIsNeverSentIt()
        {
            var (courier, clock, seen) = Listening();
            clock.AdvanceTo(150.0);

            courier.RecordStatedLater(Node, Topic, 1500.0, 100.0, new DelayStamp(double.PositiveInfinity));
            clock.AdvanceTo(300.0);

            Assert.Empty(seen);
        }
    }
}
