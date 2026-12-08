using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class TickMeanTests
    {
        // The lit OX-STAT on the c58 craft: 0.179 EC/s on a tick its sun line is clear, 0 on a tick it is blocked.
        private const double Lit = 0.17898;
        private const double Step = 0.02;

        [Fact]
        public void APanelWhoseTicksFlickerToZeroReadsAsWhatItDeliveredAcrossTheWindow()
        {
            var mean = new TickMean<string>();
            for (var i = 0; i < 50; i++)
            {
                // One tick in four blocked, ending on a blocked tick: the one a single-tick read would show.
                mean.Note("panel", i % 4 == 3 ? 0.0 : Lit, Step);
            }
            mean.Note("panel", 0.0, Step);
            mean.Close();

            var read = mean.MeanOr("panel", fallback: 0.0);
            Assert.InRange(read, 0.13, 0.14);
        }

        [Fact]
        public void EachTickCountsForTheGameTimeItCovers()
        {
            var mean = new TickMean<string>();
            mean.Note("panel", Lit, 0.02);
            mean.Note("panel", 0.0, 0.06);
            mean.Close();

            Assert.Equal(Lit / 4, mean.MeanOr("panel", fallback: -1), 9);
        }

        [Fact]
        public void AKeyNoTickNotedReadsAsTheFallback()
        {
            var mean = new TickMean<string>();
            mean.Note("panel", Lit, Step);
            mean.Close();
            mean.Close();

            Assert.Equal(0.05, mean.MeanOr("panel", fallback: 0.05));
            Assert.Equal(0.07, mean.MeanOr("other", fallback: 0.07));
        }

        [Fact]
        public void TheReadHoldsUntilTheNextClose()
        {
            var mean = new TickMean<string>();
            mean.Note("panel", Lit, Step);
            mean.Close();
            mean.Note("panel", 0.0, Step);

            Assert.Equal(Lit, mean.MeanOr("panel", fallback: 0.0), 9);
        }

        [Fact]
        public void ATickWithNoLengthOrNoFigureIsIgnored()
        {
            var mean = new TickMean<string>();
            mean.Note("panel", Lit, Step);
            mean.Note("panel", 0.0, 0.0);
            mean.Note("panel", double.NaN, Step);
            mean.Close();

            Assert.Equal(Lit, mean.MeanOr("panel", fallback: 0.0), 9);
        }
    }
}
