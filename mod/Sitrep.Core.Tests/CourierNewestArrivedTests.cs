using Xunit;
using Sitrep.Core;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// <see cref="Courier.SecondsNewestArrivedBy"/>: the delay a craft's readings are
    /// reaching one vantage by, told from the readings and never from the route of now.
    /// </summary>
    public class CourierNewestArrivedTests
    {
        private const string Craft = "fleet.b";
        private const string Ground = "ground";
        private static readonly string[] Topics = { "flight", "orbit" };

        private readonly ManualClock _clock = new ManualClock();
        private readonly StubNetwork _network = new StubNetwork();
        private readonly Courier _courier;

        public CourierNewestArrivedTests() => _courier = new Courier(_clock, _network);

        private void Say(string topic, double ut, double delay)
        {
            _network.SetDelay(Ground, Craft, delay);
            _courier.Record(Craft, topic, ut, ut);
        }

        private double? At(double now, out bool moreCrossing, double since = double.NaN)
        {
            _clock.AdvanceTo(now);
            return _courier.SecondsNewestArrivedBy(Craft, Topics, Ground, since, out moreCrossing);
        }

        [Fact]
        public void AnswersWithTheDelayTheNewestArrivalCameByAndNotTheRouteOfNow()
        {
            Say("flight", 0, 240);
            Say("flight", 100, 10);

            Assert.Null(At(109, out var crossing));
            Assert.True(crossing);
            Assert.Equal(10, At(110, out crossing));
            Assert.False(crossing);
        }

        [Fact]
        public void TakesTheNewestOverEveryTopic()
        {
            Say("orbit", 0, 5);
            Say("flight", 20, 7);

            Assert.Equal(5, At(26, out var crossing));
            Assert.True(crossing);
            Assert.Equal(7, At(27, out crossing));
            Assert.False(crossing);
        }

        [Fact]
        public void AReadingMadeBeforeTheBoundIsNotCounted()
        {
            Say("flight", 0, 5);

            Assert.Null(At(50, out _, since: 10));
            Assert.Equal(5, At(50, out _, since: 0));
        }

        [Fact]
        public void AReadingSentWithNoRouteNeverArrives()
        {
            Say("flight", 0, 5);
            Say("flight", 10, double.PositiveInfinity);

            Assert.Equal(5, At(50, out var crossing));
            Assert.False(crossing);
        }

        [Fact]
        public void ACraftNothingWasRecordedOfHasNone()
        {
            Assert.Null(At(50, out var crossing));
            Assert.False(crossing);
        }
    }
}
