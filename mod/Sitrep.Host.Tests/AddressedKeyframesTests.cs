using Xunit;

namespace Sitrep.Host.Tests
{
    public class AddressedKeyframesTests
    {
        [Fact]
        public void ACentreIsOwedTheTopicOnceBothTheGameIntervalAndTheRealFloorHavePassed()
        {
            var realSec = 0d;
            var keyframes = new AddressedKeyframes(() => realSec);
            Assert.False(keyframes.Due("topic", "ksc", 100, 30));

            keyframes.Said("topic", "ksc", 100);
            realSec = 10;
            Assert.False(keyframes.Due("topic", "ksc", 129, 30));
            Assert.True(keyframes.Due("topic", "ksc", 130, 30));
            Assert.Equal(new[] { "ksc" }, keyframes.DueCentres("topic", 130, 30));
            Assert.Empty(keyframes.DueCentres("other", 130, 30));

            keyframes.Said("topic", "ksc", 130);
            realSec = 10.5;
            Assert.False(keyframes.Due("topic", "ksc", 100000, 30));
        }

        [Fact]
        public void TheIntervalRunsFromTheLatestLanding()
        {
            var realSec = 0d;
            var keyframes = new AddressedKeyframes(() => realSec);

            keyframes.Said("topic", "ksc", 500);
            keyframes.Said("topic", "ksc", 100);
            realSec = 10;

            Assert.False(keyframes.Due("topic", "ksc", 529, 30));
            Assert.True(keyframes.Due("topic", "ksc", 530, 30));
        }
    }
}
