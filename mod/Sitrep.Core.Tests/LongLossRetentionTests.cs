using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Xunit;

using StreamData = Sitrep.Contract.StreamData<object?>;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// What the archive keeps of a craft out of contact. The seat aboard reads each
    /// reading as it is taken, and a command centre once a span has carried it there.
    /// </summary>
    public class LongLossRetentionTests
    {
        private const string Node = "system";
        private const string Topic = "vessel.parts";
        private const string Home = "KSC";
        private const string Seat = "craft-1";
        private const int LostAt = 20;
        private const int Loss = 600;

        /// <summary>The most readings one topic may hold: what a prune lets by before the next one.</summary>
        private const int Bound = 80;

        private readonly ManualClock _clock = new ManualClock();
        private readonly StubNetwork _network = new StubNetwork();
        private readonly Courier _courier;

        public LongLossRetentionTests()
        {
            _courier = new Courier(_clock, _network);
        }

        private IReadOnlyList<ArchiveSample> Held()
        {
            var archiveFor = typeof(Courier).GetMethod("ArchiveFor", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!;
            return ((Archive)archiveFor.Invoke(_courier, new object[] { Node })!).Samples(Topic);
        }

        private List<StreamData> Watch(string vantage)
        {
            var heard = new List<StreamData>();
            _courier.SubscribeStream(Node, Topic, vantage, heard.Add);
            return heard;
        }

        private readonly List<ArchiveSample> _aboard = new List<ArchiveSample>();

        /// <summary>One reading a second: to everyone until the link is lost, and from then on for the seat alone, and held aboard.</summary>
        private void Fly(int fromUt, int throughUt, System.Action<int>? afterEach = null)
        {
            for (var ut = fromUt; ut <= throughUt; ut++)
            {
                _clock.AdvanceTo(ut);
                if (ut < LostAt)
                {
                    _courier.Record(Node, Topic, "at " + ut, ut);
                }
                else
                {
                    var id = _courier.ClaimSampleId(Node);
                    _courier.Record(Node, Topic, "at " + ut, ut, sentUnder: DelayStamp.DeliveredTo(Seat, 0.0), sampleId: id);
                    _aboard.Add(new ArchiveSample("at " + ut, ut, _courier.CurrentEpoch, null, id));
                }
                afterEach?.Invoke(ut);
            }
        }

        private void Land(double ut, params string[] centres)
        {
            foreach (var centre in centres)
            {
                _courier.ReplayRecordedTo(Node, Topic, centre, _aboard.ToList(), ut);
            }
            _clock.AdvanceTo(ut);
        }

        [Fact]
        public void ReadingsOnlyTheSeatHasAreNotHeldForACentreThatCannotReadThem()
        {
            var home = Watch(Home);

            var most = 0;
            Fly(0, LostAt + Loss, _ => most = System.Math.Max(most, Held().Count));

            Assert.InRange(most, 1, Bound);
            Assert.Equal("at 19", home.Last().Payload);
            Assert.Equal("at 19", Watch(Home).Last().Payload);
            Assert.Equal("at 620", Watch(Seat).Last().Payload);
            Assert.Null(_courier.ReadRawAtVantage(Node, Topic, "a centre with no reading of its own", -1));
        }

        [Fact]
        public void SpansThatLandAtAWatchingCentreMoveItsPlaceSoTheArchiveLetsGoOfThem()
        {
            var home = Watch(Home);

            var most = 0;
            Fly(0, LostAt + Loss, ut =>
            {
                if (ut > LostAt && ut % 10 == 0)
                {
                    Land(ut, Home, "Far");
                    _aboard.Clear();
                }
                most = System.Math.Max(most, Held().Count);
            });

            Assert.InRange(most, 1, Bound);
            Assert.Equal(Enumerable.Range(0, LostAt + Loss + 1).Select(ut => "at " + ut), home.Select(heard => (string?)heard.Payload));
        }

        [Fact]
        public void OneReadingThatReachedTheSeatAndEveryCentreIsOneSampleEachReadsFromItsOwnArrival()
        {
            Fly(LostAt, LostAt);
            Land(100, Home);
            _courier.ReplayRecordedTo(Node, Topic, "Far", _aboard, 300);
            _clock.AdvanceTo(200);

            Assert.Equal("at 20", _courier.ReadRawAtVantage(Node, Topic, Seat, 200));
            Assert.Equal("at 20", _courier.ReadRawAtVantage(Node, Topic, Home, 200));
            Assert.Null(_courier.ReadRawAtVantage(Node, Topic, "Far", 200));

            _clock.AdvanceTo(300);
            Assert.Equal("at 20", _courier.ReadRawAtVantage(Node, Topic, "Far", 300));
            Assert.Single(Held());
        }

        [Fact]
        public void EveryDeliveryOfOneReadingCarriesTheSameNumber()
        {
            var home = Watch(Home);
            var far = Watch("Far");
            var seat = Watch(Seat);

            Fly(LostAt, LostAt + 5);
            Land(100, Home, "Far");

            Assert.Equal(6, seat.Count);
            Assert.Equal(seat.Select(heard => heard.Meta.SampleId), home.Select(heard => heard.Meta.SampleId));
            Assert.Equal(seat.Select(heard => heard.Meta.SampleId), far.Select(heard => heard.Meta.SampleId));
        }

        /// <summary>The long loss with a save written in the middle of it, which must not hold every reading since.</summary>
        [Fact]
        public void ALoadOfASaveMadeInTheLossGivesEachVantageWhatItHadThen()
        {
            var home = Watch(Home);
            var seat = Watch(Seat);
            var most = 0;
            Fly(0, LostAt + Loss, ut =>
            {
                if (ut == 200)
                {
                    _courier.RetainHistoryFrom(200);
                }
                most = System.Math.Max(most, Held().Count);
            });
            Assert.InRange(most, 1, Bound);
            home.Clear();
            seat.Clear();

            _courier.ResetTimeline(200);
            _courier.ReissueRetainedAfterReset();

            Assert.Equal("at 19", Assert.Single(home).Payload);
            Assert.Equal("at 200", Assert.Single(seat).Payload);
        }

        /// <summary>A reading taken before the save and landed after it was on its way at the save, and still lands.</summary>
        [Fact]
        public void ALoadStillDeliversWhatWasOnItsWayWhenTheSaveWasMade()
        {
            var home = Watch(Home);
            Fly(0, 100);
            _courier.RetainHistoryFrom(100);
            Land(150, Home);
            _aboard.Clear();
            Fly(151, 400, ut =>
            {
                if (ut % 10 == 0)
                {
                    Land(ut, Home);
                    _aboard.Clear();
                }
            });
            home.Clear();

            _courier.ResetTimeline(100);
            _courier.ReissueRetainedAfterReset();
            Assert.Equal("at 19", Assert.Single(home).Payload);

            _clock.AdvanceTo(150);
            Assert.Equal(Enumerable.Range(LostAt, 81).Select(ut => "at " + ut), home.Skip(1).Select(heard => (string?)heard.Payload));
        }

        [Fact]
        public void TrimmingAnUnwatchedTopicInALossKeepsWhatAScreenOpenedAtACentreReads()
        {
            Fly(0, LostAt + Loss, ut =>
            {
                if (ut % 10 == 0)
                {
                    _courier.TrimTopic(Node, Topic, ut - 10);
                }
            });

            Assert.InRange(Held().Count, 1, Bound);
            Assert.Equal("at 19", Watch(Home).Last().Payload);
            Assert.Equal("at 620", Watch(Seat).Last().Payload);
        }

        [Fact]
        public void SpacingOutATopicInALossKeepsWhatAScreenOpenedAtACentreReads()
        {
            Fly(0, 200);

            _courier.ThinTopic(Node, Topic, 190, 30);

            Assert.Equal("at 19", Watch(Home).Last().Payload);
            Assert.Equal("at 200", Watch(Seat).Last().Payload);
        }

        private void LoadAt(double ut)
        {
            _courier.ResetTimeline(ut);
            _courier.ReissueRetainedAfterReset();
        }

        /// <summary>
        /// A save further back than the history is kept for: what the seat had then is
        /// gone, and what it had before the loss is not what was current. A centre the
        /// craft never reached had nothing newer, so what it is shown is right.
        /// </summary>
        [Fact]
        public void ALoadOfAnOldSaveMadeInTheLossNeverShowsTheSeatTheReadingFromBeforeTheLoss()
        {
            var home = Watch(Home);
            var seat = Watch(Seat);
            Fly(0, 1400, ut =>
            {
                if (ut == 300)
                {
                    _courier.RetainHistoryFrom(300);
                }
            });
            home.Clear();
            seat.Clear();

            LoadAt(300);

            Assert.Empty(seat);
            Assert.Empty(Watch(Seat));
            Assert.Equal("at 19", Assert.Single(home).Payload);
            Assert.Equal("at 19", Assert.Single(Watch(Home)).Payload);

            Fly(301, 301);
            _clock.AdvanceTo(301);
            Assert.Equal("at 301", Assert.Single(seat).Payload);
            Assert.Equal("at 301", Assert.Single(Watch(Seat)).Payload);
        }

        [Fact]
        public void ALoadToAnInstantInTheLossThatWasNeverSavedShowsTheSeatNothingOlderThanTheLoss()
        {
            Watch(Home);
            var seat = Watch(Seat);
            Fly(0, LostAt + Loss);
            seat.Clear();

            LoadAt(300);

            Assert.Empty(seat);
            Assert.Empty(Watch(Seat));
        }

        [Theory]
        [InlineData(1000, true)]
        [InlineData(1400, false)]
        public void ALoadOfASaveMadeInTheLossNeverShowsACentreInContactTheReadingFromBeforeTheLoss(int loadedAt, bool withinReach)
        {
            var near = Watch("Near");
            var cutOff = Watch("Cut off");
            for (var ut = 0; ut <= loadedAt; ut++)
            {
                _clock.AdvanceTo(ut);
                _courier.Record(Node, Topic, "at " + ut, ut, sentUnder: ut < LostAt ? null : DelayStamp.DeliveredTo("Near", 10.0));
                if (ut == 300)
                {
                    _courier.RetainHistoryFrom(300);
                }
            }
            near.Clear();
            cutOff.Clear();

            LoadAt(300);

            Assert.Equal(withinReach ? new[] { "at 290" } : new string[0], near.Select(heard => (string?)heard.Payload));
            Assert.Equal("at 19", Assert.Single(cutOff).Payload);

            // A reading made after the load has yet to cross, and what is shown until then is still not what was current.
            _courier.Record(Node, Topic, "at 301", 301, sentUnder: DelayStamp.DeliveredTo("Near", 10.0));
            _clock.AdvanceTo(301);
            Assert.DoesNotContain("at 19", Watch("Near").Select(heard => (string?)heard.Payload));
            _clock.AdvanceTo(311);
            Assert.Equal("at 301", near.Last().Payload);
        }

        [Fact]
        public void ALoadAfterAnUnwatchedTopicWasTrimmedInTheLossShowsTheSeatNothingOlderThanTheLoss()
        {
            Fly(0, LostAt + Loss, ut =>
            {
                if (ut == 300)
                {
                    _courier.RetainHistoryFrom(300);
                }
                if (ut % 10 == 0)
                {
                    _courier.TrimTopic(Node, Topic, ut - 60);
                }
            });

            LoadAt(300);

            Assert.Empty(Watch(Seat));
            Assert.Equal("at 19", Assert.Single(Watch(Home)).Payload);
        }

        [Fact]
        public void SpacingOutAHistoryThatIsMissingAStretchStillSaysItIsMissing()
        {
            Watch(Home);
            Watch(Seat);
            Fly(0, 200);
            _courier.ThinTopic(Node, Topic, 190, 30);

            LoadAt(100);

            Assert.Empty(Watch(Seat));
        }

        /// <summary>
        /// Each event is news of its own, so one is never dropped for a later one having
        /// arrived: a load to before it landed still has it on its way.
        /// </summary>
        [Fact]
        public void AnEventOnItsWayAtAnOldSaveMadeInTheLossStillLandsAfterTheLoad()
        {
            _courier.IsEvent = topic => topic == Topic;
            Watch("Near");
            Watch("Cut off");
            _courier.Record(Node, Topic, "before", 0);
            foreach (var ut in new[] { 295, 400, 500 })
            {
                _clock.AdvanceTo(ut);
                _courier.Record(Node, Topic, "event at " + ut, ut, Delivery.ReliableOrdered, sentUnder: DelayStamp.DeliveredTo("Near", 10.0));
            }
            for (var ut = 501; ut <= 1400; ut++)
            {
                _clock.AdvanceTo(ut);
                _courier.Record(Node, "vessel.other", ut, ut);
            }

            _courier.ResetTimeline(300);
            var near = Watch("Near");
            _clock.AdvanceTo(310);

            Assert.Equal("event at 295", near.Last().Payload);
        }
    }
}
