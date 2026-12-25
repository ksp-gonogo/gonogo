using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class BreakawaysTests
    {
        [Theory]
        [InlineData(10)]
        [InlineData(11)]
        public void AMoveToACraftAsItComesApartIsTheGames(int movedAt)
        {
            var breakaways = new Breakaways();
            breakaways.CameApart("old", "new", 10);
            breakaways.MovedTo("new", movedAt);

            Assert.Equal("old", breakaways.CameApartFrom("new"));
        }

        [Fact]
        public void ACraftPickedLaterIsThePlayersChoice()
        {
            var breakaways = new Breakaways();
            breakaways.CameApart("old", "new", 10);
            breakaways.MovedTo("new", 500);

            Assert.Null(breakaways.CameApartFrom("new"));
        }

        [Fact]
        public void GoingBackToTheNewHalfByHandIsThePlayersChoice()
        {
            var breakaways = new Breakaways();
            breakaways.CameApart("old", "new", 10);
            breakaways.MovedTo("new", 10);
            breakaways.MovedTo("old", 500);
            breakaways.MovedTo("new", 900);

            Assert.Null(breakaways.CameApartFrom("new"));
        }
    }
}
