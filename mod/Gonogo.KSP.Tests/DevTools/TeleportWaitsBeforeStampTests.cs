using System;
using Gonogo.KSP.Tests.CurrencyDelay;
using Xunit;

namespace Gonogo.KSP.Tests.DevTools
{
    /// <summary>
    /// The readiness check runs before the ledger stamps a request as applied, so a
    /// request that waits for its craft is applied later rather than dropped. Read as
    /// source because the poll reads the live flight scene.
    /// </summary>
    public sealed class TeleportWaitsBeforeStampTests
    {
        [Fact]
        public void readiness_is_checked_before_the_request_is_admitted()
        {
            var body = CurrencyDelaySourceText.MethodBody(
                CurrencyDelaySourceText.ReadRelative("../GonogoDevTools/GonogoDevTeleport.cs"),
                "private void Poll()");
            var wait = body.IndexOf("TeleportReadiness.Waiting(", StringComparison.Ordinal);
            var admit = body.IndexOf("_ledger!.Admit(", StringComparison.Ordinal);
            Assert.True(wait >= 0 && admit > wait, "the poll must wait for a ready craft before it admits the request");
        }
    }
}
