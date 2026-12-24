using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class ConnectivitySettlesTests
    {
        [Fact]
        public void ReadingOneCraftBetweenAnotherDoesNotStartItsWaitAgain()
        {
            var settles = new ConnectivitySettles();
            var first = new object();
            var second = new object();

            Assert.True(settles.For(first).IsUnknown(first, 100.0, connected: false));
            Assert.True(settles.For(second).IsUnknown(second, 100.0, connected: false));
            Assert.False(settles.For(first).IsUnknown(first, 130.0, connected: false));
            Assert.False(settles.For(second).IsUnknown(second, 130.0, connected: false));
        }
    }
}
