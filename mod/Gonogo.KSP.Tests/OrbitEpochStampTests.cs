using System;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class OrbitEpochStampTests
    {
        /*
         * Rows of one flight traced every physics frame as a craft in a 60 km orbit of a moon came off
         * rails: the universal time, the epoch on the craft's orbit and the orbit's own place about the
         * moon in metres. On rails the orbit is worked out at the universal time, so its epoch is that
         * time. Off rails the driver stamps a step before the universal time, and another writer in the
         * same frame stamps the universal time itself.
         */
        private static readonly (double Ut, double Epoch, double X, double Y)[] OnRails =
        {
            (283.78000000003186, 283.78000000003186, -116773.56613916601, -232284.21030833077),
            (284.1800000000315, 284.1800000000315, -116598.81000961208, -232371.93104310357),
            (284.58000000003113, 284.58000000003113, -116423.98783306255, -232459.52033536579),
        };

        private const double Step = 0.019999999552965164;

        /* The instant the craft is at a place, read off its steady turn about the moon while on rails. */
        private static double InstantAt(double x, double y)
        {
            var first = OnRails[0];
            var last = OnRails[OnRails.Length - 1];
            var turned = Math.Atan2(last.Y, last.X) - Math.Atan2(first.Y, first.X);
            var rate = turned / (last.Epoch - first.Epoch);
            return first.Epoch + (Math.Atan2(y, x) - Math.Atan2(first.Y, first.X)) / rate;
        }

        [Theory]
        [InlineData(284.760000000478, -116345.2963386527, -232498.89262536139)]
        [InlineData(287.56000000002842, -115119.49379966804, -233107.91856469485)]
        [InlineData(293.16000000002333, -112658.33793656174, -234306.57150007202)]
        [InlineData(284.78000000003095, -116336.55201337014, -232503.26567899005)]
        [InlineData(287.58000000002841, -115110.72653659503, -233112.24553232489)]
        public void TheCraftIsAtTheOrbitsPlaceAtTheEpochTheGameStamped(double epoch, double x, double y)
        {
            var there = InstantAt(x, y);
            var described = OrbitEpochStamp.DescribedInstant(epoch);

            /* Nearer the described instant than an instant a step either side of it. */
            Assert.True(Math.Abs(there - described) < Math.Abs(there - (described + Step)));
            Assert.True(Math.Abs(there - described) < Math.Abs(there - (described - Step)));
        }

        [Theory]
        [InlineData(1_000_000.0, 0.02)]
        [InlineData(86_400.0, 0.04)]
        public void TheGameStampsAStepBeforeTheUniversalTime(double universalTime, double step)
        {
            Assert.Equal(universalTime - step, OrbitEpochStamp.GameStamp(universalTime, step), 9);
        }
    }
}
