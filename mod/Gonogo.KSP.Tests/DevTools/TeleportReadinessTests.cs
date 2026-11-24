using Gonogo.DevTools;
using Xunit;

namespace Gonogo.KSP.Tests.DevTools
{
    /// <summary>
    /// A teleport applied while the craft is still packed after a launch is
    /// overwritten when it unpacks, leaving a wrong or NaN orbit. It waits instead.
    /// </summary>
    public sealed class TeleportReadinessTests
    {
        [Fact]
        public void a_packed_craft_waits()
        {
            Assert.Equal("the active craft is still packed", TeleportReadiness.Waiting(true, true, true, true));
        }

        [Fact]
        public void a_craft_not_loaded_waits()
        {
            Assert.Equal("the active craft is not loaded", TeleportReadiness.Waiting(true, true, false, false));
        }

        [Fact]
        public void the_scene_not_ready_waits()
        {
            Assert.NotNull(TeleportReadiness.Waiting(false, true, true, false));
        }

        [Fact]
        public void a_loaded_unpacked_craft_is_teleported()
        {
            Assert.Null(TeleportReadiness.Waiting(true, true, true, false));
        }

        [Fact]
        public void no_craft_goes_on_to_the_teleport_s_own_refusal()
        {
            Assert.Null(TeleportReadiness.Waiting(true, false, false, false));
        }
    }
}
