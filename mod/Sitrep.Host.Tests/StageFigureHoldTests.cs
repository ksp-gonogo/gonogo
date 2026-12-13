using Xunit;

namespace Sitrep.Host.Tests
{
    public class StageFigureHoldTests
    {
        private readonly StageFigureHold<string> _hold = new StageFigureHold<string>();

        [Fact]
        public void AFlownCraftReadsItsSimulation()
        {
            Assert.Equal("eight stages", _hold.Read("ship", true, 100, () => "eight stages"));
        }

        [Fact]
        public void ACraftThatIsNotFlownKeepsItsFlownFiguresWithoutReadingTheSimulation()
        {
            _hold.Read("ship", true, 100, () => "eight stages");

            var reads = 0;
            var figures = _hold.Read("ship", false, 130, () => { reads++; return "one empty stage"; });

            Assert.Equal("eight stages", figures);
            Assert.Equal(0, reads);
        }

        [Fact]
        public void ACraftNeverFlownHasNoFigures()
        {
            _hold.Read("other", true, 100, () => "eight stages");

            Assert.Null(_hold.Read("ship", false, 130, () => "one empty stage"));
        }

        [Fact]
        public void AnUnfinishedSimulationDoesNotDropTheLastFigures()
        {
            _hold.Read("ship", true, 100, () => "eight stages");
            Assert.Null(_hold.Read("ship", true, 101, () => null));

            Assert.Equal("eight stages", _hold.Read("ship", false, 102, () => "one empty stage"));
        }

        /// <summary>A quickload to before the figures were read: they describe a flight that has not happened.</summary>
        [Fact]
        public void FiguresFromLaterThanNowAreDropped()
        {
            _hold.Read("ship", true, 100, () => "eight stages");

            Assert.Null(_hold.Read("ship", false, 90, () => "one empty stage"));
            Assert.Null(_hold.Read("ship", false, 200, () => "one empty stage"));
        }
    }
}
