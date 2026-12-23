using System.Linq;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Core;
using Xunit;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// Retention, which exists because the archive grew without bound and the cost
    /// was never mainly memory.
    ///
    /// <para><see cref="Courier"/> walks a topic's whole history on every subscribe
    /// to schedule the samples still in flight, skipping everything that has already
    /// arrived. So the work done per subscribe grew with the length of the session
    /// rather than with the number of samples still in flight.</para>
    ///
    /// <para>C#-only, like <see cref="Archive.ResetTimeline"/> beside it. The
    /// TypeScript reference in <c>mod/sitrep-server</c> is a test double that runs
    /// for milliseconds, so unbounded growth is not a defect it can exhibit, and
    /// retention is deliberately not part of the conformed contract. What is
    /// conformed is read behaviour, which a correct prune preserves inside the
    /// window by construction.</para>
    /// </summary>
    public class ArchiveRetentionTests
    {
        [Fact]
        public void TrimTopicBoundsATopicNoVantageHasReadAndKeepsTheNewestSampleAtTheCutoff()
        {
            var archive = new Archive();
            foreach (var ut in new[] { 100.0, 105.0, 110.0, 115.0, 120.0 })
            {
                archive.Record("vessel.flight", ut, ut);
            }

            archive.PruneToVantageCursors();
            Assert.Equal(5, archive.Samples("vessel.flight").Count);

            archive.TrimTopic("vessel.flight", 112);

            var kept = archive.Samples("vessel.flight");
            Assert.Equal(new[] { 100.0, 110.0, 115.0, 120.0 }, new[] { kept[0].ValidAt, kept[1].ValidAt, kept[2].ValidAt, kept[3].ValidAt });
        }

        [Fact]
        public void TrimTopicKeepsWhatIsStillCrossingUnderTheDelayItWasSentWith()
        {
            var archive = new Archive();
            var far = new DelayStamp(1200.0, null);
            foreach (var ut in new[] { 100.0, 200.0, 300.0, 400.0, 500.0 })
            {
                archive.Record("vessel.flight", ut, ut, stamp: far);
            }

            archive.TrimTopic("vessel.flight", cutoffUt: 1440.0, nowUt: 1450.0);

            Assert.True(archive.IsCrossing("vessel.flight", 1450.0));
            Assert.Equal(new[] { 100.0, 200.0, 300.0, 400.0, 500.0 }, archive.Samples("vessel.flight").Select(sample => sample.ValidAt));

            archive.TrimTopic("vessel.flight", cutoffUt: 1690.0, nowUt: 1700.0);

            Assert.False(archive.IsCrossing("vessel.flight", 1700.0));
            Assert.Equal(new[] { 100.0, 500.0 }, archive.Samples("vessel.flight").Select(sample => sample.ValidAt));
        }

        [Fact]
        public void ThinTopicSpacesOutWhatHasArrivedAndLeavesTheRestWhole()
        {
            var archive = new Archive();
            for (var ut = 0; ut <= 100; ut += 5)
            {
                archive.Record("vessel.parts", ut, ut, stamp: new DelayStamp(20.0, null));
            }

            archive.ThinTopic("vessel.parts", beforeUt: 1000.0, spacingUt: 30.0, nowUt: 100.0);

            // At 100 with a 20 s delay the reading of 85 is the oldest still crossing, so 80 is what a reader is shown now.
            Assert.Equal(new[] { 0.0, 30.0, 60.0, 80.0, 85.0, 90.0, 95.0, 100.0 }, archive.Samples("vessel.parts").Select(sample => sample.ValidAt));

            archive.ThinTopic("vessel.parts", beforeUt: 1000.0, spacingUt: 30.0, nowUt: 1000.0);

            Assert.Equal(new[] { 0.0, 30.0, 60.0, 90.0, 100.0 }, archive.Samples("vessel.parts").Select(sample => sample.ValidAt));
        }

        [Fact]
        public void ThinTopicLeavesATopicWithNothingOldEnoughAlone()
        {
            var archive = new Archive();
            foreach (var ut in new[] { 10.0, 11.0, 12.0 })
            {
                archive.Record("vessel.parts", ut, ut);
            }

            archive.ThinTopic("vessel.parts", beforeUt: 5.0, spacingUt: 30.0);

            Assert.Equal(3, archive.Samples("vessel.parts").Count);
        }

        [Fact]
        public void ThinTopicKeepsEveryCopyOfAnInstantItKeeps()
        {
            var archive = new Archive();
            foreach (var ut in new[] { 0.0, 10.0, 10.0, 30.0, 30.0, 40.0 })
            {
                archive.Record("vessel.parts", ut, ut);
            }

            archive.ThinTopic("vessel.parts", beforeUt: 40.0, spacingUt: 30.0);

            Assert.Equal(new[] { 0.0, 30.0, 30.0, 40.0 }, archive.Samples("vessel.parts").Select(sample => sample.ValidAt));
        }

        [Fact]
        public void ThinningATopicLeavesWhatAFartherCommandCentreIsStillOwed()
        {
            var clock = new ManualClock();
            var network = new StubNetwork();
            network.SetDelay("Far", "system", 50);
            var courier = new Courier(clock, network);
            var far = new List<object?>();
            courier.SubscribeStream("system", "vessel.parts", "Far", data => far.Add(data.Payload));

            for (var ut = 0; ut <= 40; ut++)
            {
                clock.AdvanceTo(ut);
                courier.Record("system", "vessel.parts", ut, ut);
            }
            courier.ThinTopic("system", "vessel.parts", beforeUt: 40, spacingUt: 30);
            clock.AdvanceTo(100);

            Assert.Equal(Enumerable.Range(0, 41).Cast<object?>(), far);
        }

        [Fact]
        public void KeepsTheSampleThatIsStillCurrentEvenThoughItIsOld()
        {
            // THE case, and the one a naive prune gets wrong. A slow-changing topic
            // records once and then says nothing for hours. That old sample is still
            // the topic's CURRENT value, because `ReadAtVantage` answers with the
            // latest sample at or before the vantage instant. Dropping everything
            // older than the cutoff deletes it, and the channel then answers null
            // forever with no error anywhere.
            //
            // Three samples on the slow topic rather than one, because `RetainFrom`
            // returns immediately below three: a one-or-two-sample topic asserts the
            // property against a prune that never ran.
            var archive = new Archive();
            archive.Record("vessel.name", "Odyssey I", 100);
            archive.Record("vessel.name", "Odyssey II", 200);
            archive.Record("vessel.name", "Odyssey", 300);
            archive.Record("vessel.altitude", 1.0, 2000);

            archive.PruneBefore(1000);

            var read = archive.ReadAtVantage("vessel.name", "ksc", 0, 1500);
            Assert.NotNull(read);
            Assert.Equal("Odyssey", read!.Value.Value);
            Assert.Equal(300, read.Value.ValidAt);

            // The prune did run: the unreachable middle name is gone, leaving the
            // birth sample and the one still current at the cutoff.
            var kept = archive.Samples("vessel.name");
            Assert.Equal(2, kept.Count);
            Assert.Equal(100, kept[0].ValidAt);
            Assert.Equal(300, kept[1].ValidAt);
        }

        [Fact]
        public void DropsWhatIsNoLongerReachableAndKeepsTheRest()
        {
            var archive = new Archive();
            for (var ut = 0; ut < 10; ut++)
            {
                archive.Record("t", ut, ut * 100);
            }

            archive.PruneBefore(550);

            // 500 is the newest sample at or before the cutoff, so it stays: it is
            // the answer for every read between 500 and 600. The birth sample at 0
            // stays too, against a rewind below every cursor. Everything between
            // them is unreachable and goes.
            var kept = archive.Samples("t");
            Assert.Equal(6, kept.Count);
            Assert.Equal(0, kept[0].ValidAt);
            Assert.Equal(500, kept[1].ValidAt);
            Assert.Equal(900, kept[kept.Count - 1].ValidAt);
        }

        [Fact]
        public void AReadThatCanNoLongerBeAnsweredSaysNothingRatherThanSomethingNewer()
        {
            // The safety property that makes pruning acceptable at all. After a
            // prune, a read that would have needed a dropped sample returns null.
            // The failure that matters is the other one: answering with a sample
            // NEWER than the vantage should be able to see is a future leak, and
            // this asserts it does not happen.
            var archive = new Archive();
            archive.Record("t", "first", 50);
            archive.Record("t", "second", 100);
            archive.Record("t", "old", 200);
            archive.Record("t", "new", 900);

            archive.PruneBefore(800);

            // The prune ran and dropped "second": it is the only sample no vantage
            // at or after the cutoff can reach.
            Assert.Equal(3, archive.Samples("t").Count);

            // Below the topic's birth there is nothing to say, and it says nothing.
            Assert.Null(archive.ReadAtVantage("t", "before-birth", 0, 20));

            // 150 is inside the pruned span, so the sample that would have answered
            // it is gone. The answer is the OLDER survivor, never the newer one.
            var insidePrunedSpan = archive.ReadAtVantage("t", "far", 0, 150);
            Assert.NotNull(insidePrunedSpan);
            Assert.Equal("first", insidePrunedSpan!.Value.Value);

            var atCutoff = archive.ReadAtVantage("t", "near", 0, 850);
            Assert.NotNull(atCutoff);
            Assert.Equal("old", atCutoff!.Value.Value);
        }

        [Fact]
        public void PruningTwiceChangesNothingTheSecondTime()
        {
            var archive = new Archive();
            for (var i = 0; i < 6; i++)
            {
                archive.Record("t", i, i * 10);
            }

            archive.PruneBefore(25);
            var afterFirst = archive.Samples("t").Count;
            archive.PruneBefore(25);

            // Idempotence is worth nothing if the first prune was itself a no-op,
            // which is what a prune that never runs looks like from here. Pin that
            // the first pass actually dropped something before comparing passes.
            Assert.Equal(5, afterFirst);
            Assert.Equal(afterFirst, archive.Samples("t").Count);
        }

        [Fact]
        public void ACutoffBelowEverythingKeepsEverything()
        {
            // Four samples, not two: below three `RetainFrom` returns before it
            // reaches the cutoff scan, so a two-sample topic proves nothing about
            // what a cutoff below everything does.
            var archive = new Archive();
            archive.Record("t", 1, 500);
            archive.Record("t", 2, 600);
            archive.Record("t", 3, 700);
            archive.Record("t", 4, 800);

            archive.PruneBefore(100);

            Assert.Equal(4, archive.Samples("t").Count);
        }

        [Fact]
        public void PrunesToTheLAGGIESTVantageRatherThanTheLatestOne()
        {
            // The cutoff the archive can derive on its own, with no knowledge of
            // delays: every vantage's cursor is where that vantage reads from, and
            // the cursor only ever moves forward. So the oldest cursor bounds what
            // is still reachable. Taking the newest instead would delete data the
            // laggy vantage has not read yet, which is the whole hazard.
            var archive = new Archive();
            for (var i = 0; i < 10; i++)
            {
                archive.Record("t", i, i * 100);
            }

            // A near vantage has read up to 900; a distant one only to 300.
            archive.ReadAtVantage("t", "near", 0, 900);
            archive.ReadAtVantage("t", "distant", 600, 900);

            archive.PruneToVantageCursors();

            var distant = archive.ReadAtVantage("t", "distant", 600, 900);
            Assert.NotNull(distant);
            Assert.Equal(300, distant!.Value.ValidAt);

            // Both halves of the choice, because "distant still reads 300" is also
            // true of an archive that never pruned at all. It DID prune, down to
            // the distant cursor and no further: 100 and 200 are gone, and 400,
            // which pruning to the NEAR cursor would have taken, is still here.
            var kept = archive.Samples("t");
            Assert.Equal(8, kept.Count);
            Assert.DoesNotContain(kept, s => s.ValidAt == 100 || s.ValidAt == 200);
            Assert.Contains(kept, s => s.ValidAt == 400);
        }

        [Fact]
        public void ATopicNoVantageHasReadIsLeftAlone()
        {
            // No cursor means no evidence about what is reachable, and a topic
            // nobody has subscribed to yet is exactly the one whose history a first
            // subscriber will want.
            //
            // Four samples: with two, `RetainFrom` bails on count before the
            // no-cursor guard can be the reason anything survived, so dropping the
            // guard would not have shown up here.
            var archive = new Archive();
            archive.Record("t", 1, 100);
            archive.Record("t", 2, 200);
            archive.Record("t", 3, 300);
            archive.Record("t", 4, 400);

            archive.PruneToVantageCursors();

            Assert.Equal(4, archive.Samples("t").Count);
        }

        [Fact]
        public void RetentionIsBoundedByTheWindowRatherThanBySessionLength()
        {
            // The defect stated as a measurement. A steady 1 Hz topic read by one
            // vantage should not accumulate an hour of samples just because the
            // session lasted an hour.
            var archive = new Archive();
            for (var ut = 0; ut < 3600; ut++)
            {
                archive.Record("t", ut, ut);
                archive.ReadAtVantage("t", "ksc", 5, ut);
                if (ut % 60 == 0)
                {
                    archive.PruneToVantageCursors();
                }
            }

            Assert.True(
                archive.Samples("t").Count < 120,
                "retained " + archive.Samples("t").Count + " samples of 3600, which is not bounded "
                    + "by the delay window");
        }

        [Fact]
        public void KeepsTheBirthSampleSoARewindBelowEveryCursorStillHasAnAnswer()
        {
            // Found by a pre-existing timeline-reset test rather than reasoned out,
            // and pinned here so the reason travels with the rule. A cursor only
            // describes a vantage that exists NOW. A quickload to an instant below
            // every cursor leaves the earliest sample as the only thing that can
            // answer, and pruning purely by cursor had deleted it.
            var archive = new Archive();
            archive.Record("t", "birth", 0);
            archive.Record("t", "early", 25);
            archive.Record("t", "mid", 50);
            archive.Record("t", "peak", 100);
            archive.ReadAtVantage("t", "ksc", 0, 100);

            archive.PruneToVantageCursors();

            // The prune was real: "early" and "mid" sat below the only cursor and
            // are gone. Keeping the birth sample matters precisely because its
            // neighbours do not survive.
            Assert.Equal(2, archive.Samples("t").Count);

            // The quickload: everything ahead of the new timeline goes.
            archive.ResetTimeline(20);

            var afterRewind = archive.ReadAtVantage("t", "fresh", 0, 20);
            Assert.NotNull(afterRewind);
            Assert.Equal("birth", afterRewind!.Value.Value);
        }

        [Fact]
        public void TheCourierActuallyPrunesAsItRecords()
        {
            // The wiring, not the rule. Every other test here calls the prune
            // directly, so all of them pass even if nothing ever invokes it, which
            // is how a mechanism ships inert. This one goes through `Courier.Record`
            // and observes the consequence.
            //
            // What it observes is the accepted COST rather than the benefit, because
            // pruning only ever drops samples no current vantage can reach and so
            // has no effect any current vantage can see. A vantage that arrives
            // LATE, with a delay large enough to put its scene below every existing
            // cursor, is the one thing that can tell: unpruned it would catch up on
            // mid-history, and pruned it gets the birth value.
            var clock = new ManualClock();
            var network = new StubNetwork();
            var courier = new Courier(clock, network);

            // far's row is set BEFORE the samples are recorded, because that is
            // when its light-time has to be true: each sample carries the delay
            // it was sent under (ArchiveSample.Stamp), so a row written after the
            // fact governs what is sent NEXT and never re-times a backlog that
            // already left under the ledger's default.
            network.SetDelay("far", "n", 250);

            var near = new List<object?>();
            courier.SubscribeStream("n", "t", "near", data => near.Add(data.Payload));

            for (var ut = 0; ut <= 300; ut += 10)
            {
                courier.Record("n", "t", "v" + ut, ut);
                clock.AdvanceTo(ut);
            }

            // `near` read at delay 0, so its cursor sits at 300 and everything below
            // it is unreachable, except the birth sample.
            Assert.Equal("v300", near[near.Count - 1]);

            var far = new List<object?>();
            courier.SubscribeStream("n", "t", "far", data => far.Add(data.Payload));

            // far's scene is 300 - 250 = 50. The sample valid at 50 was pruned, so
            // the honest answer is the birth value rather than a mid one.
            Assert.NotEmpty(far);
            Assert.Equal("v0", far[0]);
        }

        [Fact]
        public void TheCourierPrunesAReliableOrderedTopicAsItsSubscribersAreServed()
        {
            // The same observation as the test above, on the ordered lane. That lane
            // forwards the sample it captured at record time rather than re-reading
            // the archive when it lands, so unless a delivery also moves the
            // vantage's cursor, nothing on the topic ever does and retention holds
            // its whole history for as long as anybody is subscribed. At a radio's
            // frame rate that is a leak measured in minutes.
            var clock = new ManualClock();
            var network = new StubNetwork();
            var courier = new Courier(clock, network);
            network.SetDelay("far", "n", 250);

            var near = new List<object?>();
            courier.SubscribeStream("n", "t", "near", data => near.Add(data.Payload));

            for (var ut = 0; ut <= 300; ut += 10)
            {
                courier.Record("n", "t", "v" + ut, ut, Delivery.ReliableOrdered);
                clock.AdvanceTo(ut);
            }

            Assert.Equal("v300", near[near.Count - 1]);

            var far = new List<object?>();
            courier.SubscribeStream("n", "t", "far", data => far.Add(data.Payload));

            Assert.NotEmpty(far);
            Assert.Equal("v0", far[0]);
        }

        [Fact]
        public void AVantageNobodyReadsAtAnyMoreStopsHoldingItsTopicsHistory()
        {
            // A lagging vantage subscribes and leaves. Its cursor froze where it
            // last read, and retention prunes to the oldest cursor, so left
            // standing it would keep every later sample. The late arrival is how
            // that shows: with the history kept it catches up on a mid sample,
            // and with it pruned it gets the birth value.
            var clock = new ManualClock();
            var network = new StubNetwork();
            var courier = new Courier(clock, network);
            network.SetDelay("mid", "n", 100);
            network.SetDelay("far", "n", 250);

            courier.SubscribeStream("n", "t", "near", _ => { });
            var unsubscribe = courier.SubscribeStream("n", "t", "mid", _ => { });

            for (var ut = 0; ut <= 300; ut += 10)
            {
                courier.Record("n", "t", "v" + ut, ut);
                clock.AdvanceTo(ut);
            }
            unsubscribe();
            for (var ut = 310; ut <= 1000; ut += 10)
            {
                courier.Record("n", "t", "v" + ut, ut);
                clock.AdvanceTo(ut);
            }

            var far = new List<object?>();
            courier.SubscribeStream("n", "t", "far", data => far.Add(data.Payload));

            Assert.NotEmpty(far);
            Assert.Equal("v0", far[0]);
        }

        [Fact]
        public void KeepsTheEpochOnASurvivingSample()
        {
            // Two epochs and four samples, so this reads the epoch off a sample the
            // prune actually chose to retain rather than off a topic it declined to
            // touch, and a retained sample carrying the WRONG epoch is visible.
            var archive = new Archive();
            archive.Record("t", "a", 100, epoch: 7);
            archive.Record("t", "b", 200, epoch: 7);
            archive.Record("t", "c", 300, epoch: 9);
            archive.Record("t", "d", 900, epoch: 9);

            archive.PruneBefore(800);

            // The retained-at-cutoff sample keeps ITS epoch, which is only visible
            // when the topic carries more than one: reading epoch 7 back off a
            // single-epoch topic says nothing about whether the prune preserved it.
            var kept = archive.Samples("t");
            Assert.Equal(3, kept.Count);
            Assert.Equal(7, kept[0].Epoch);
            Assert.Equal(300, kept[1].ValidAt);
            Assert.Equal(9, kept[1].Epoch);
        }

        [Fact]
        public void KeepsEveryCopyTakenAtTheInstantThePruneCutsAt()
        {
            // The same instant is archived more than once: kept for the seat aboard
            // the craft, which no other vantage has been told of, and delivered to a
            // command centre in the dump on regain. Dropping all but the last of
            // them can drop the one the centre was delivered.
            var archive = new Archive();
            archive.Record("t", "first", 1, stamp: new DelayStamp(0.001));
            archive.Record("t", "seat-copy", 10, stamp: DelayStamp.DeliveredTo("seat", 0.0));
            archive.Record("t", "delivered-copy", 10, stamp: DelayStamp.DeliveredTo("ksc", 5.0));
            archive.Record("t", "later-seat-copy", 10, stamp: DelayStamp.DeliveredTo("seat", 0.0));
            archive.Record("t", "newest-seat-copy", 20, stamp: DelayStamp.DeliveredTo("seat", 0.0));
            archive.ReadAtInstant("t", "ksc", 15, 15);

            archive.PruneToVantageCursors();

            var served = archive.ReadAtInstant("t", "ksc", 25, 30);
            Assert.NotNull(served);
            Assert.Equal("delivered-copy", served!.Value.Value);
        }
    }
}
