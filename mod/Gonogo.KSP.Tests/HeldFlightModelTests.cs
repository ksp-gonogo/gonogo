using System.Collections.Generic;
using Gonogo.KSP;
using Sitrep.Contract;
using Sitrep.Core;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class HeldFlightModelTests
    {
        private static object? Copy(Dictionary<string, object?>? raw) =>
            raw == null ? null : new Dictionary<string, object?>(raw);

        /// <summary>The UTs a 30 UT keyframe channel emits at, sampled once a second at 1x.</summary>
        private static List<double> EmittedAt(HeldFlightModel held, System.Func<double, ulong> keyAt, System.Action read)
        {
            var realSec = 0d;
            var emitter = new ChannelEmitter(
                new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                () => realSec);
            var emitted = new List<double>();
            for (var ut = 0; ut <= 90; ut++)
            {
                realSec = ut;
                var sample = held.Take(
                    keyAt(ut),
                    () =>
                    {
                        read();
                        return new Dictionary<string, object?> { ["key"] = keyAt(ut) };
                    },
                    ut);
                if (emitter.Decide("vessel.flightModel", held.Wire(sample, Copy), sample.Ut).ShouldEmit)
                {
                    emitted.Add(sample.Ut);
                }
            }
            return emitted;
        }

        [Fact]
        public void ACraftThatHoldsStillIsReadOnceAndKeyframedOnTheDeclaredInterval()
        {
            var reads = 0;

            var emitted = EmittedAt(new HeldFlightModel(), _ => 7UL, () => reads++);

            Assert.Equal(new double[] { 0, 30, 60, 90 }, emitted);
            Assert.Equal(1, reads);
        }

        [Fact]
        public void AChangedCraftIsReadAndSentAtOnce()
        {
            var reads = 0;

            var emitted = EmittedAt(new HeldFlightModel(), ut => ut < 10 ? 7UL : 8UL, () => reads++);

            Assert.Equal(new double[] { 0, 10, 30, 60, 90 }, emitted);
            Assert.Equal(2, reads);
        }

        [Fact]
        public void ForgettingReadsTheCraftAgain()
        {
            var held = new HeldFlightModel();
            var reads = 0;
            Dictionary<string, object?> Read()
            {
                reads++;
                return new Dictionary<string, object?>();
            }

            held.Take(7UL, Read, 0);
            held.Forget();
            held.Take(7UL, Read, 1);

            Assert.Equal(2, reads);
        }

        [Fact]
        public void NoCraftIsHeldAsNothing()
        {
            var held = new HeldFlightModel();

            var sample = held.Take(0UL, () => null, 0);

            Assert.Null(held.Wire(sample, Copy));
        }
    }
}
