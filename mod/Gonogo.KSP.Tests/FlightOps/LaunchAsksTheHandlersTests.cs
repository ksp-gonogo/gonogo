using Gonogo.KSP.Tests.CurrencyDelay;
using Xunit;

namespace Gonogo.KSP.Tests.FlightOps
{
    /// <summary>
    /// The launch command is registered in a file that needs a running game, so
    /// its wiring to the launch handlers is held by its source. Without it an
    /// Uplink's handler registers, resolves and is never asked.
    /// </summary>
    public class LaunchAsksTheHandlersTests
    {
        [Fact]
        public void TheCapabilityIsDeclaredForUplinksToRegisterAgainst()
        {
            var uplink = CurrencyDelaySourceText.ReadRelative("FlightOpsUplink.cs");
            Assert.Contains("Id = LaunchHandlerCapability.Id", uplink);
        }

        [Fact]
        public void TheLaunchCommandHandsTheActiveHandlersToTheDispatch()
        {
            var uplink = CurrencyDelaySourceText.ReadRelative("FlightOpsUplink.cs");
            Assert.Contains(
                "FlightOpsCommandProvider.HandleLaunch(_actuator, args, host.Kernel.Active(LaunchHandlerCapability.Id))",
                uplink);
        }

        [Fact]
        public void AHandledLaunchIsFollowedLikeACraftFileLaunch()
        {
            var actuator = CurrencyDelaySourceText.ReadRelative("KspFlightOpsActuator.cs");
            Assert.Contains("public void FollowLaunch() => LaunchWatchdog.Begin();", actuator);
        }
    }
}
