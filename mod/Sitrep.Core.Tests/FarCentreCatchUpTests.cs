using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;
using Sitrep.Core;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// A screen that opens at a far command centre is shown the newest reading that has
    /// reached that centre, or nothing until one it can be shown arrives. It is never
    /// shown an older one, whoever else was watching the craft before it opened.
    /// </summary>
    public class FarCentreCatchUpTests
    {
        private const string Craft = "vessel";
        private const string Topic = "vessel.target";
        private const string Near = "near";
        private const string Far = "far";
        private const double Step = 5.0;

        private readonly ManualClock _clock = new ManualClock();
        private readonly StubNetwork _network = new StubNetwork();
        private readonly Courier _courier;

        public FarCentreCatchUpTests() => _courier = new Courier(_clock, _network);

        /// <summary>Records a reading of the instant it is taken at, every <see cref="Step"/> from <paramref name="from"/> up to and including <paramref name="until"/>.</summary>
        private void Fly(double from, double until)
        {
            for (var ut = from; ut <= until; ut += Step)
            {
                _clock.AdvanceTo(ut);
                _courier.Record(Craft, Topic, ut, ut);
            }
        }

        private List<(double At, double ValidAt)> Watch(string centre)
        {
            var shown = new List<(double, double)>();
            _courier.SubscribeStream(Craft, Topic, centre, frame => shown.Add((_clock.Now(), frame.Meta.ValidAt)));
            return shown;
        }

        [Theory]
        [InlineData(1, 60)]
        [InlineData(1, 600)]
        [InlineData(1, 7200)]
        [InlineData(500, 600)]
        public void WithANearerScreenWatchingItIsShownNothingUntilACurrentReadingArrives(double near, double far)
        {
            _network.SetDelay(Near, Craft, near);
            _network.SetDelay(Far, Craft, far);
            Watch(Near);
            var opened = 3 * far;
            Fly(0, opened);

            var shown = Watch(Far);
            Assert.Empty(shown);

            Fly(opened + Step, opened + far + 2 * Step);
            Assert.NotEmpty(shown);
            Assert.All(shown, frame => Assert.Equal(frame.At - far, frame.ValidAt));
        }

        [Theory]
        [InlineData(60)]
        [InlineData(600)]
        public void WithNobodyWatchingBeforeItIsShownTheNewestAtOnce(double far)
        {
            _network.SetDelay(Far, Craft, far);
            Fly(0, 3 * far);

            Assert.Equal(2 * far, Assert.Single(Watch(Far)).ValidAt);
        }

        [Fact]
        public void AScreenReopenedAtTheOnlyCentreIsShownTheNewestAtOnce()
        {
            _network.SetDelay(Near, Craft, 60);
            var close = _courier.SubscribeStream(Craft, Topic, Near, _ => { });
            Fly(0, 300);
            close();

            Assert.Equal(240, Assert.Single(Watch(Near)).ValidAt);
        }

        [Fact]
        public void ASecondScreenAtAFarCentreAlreadyWatchedIsShownTheNewestAtOnce()
        {
            _network.SetDelay(Near, Craft, 1);
            _network.SetDelay(Far, Craft, 600);
            Watch(Near);
            Watch(Far);
            Fly(0, 1800);

            Assert.Equal(1200, Assert.Single(Watch(Far)).ValidAt);
        }

        [Fact]
        public void TheFirstReadingIsShownWhileNoneOfTheDroppedOnesCouldHaveArrived()
        {
            _network.SetDelay(Near, Craft, 1);
            _network.SetDelay(Far, Craft, 602);
            Watch(Near);
            Fly(0, 605);

            Assert.Equal(0, Assert.Single(Watch(Far)).ValidAt);
        }

        [Fact]
        public void ADroppedReadingIsTimedByTheDelayItWasSentUnder()
        {
            _network.SetDelay(Near, Craft, 1);
            _network.SetDelay(Far, Craft, 60);
            Watch(Near);
            Fly(0, 100);
            _network.SetDelay(Far, Craft, 7200);
            Fly(105, 300);

            Assert.Empty(Watch(Far));
        }

        /// <summary>The break catches the readings of UT 5 to 40 and none before or after.</summary>
        private void RecordOneThenBreakTheRoute()
        {
            _network.SetDelay(Near, Craft, 1);
            _network.SetDelay(Far, Craft, 600);
            Watch(Near);
            Fly(0, 0);
            _network.DropPath(Craft, 22, 20, restoredAtUt: 100);
            Assert.Equal((false, true, true, false), (_network.Lost(Craft, 0), _network.Lost(Craft, 5), _network.Lost(Craft, 40), _network.Lost(Craft, 45)));
        }

        [Fact]
        public void TheLastReadingBeforeABreakIsShownWhileNothingSentAfterItHasArrived()
        {
            RecordOneThenBreakTheRoute();
            Fly(5, 45);
            Fly(605, 610);

            Assert.Equal(0, Assert.Single(Watch(Far)).ValidAt);
        }

        [Fact]
        public void TheLastReadingBeforeABreakIsNotShownOnceLaterOnesGotThrough()
        {
            RecordOneThenBreakTheRoute();
            Fly(5, 1800);

            Assert.Empty(Watch(Far));
        }
    }
}
