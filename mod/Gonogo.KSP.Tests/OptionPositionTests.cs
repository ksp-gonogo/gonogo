using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class OptionPositionTests
    {
        private static readonly string[] Modes = { "AirBreathing", "ClosedCycle" };

        [Fact]
        public void AValueAmongTheEntriesIsAtItsPosition()
        {
            Assert.Equal(1d, OptionPosition.Of(Modes, "ClosedCycle"));
        }

        [Fact]
        public void AValueOutsideTheEntriesHasNoPosition()
        {
            Assert.Null(OptionPosition.Of(Modes, "Hybrid"));
        }

        [Fact]
        public void NoEntriesOrNoValueHasNoPosition()
        {
            Assert.Null(OptionPosition.Of(null, "ClosedCycle"));
            Assert.Null(OptionPosition.Of(Modes, null));
        }
    }
}
