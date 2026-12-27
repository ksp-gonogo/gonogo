using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Xunit;
using StreamData = Sitrep.Contract.StreamData<object?>;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// A reset takes back every arrival after it of a sample that had waited to be
    /// sent, and hands the sample to its caller: nothing lands on the new timeline
    /// because of a contact that belonged to the old one.
    /// </summary>
    public class ArrivalsUndoneByAResetTests
    {
        private const string Topic = "t";
        private const string Taker = "vessel:A";

        private static ArchiveSample[] Samples(params double[] uts) => uts.Select((ut, i) => new ArchiveSample("r" + ut, ut, 0, null, 100 + i)).ToArray();

        /// <summary>The same one hop for each of <paramref name="samples"/> samples, begun at <paramref name="ut"/>.</summary>
        private static IReadOnlyList<SpanHop>[] Left(double ut, int samples) =>
            Enumerable.Repeat<IReadOnlyList<SpanHop>>(new[] { new SpanHop("craft", "home", ut, ut + 5) }, samples).ToArray();

        private static (Courier Courier, ManualClock Clock, List<StreamData> Home) Rig()
        {
            var clock = new ManualClock();
            var network = new StubNetwork();
            network.SetDelay("home", "craft", 5);
            network.SetDelay("far", "craft", 5);
            var courier = new Courier(clock, network);
            var home = new List<StreamData>();
            courier.SubscribeStream("craft", Topic, "home", home.Add);
            return (courier, clock, home);
        }

        [Fact]
        public void ASampleThatArrivedAfterTheResetIsHandedBackAndNeverLands()
        {
            var (courier, clock, home) = Rig();
            clock.AdvanceTo(300);
            courier.ReplayRecordedTo("craft", Topic, "home", Samples(150, 180, 250), 300, takenBy: Taker, journeys: Left(295.0, 3));
            clock.AdvanceTo(350);
            home.Clear();

            var undone = courier.ResetTimeline(200);
            courier.ReissueRetainedAfterReset(_ => true, _ => false);
            clock.AdvanceTo(400);

            Assert.Empty(home);
            Assert.Null(courier.ReadRawAtVantage("craft", Topic, "home", 400));
            Assert.Equal(new[] { 150.0, 180.0 }, undone.Select(u => u.Sample.ValidAt));
            Assert.All(undone, u =>
            {
                Assert.Equal("craft", u.Node);
                Assert.Equal("home", u.Vantage);
                Assert.Equal(Taker, u.Sample.Stamp!.TakenBy);
            });
            Assert.Equal(new long[] { 100, 101 }, undone.Select(u => u.Sample.SampleId));
        }

        [Fact]
        public void ASampleOneCentreHadByTheResetIsOwedOnlyToTheOther()
        {
            var (courier, clock, _) = Rig();
            clock.AdvanceTo(160);
            courier.ReplayRecordedTo("craft", Topic, "home", Samples(150), 160, takenBy: Taker, journeys: Left(155.0, 1));
            clock.AdvanceTo(300);
            courier.ReplayRecordedTo("craft", Topic, "far", Samples(150), 300, takenBy: Taker, journeys: Left(295.0, 1));
            clock.AdvanceTo(350);

            var undone = Assert.Single(courier.ResetTimeline(200));

            Assert.Equal("far", undone.Vantage);
            Assert.True(courier.HasReached("craft", Topic, 100, 150, "home"));
            Assert.False(courier.HasReached("craft", Topic, 100, 150, "far"));
            Assert.Equal("r150", courier.ReadRawAtVantage("craft", Topic, "home", 201));
            Assert.Null(courier.ReadRawAtVantage("craft", Topic, "far", 400));
        }

        [Fact]
        public void ARecordingSentAfterTheResetIsOwedToEverybody()
        {
            var (courier, clock, home) = Rig();
            clock.AdvanceTo(300);
            courier.ReplayRecorded("craft", Topic, Samples(150), 300, takenBy: Taker);
            clock.AdvanceTo(350);
            home.Clear();

            var undone = Assert.Single(courier.ResetTimeline(200));

            Assert.Null(undone.Vantage);
            Assert.Equal(Taker, undone.Sample.Stamp!.TakenBy);
            Assert.Null(courier.ReadRawAtVantage("craft", Topic, "home", 400));
        }

        [Fact]
        public void ARecordingSentToEverybodyByTheResetStillArrivesWhenItWasDue()
        {
            var (courier, clock, home) = Rig();
            clock.AdvanceTo(198);
            courier.ReplayRecorded("craft", Topic, Samples(150), 198);
            clock.AdvanceTo(250);
            home.Clear();

            Assert.Empty(courier.ResetTimeline(200));
            courier.ReissueRetainedAfterReset(_ => true, _ => false);
            clock.AdvanceTo(202);
            Assert.Empty(home);
            clock.AdvanceTo(203);
            Assert.Equal("r150", Assert.Single(home).Payload);
        }

        [Fact]
        public void ASampleWhoseLightHadLeftByTheResetIsHandedBackWithTheHopItWasOn()
        {
            var (courier, clock, _) = Rig();
            clock.AdvanceTo(230);
            courier.ReplayRecordedTo("craft", Topic, "home", Samples(150), 230, takenBy: Taker, journeys: Left(190.0, 1));
            clock.AdvanceTo(231);

            var undone = Assert.Single(courier.ResetTimeline(200));

            Assert.Equal(190, Assert.Single(undone.Journey!).LeftUt);
        }

        [Fact]
        public void ASampleWhoseDepartureNobodyStatedIsLeftToArrive()
        {
            var (courier, clock, home) = Rig();
            clock.AdvanceTo(230);
            courier.ReplayRecordedTo("craft", Topic, "home", Samples(150), 230);
            clock.AdvanceTo(231);
            home.Clear();

            Assert.Empty(courier.ResetTimeline(200));
            courier.ReissueRetainedAfterReset(_ => true, _ => false);
            clock.AdvanceTo(229);
            Assert.Empty(home);
            clock.AdvanceTo(230);
            Assert.Equal("r150", Assert.Single(home).Payload);
        }

        [Fact]
        public void AReadingSentAsItWasMadeIsLeftOnItsWay()
        {
            var (courier, clock, home) = Rig();
            clock.AdvanceTo(198);
            courier.Record("craft", Topic, "live", 198);
            clock.AdvanceTo(250);
            home.Clear();

            Assert.Empty(courier.ResetTimeline(200));
            courier.ReissueRetainedAfterReset(_ => true, _ => false);
            clock.AdvanceTo(202);
            Assert.Empty(home);
            clock.AdvanceTo(204);
            Assert.Equal("live", Assert.Single(home).Payload);
        }

        [Fact]
        public void AResetToNoHistoryHandsBackNothing()
        {
            var (courier, clock, _) = Rig();
            clock.AdvanceTo(300);
            courier.ReplayRecordedTo("craft", Topic, "home", Samples(150), 300, takenBy: Taker);

            Assert.Empty(courier.ResetTimeline(double.NegativeInfinity));
        }
    }
}
