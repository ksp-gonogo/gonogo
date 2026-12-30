using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class StandingContractsTests
    {
        private static StandingContracts<string> ReadAt(double ut)
        {
            var standing = new StandingContracts<string>();
            standing.Answer(true, "career", ut, () => "two active");
            return standing;
        }

        [Fact]
        public void the_board_last_read_stands_while_the_game_is_still_filling_it() =>
            Assert.Equal("two active", ReadAt(100).Answer(false, "career", 101, () => "empty"));

        [Fact]
        public void a_loaded_board_is_the_one_read_even_when_it_is_empty() =>
            Assert.Equal("empty", ReadAt(100).Answer(true, "career", 101, () => "empty"));

        [Fact]
        public void another_save_or_an_earlier_time_has_no_board_rather_than_this_one()
        {
            Assert.Null(ReadAt(100).Answer(false, "other", 101, () => "empty"));
            Assert.Null(ReadAt(100).Answer(false, "career", 50, () => "empty"));
            Assert.Null(new StandingContracts<string>().Answer(false, "career", 101, () => "empty"));
        }
    }
}
