using Gonogo.KSP.Tests.CurrencyDelay;
using Xunit;

namespace Gonogo.KSP.Tests.FlightOps
{
    /// <summary>
    /// <c>ksp.closeFlightResults</c> closes the game's Flight Results dialog only while it is
    /// displaying and does nothing otherwise. Read off the shipped source because
    /// <see cref="Gonogo.KSP.KspFlightOpsActuator"/> reaches the game's dialog, which does not run headlessly.
    /// </summary>
    public class CloseFlightResultsTests
    {
        private static string Body() =>
            CurrencyDelaySourceText.MethodBody(
                CurrencyDelaySourceText.ReadRelative("KspFlightOpsActuator.cs"),
                "public CommandResult CloseFlightResults()");

        [Fact]
        public void ClosesTheDialogOnlyBehindItsDisplayingFlag()
        {
            var body = Body();
            var check = body.IndexOf("FlightResultsDialog.isDisplaying");
            var close = body.IndexOf("FlightResultsDialog.Close()");

            Assert.True(check >= 0);
            Assert.True(check < close);
            Assert.Equal(close, body.LastIndexOf("FlightResultsDialog.Close()"));
        }

        [Fact]
        public void SucceedsWhenThereIsNoDialogToClose()
        {
            Assert.Contains("return CommandResult.Ok();", Body());
            Assert.DoesNotContain("CommandResult.Fail", Body());
        }

        [Fact]
        public void LeavesTheRevertsAlone()
        {
            var source = CurrencyDelaySourceText.ReadRelative("KspFlightOpsActuator.cs");
            Assert.DoesNotContain(
                "FlightResultsDialog",
                CurrencyDelaySourceText.MethodBody(source, "public CommandResult RevertToLaunch()"));
        }
    }
}
