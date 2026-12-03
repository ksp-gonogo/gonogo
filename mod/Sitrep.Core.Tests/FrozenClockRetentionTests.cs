using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Core;
using Xunit;

using StreamData = Sitrep.Contract.StreamData<object?>;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// The archive stays bounded while the game's clock stands still, as it does
    /// in the VAB and SPH, where every sample is recorded at one instant.
    /// </summary>
    public class FrozenClockRetentionTests
    {
        private const double FrozenUt = 1000;
        private const int Bound = 300;

        /// <summary>How many samples of <paramref name="topic"/> the Courier's archive of the node "system" holds.</summary>
        private static int Held(Courier courier, string topic)
        {
            var archiveFor = typeof(Courier).GetMethod("ArchiveFor", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!;
            return ((Archive)archiveFor.Invoke(courier, new object[] { "system" })!).Samples(topic).Count;
        }

        [Fact]
        public void AnEventStreamRecordedAtOneInstantStaysBoundedAndEverySampleIsDeliveredInOrder()
        {
            var clock = new ManualClock(FrozenUt);
            var courier = new Courier(clock, new StubNetwork());
            var delivered = new List<object?>();
            courier.SubscribeStream("system", "kos.sim.result", "KSC", data => delivered.Add(data.Payload));

            var most = 0;
            for (var i = 0; i < 5400; i++)
            {
                courier.Record("system", "kos.sim.result", i, FrozenUt, Delivery.ReliableOrdered);
                clock.AdvanceTo(FrozenUt);
                most = System.Math.Max(most, Held(courier, "kos.sim.result"));
            }

            Assert.Equal(Enumerable.Range(0, 5400).Cast<object?>(), delivered);
            Assert.InRange(most, 1, Bound);
        }

        [Fact]
        public void AStateTopicRecordedAtOneInstantStaysBoundedAndStillReadsItsNewestValue()
        {
            var clock = new ManualClock(FrozenUt);
            var courier = new Courier(clock, new StubNetwork());
            var delivered = new List<object?>();
            courier.SubscribeStream("system", "editor.craft", "KSC", data => delivered.Add(data.Payload));

            for (var i = 0; i < 2000; i++)
            {
                courier.Record("system", "editor.craft", i, FrozenUt);
                clock.AdvanceTo(FrozenUt);
            }

            Assert.InRange(Held(courier, "editor.craft"), 1, Bound);
            Assert.Equal(1999, delivered[delivered.Count - 1]);

            var late = new List<object?>();
            courier.SubscribeStream("system", "editor.craft", "KSC", data => late.Add(data.Payload));
            Assert.Equal(new object?[] { 1999 }, late);
        }

        [Fact]
        public void NothingIsDroppedWhileACommandCentreIsStillOwedTheInstant()
        {
            var clock = new ManualClock(FrozenUt);
            var network = new StubNetwork();
            network.SetDelay("Far", "system", 10);
            var courier = new Courier(clock, network);
            var near = new List<object?>();
            var far = new List<object?>();
            courier.SubscribeStream("system", "kos.sim.result", "KSC", data => near.Add(data.Payload));
            courier.SubscribeStream("system", "kos.sim.result", "Far", data => far.Add(data.Payload));

            for (var i = 0; i < 1000; i++)
            {
                courier.Record("system", "kos.sim.result", i, FrozenUt, Delivery.ReliableOrdered);
                clock.AdvanceTo(FrozenUt);
            }

            Assert.Equal(1000, near.Count);
            Assert.Empty(far);
            Assert.Equal(1000, Held(courier, "kos.sim.result"));

            clock.AdvanceTo(FrozenUt + 10);

            Assert.Equal(Enumerable.Range(0, 1000).Cast<object?>(), far);
        }

        [Fact]
        public void ADeliveredSampleTheArchiveHasDroppedIsHeldByNothing()
        {
            var clock = new ManualClock(FrozenUt);
            var courier = new Courier(clock, new StubNetwork());
            var delivered = 0;
            courier.SubscribeStream("system", "kos.sim.result", "KSC", _ => delivered++);

            var payloads = RecordPayloads(courier, clock, 500);
            System.GC.Collect();
            System.GC.WaitForPendingFinalizers();
            System.GC.Collect();

            Assert.Equal(500, delivered);
            // The first sample of a topic is always kept, so it is left out.
            Assert.Equal(0, payloads.Skip(1).Take(200).Count(payload => payload.IsAlive));
            System.GC.KeepAlive(courier);
        }

        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        private static List<System.WeakReference> RecordPayloads(Courier courier, ManualClock clock, int count)
        {
            var payloads = new List<System.WeakReference>();
            for (var i = 0; i < count; i++)
            {
                var payload = new object();
                payloads.Add(new System.WeakReference(payload));
                courier.Record("system", "kos.sim.result", payload, FrozenUt, Delivery.ReliableOrdered);
                clock.AdvanceTo(FrozenUt);
            }
            return payloads;
        }

        [Fact]
        public void ASaveKeptFromLongBeforeDoesNotHoldTheFrozenInstantWhole()
        {
            var clock = new ManualClock(FrozenUt);
            var courier = new Courier(clock, new StubNetwork());
            courier.RetainHistoryFrom(FrozenUt - 600);
            var delivered = 0;
            courier.SubscribeStream("system", "kos.sim.result", "KSC", _ => delivered++);

            for (var i = 0; i < 3000; i++)
            {
                courier.Record("system", "kos.sim.result", i, FrozenUt, Delivery.ReliableOrdered);
                clock.AdvanceTo(FrozenUt);
            }

            Assert.Equal(3000, delivered);
            Assert.InRange(Held(courier, "kos.sim.result"), 1, Bound);
        }

        [Fact]
        public void ACopyStampedForOneCommandCentreKeepsTheSampleEveryVantageMayReadBeforeIt()
        {
            var archive = new Archive();
            archive.Record("vessel.flight", "birth", 50);
            archive.Record("vessel.flight", "older", 100);
            archive.Record("vessel.flight", "aboard", 100);
            archive.Record("vessel.flight", "dumped to Far", 100, stamp: DelayStamp.DeliveredTo("Far", 30));
            archive.Record("vessel.flight", "later", 200);
            archive.ReadAtInstant("vessel.flight", "KSC", 100, nowUt: 100);

            archive.PruneToVantageCursors();

            Assert.Equal(
                new object?[] { "birth", "aboard", "dumped to Far", "later" },
                archive.Samples("vessel.flight").Select(sample => sample.Value));
            Assert.Equal("aboard", archive.ReadAtInstant("vessel.flight", "KSC", 100, nowUt: 100)!.Value.Value);
            Assert.Equal("dumped to Far", archive.ReadAtInstant("vessel.flight", "Far", 100, nowUt: 130)!.Value.Value);
        }

        [Fact]
        public void SamplesAtDifferentInstantsAreLeftToTheCutoffAlone()
        {
            var archive = new Archive();
            foreach (var ut in new[] { 100.0, 105.0, 110.0, 115.0, 120.0 })
            {
                archive.Record("vessel.flight", ut, ut);
            }
            archive.ReadAtInstant("vessel.flight", "KSC", 112);

            archive.PruneToVantageCursors();

            Assert.Equal(new[] { 100.0, 110.0, 115.0, 120.0 }, archive.Samples("vessel.flight").Select(sample => sample.ValidAt));
        }
    }
}
