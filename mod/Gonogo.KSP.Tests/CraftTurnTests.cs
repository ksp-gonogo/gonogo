using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class CraftTurnTests
    {
        /* Right, nose and belly as the game's own axes, which carry a point by the cross product of the angular velocity and its place. */
        private static readonly double[] Right = { 1, 0, 0 }, Nose = { 0, 1, 0 }, Belly = { 0, 0, 1 };

        private static double[] Moved(double[] w, double[] at) => new[]
        {
            w[1] * at[2] - w[2] * at[1],
            w[2] * at[0] - w[0] * at[2],
            w[0] * at[1] - w[1] * at[0],
        };

        private static double Along(double[] a, double[] b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

        [Theory]
        [InlineData(0.3, 0, 0)]
        [InlineData(0, 0.3, 0)]
        [InlineData(0, 0, 0.3)]
        [InlineData(-0.1, 0.2, 0.05)]
        public void EachRateIsHowFastTheCraftMovesThatWay(double x, double y, double z)
        {
            var w = new[] { x, y, z };
            var rates = CraftTurn.Rates(x, y, z)!.Value;
            // The nose rises away from the belly, goes to the right, and the top goes to the left.
            Assert.Equal(-Along(Moved(w, Nose), Belly), rates.Pitch, 12);
            Assert.Equal(Along(Moved(w, Nose), Right), rates.Yaw, 12);
            Assert.Equal(Along(Moved(w, Belly), Right), rates.Roll, 12);
        }

        [Fact]
        public void ATurnThatIsNotANumberIsNotAStillCraft()
        {
            Assert.Null(CraftTurn.Rates(double.NaN, 0, 0));
        }
    }
}
