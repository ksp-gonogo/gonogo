using System.Collections.Generic;
using Sitrep.Core;
using Xunit;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// What a vantage is handed when it starts reading a topic: the sample made
    /// last among those that have reached it, whatever order they arrived in.
    /// </summary>
    public class CourierCatchUpOrderTests
    {
        private const string Craft = "fleet.b";
        private const string Ground = "ground";
        private const string Topic = "flight";

        private readonly ManualClock _clock = new ManualClock();
        private readonly StubNetwork _network = new StubNetwork();
        private readonly Courier _courier;

        public CourierCatchUpOrderTests() => _courier = new Courier(_clock, _network);

        private void Say(object? payload, double ut, double delay)
        {
            _network.SetDelay(Ground, Craft, delay);
            _courier.Record(Craft, Topic, payload, ut);
        }

        private List<object?> HandedAt(double now)
        {
            _clock.AdvanceTo(now);
            var handed = new List<object?>();
            var stop = _courier.SubscribeStream(Craft, Topic, Ground, data => handed.Add(data.Payload));
            stop();
            return handed;
        }

        [Fact]
        public void AnEarlierSampleThatArrivedLaterIsNotHandedOver()
        {
            Say("old", 0, 240);
            Say("new", 100, 10);

            Assert.Equal(new object?[] { "new" }, HandedAt(250));
        }

        [Fact]
        public void AWithdrawalOutranksAnEarlierReadingThatArrivedAfterIt()
        {
            Say("recorded", 0, 240);
            Say(null, 100, 10);

            Assert.Equal(new object?[] { null }, HandedAt(250));
        }

        [Fact]
        public void ALaterSampleStillCrossingIsNotHandedOver()
        {
            Say("old", 0, 10);
            Say("new", 100, 240);

            Assert.Equal(new object?[] { "old" }, HandedAt(250));
        }
    }
}
