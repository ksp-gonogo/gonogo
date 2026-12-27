using System.Collections.Generic;
using System.Linq;
using Xunit;
using Sitrep.Core;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// Once a craft can no longer be heard at a command centre, the last reading it sent
    /// there is the newest that centre will ever have. It stays for a screen that opens
    /// later, whatever the craft goes on to record for others or for nobody.
    /// </summary>
    public class LastReadingSentTests
    {
        private const string Craft = "vessel";
        private const string Topic = "vessel.target";
        private const string Aboard = "aboard";
        private const string Home = "home";
        private const string Far = "far";
        private const double HomeDelay = 245;
        private const double FarDelay = 600;
        private const double Lost = 400;
        private const double Step = 5;

        private readonly ManualClock _clock = new ManualClock();
        private readonly StubNetwork _network = new StubNetwork();
        private readonly Courier _courier;

        public LastReadingSentTests()
        {
            _courier = new Courier(_clock, _network);
            _network.SetDelay(Aboard, Craft, 0);
            _network.SetDelay(Home, Craft, HomeDelay);
            _network.SetDelay(Far, Craft, FarDelay);
        }

        private void Fly(double from, double until)
        {
            for (var ut = from; ut <= until; ut += Step)
            {
                _clock.AdvanceTo(ut);
                _courier.Record(Craft, Topic, ut, ut);
            }
        }

        private void LoseTheLink()
        {
            _network.SetNodeDelay(Craft, double.PositiveInfinity);
            _network.SetDelay(Home, Craft, double.PositiveInfinity);
            _network.SetDelay(Far, Craft, double.PositiveInfinity);
        }

        private List<(double At, double ValidAt)> Watch(string centre)
        {
            var shown = new List<(double, double)>();
            _courier.SubscribeStream(Craft, Topic, centre, frame => shown.Add((_clock.Now(), frame.Meta.ValidAt)));
            return shown;
        }

        private IReadOnlyList<ArchiveSample> Kept()
        {
            var archiveFor = typeof(Courier).GetMethod("ArchiveFor", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!;
            return ((Archive)archiveFor.Invoke(_courier, new object[] { Craft })!).Samples(Topic);
        }

        [Theory]
        [InlineData(Home)]
        [InlineData(Far)]
        public void AScreenOpenedLongAfterIsShownIt(string centre)
        {
            Watch(Aboard);
            Fly(0, Lost);
            LoseTheLink();
            Fly(Lost + Step, 3000);

            Assert.Equal(Lost, Assert.Single(Watch(centre)).ValidAt);
        }

        [Theory]
        [InlineData(Home, HomeDelay)]
        [InlineData(Far, FarDelay)]
        public void AScreenOpenedWhileItIsCrossingIsShownItAsItArrives(string centre, double delay)
        {
            Watch(Aboard);
            Fly(0, Lost);
            LoseTheLink();
            Fly(Lost + Step, Lost + 100);

            var shown = Watch(centre);
            Fly(Lost + 100 + Step, Lost + delay + 100);

            Assert.Equal((Lost + delay, Lost), shown.Last());
        }

        [Theory]
        [InlineData(Home)]
        [InlineData(Far)]
        public void ItStaysWhenTheTopicIsTrimmedWithNobodyReadingIt(string centre)
        {
            Fly(0, Lost);
            LoseTheLink();
            Fly(Lost + Step, 3000);
            _courier.TrimTopic(Craft, Topic, 3000);

            Assert.Equal(Lost, Assert.Single(Watch(centre)).ValidAt);
        }

        [Fact]
        public void ItStaysWhenTheEndIsRecordedAtTheSameInstant()
        {
            Watch(Aboard);
            Fly(0, Lost);
            LoseTheLink();
            _courier.Record(Craft, Topic, null, Lost);
            Fly(Lost + Step, 3000);

            Assert.Equal(Lost, Assert.Single(Watch(Home)).ValidAt);
            Assert.Contains(Kept(), sample => sample.ValidAt == Lost && sample.Value != null);
        }

        [Fact]
        public void OneCentreCutOffKeepsItsOwnWhileAnotherGoesOnHearingTheCraft()
        {
            Watch(Far);
            Fly(0, Lost);
            _network.SetDelay(Home, Craft, double.PositiveInfinity);
            Fly(Lost + Step, 3000);

            Assert.Equal(Lost, Assert.Single(Watch(Home)).ValidAt);
        }

        [Fact]
        public void NoMoreThanTwoReadingsAreKeptForEachCentre()
        {
            Watch(Aboard);
            Fly(0, Lost);
            LoseTheLink();
            Fly(Lost + Step, 30000);

            Assert.InRange(Kept().Count, 1, 2 + 2 * 2 + 60 / (int)Step);
        }

        [Fact]
        public void AReadingThatReachedACentreStaysUntilTheNextOneSentThereHasArrived()
        {
            Watch(Aboard);
            Fly(0, 0);
            foreach (var ut in new[] { 100.0, 1000.0, 1100.0 })
            {
                _clock.AdvanceTo(ut);
                _courier.Record(Craft, Topic, ut, ut);
            }

            var shown = Watch(Home);

            Assert.Equal(100, Assert.Single(shown).ValidAt);
        }

        [Fact]
        public void ItStaysBesideReadingsThatOnlyOneCentreHasReceived()
        {
            var archive = new Archive();
            var sent = new DelayStamp(HomeDelay, new Dictionary<string, double> { [Home] = HomeDelay, [Far] = FarDelay });
            var toNobody = new DelayStamp(double.PositiveInfinity, new Dictionary<string, double> { [Aboard] = 0 });
            for (var ut = 0.0; ut <= Lost; ut += Step)
            {
                archive.Record(Topic, ut, ut, stamp: sent);
            }
            archive.Record(Topic, 450.0, 450, stamp: DelayStamp.DeliveredTo(Far, 700));
            archive.Record(Topic, null, 500, stamp: toNobody);
            archive.Record(Topic, null, 2000, stamp: toNobody);
            archive.NoteRead(Topic, Aboard, 2000);

            archive.PruneToVantageCursors(nowUt: 2000);

            Assert.Equal(new[] { 0, Lost, 450, 2000 }, archive.Samples(Topic).Select(sample => sample.ValidAt));
        }
    }
}
