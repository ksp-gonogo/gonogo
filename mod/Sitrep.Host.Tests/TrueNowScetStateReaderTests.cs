using System.Collections.Generic;
using Sitrep.Host.Alarms;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class TrueNowScetStateReaderTests
    {
        private static TrueNowScetStateReader Reading(object? payload) =>
            new TrueNowScetStateReader((_, _) => payload, 10);

        private static Dictionary<string, object?> Coverage(string? source) => new Dictionary<string, object?>
        {
            ["percent"] = 42.5,
            ["meta"] = source == null ? null : new Dictionary<string, object?> { ["source"] = source },
        };

        [Theory]
        [InlineData("vessel:abc")]
        [InlineData("game")]
        [InlineData(null)]
        public void A_payload_about_this_craft_the_game_or_nobody_answers(string? source)
        {
            var reading = Reading(Coverage(source)).Read("vessel:abc", "scan.coverage.Kerbin", "percent");
            Assert.Equal(ScetReadingStatus.Observed, reading.Status);
            Assert.Equal(42.5, reading.Value);
        }

        [Fact]
        public void A_payload_about_another_craft_never_answers()
        {
            Assert.Equal(
                ScetReadingStatus.NotObservable,
                Reading(Coverage("vessel:other")).Read("vessel:abc", "scan.coverage.Kerbin", "percent").Status);
        }

        [Fact]
        public void Nothing_recorded_and_a_missing_field_are_not_observed_never_zero()
        {
            Assert.Equal(ScetReadingStatus.NotObservable, Reading(null).Read("vessel:abc", "t", "percent").Status);
            Assert.Equal(
                ScetReadingStatus.NotObservable,
                Reading(Coverage("game")).Read("vessel:abc", "t", "missing").Status);
        }
    
        [Fact]
        public void A_topic_that_publishes_one_number_is_read_with_an_empty_path_and_a_null_is_not_observed()
        {
            var lit = Reading(61.25).Read("vessel:abc", "scansat.coverage.Kerbin.8", "");
            Assert.Equal(ScetReadingStatus.Observed, lit.Status);
            Assert.Equal(61.25, lit.Value);
            Assert.Equal(
                ScetReadingStatus.NotObservable,
                Reading(null).Read("vessel:abc", "scansat.coverage.Kerbin.8", "").Status);
            Assert.Equal(
                ScetReadingStatus.NotObservable,
                Reading(Coverage("game")).Read("vessel:abc", "t", "").Status);
        }
    }
}
