using Xunit;

namespace Gonogo.KSP.Tests
{
    public class TidalLockTests
    {
        [Fact]
        public void A_locked_body_whose_live_flag_a_mod_cleared_is_still_locked()
        {
            Assert.Equal(true, TidalLock.Of(definition: true, live: false));
        }

        [Fact]
        public void A_body_the_definition_leaves_free_is_free()
        {
            Assert.Equal(false, TidalLock.Of(definition: false, live: false));
        }

        [Fact]
        public void A_body_outside_the_definition_is_locked_when_its_live_flag_is_set()
        {
            Assert.Equal(true, TidalLock.Of(definition: null, live: true));
        }

        [Fact]
        public void A_body_outside_the_definition_with_a_clear_live_flag_is_not_known()
        {
            Assert.Null(TidalLock.Of(definition: null, live: false));
        }
    }
}
