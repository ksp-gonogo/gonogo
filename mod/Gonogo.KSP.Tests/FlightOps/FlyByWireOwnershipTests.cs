using Gonogo.KSP.Tests.CurrencyDelay;
using Xunit;

namespace Gonogo.KSP.Tests.FlightOps
{
    /// <summary>
    /// The fly-by-wire override belongs to the craft it was armed on. The
    /// actuator needs a live scene, so its wiring is reachable only as source
    /// text: each check below is a path by which an arm would outlive a vessel
    /// switch, either still flying the craft switched away from or carried onto
    /// the craft switched to while the widget reads it as disarmed.
    /// </summary>
    public class FlyByWireOwnershipTests
    {
        private static string Body(string declaration) =>
            CurrencyDelaySourceText.MethodBody(
                CurrencyDelaySourceText.ReadRelative("KspVesselActuator.cs"), declaration);

        [Fact]
        public void TheOverrideDisarmsOnceAnotherCraftIsReported()
        {
            var body = Body("private void ApplyFlyByWireOverride(");

            Assert.Contains("DisarmIfArmedOnAnotherCraft(ActiveVesselScope.Current)", body);
        }

        [Fact]
        public void AnAxisCommandNeverCarriesTheArmOntoAnotherCraft()
        {
            var body = Body("public CommandResult SetControlAxes(");

            Assert.Contains("DisarmIfArmedOnAnotherCraft(vessel)", body);
            Assert.DoesNotContain("AttachFlyByWire(", body);
        }

        [Fact]
        public void DisarmingOnAnotherCraftIsAFullDisarm()
        {
            var body = Body("private void DisarmIfArmedOnAnotherCraft(");

            Assert.Contains("ReferenceEquals(_attachedVessel, reported)", body);
            Assert.Contains("DisarmFlyByWire()", body);
        }

        [Fact]
        public void ArmingNamesTheCraftThatCarriesTheOverrideForTheReadback()
        {
            Assert.Contains("FlyByWireReadback.Set(vessel)", Body("public CommandResult SetFlyByWire("));
        }

        [Fact]
        public void EveryDisarmClearsTheReadbackSoItCannotOutliveTheOverride()
        {
            Assert.Contains("FlyByWireReadback.Set(null)", Body("private void DisarmFlyByWire("));
        }

        [Fact]
        public void TheControlCaptureReadsTheOverrideAgainstTheVesselItDescribes()
        {
            var host = CurrencyDelaySourceText.ReadRelative("KspHost.cs");
            var body = CurrencyDelaySourceText.MethodBody(host, "private static Dictionary<string, object?> BuildControl(");

            Assert.Contains("FlyByWireReadback.IsArmedOn(vessel)", body);
        }

        [Fact]
        public void ArmingStartsTheLeaseAndEveryDisarmEndsIt()
        {
            Assert.Contains("_fbwLease.Renew(", Body("public CommandResult SetFlyByWire("));
            Assert.Contains("_fbwLease.Release()", Body("private void DisarmFlyByWire("));
        }

        [Fact]
        public void AHoldRenewsOnlyAnArmedOverride()
        {
            var body = Body("public CommandResult HoldFlyByWire(");

            Assert.Contains("_fbw.Enabled", body);
            Assert.Contains("_fbwLease.Renew(", body);
        }

        [Fact]
        public void ALapsedLeaseDisarmsTheOverrideBeforeItIsApplied()
        {
            var body = Body("private void ApplyFlyByWireOverride(");

            Assert.Contains("_fbwLease.HasLapsed(", body);
            Assert.True(body.IndexOf("HasLapsed(", System.StringComparison.Ordinal) < body.IndexOf("st.pitch", System.StringComparison.Ordinal));
        }

        [Fact]
        public void EveryAttachAndDetachMovesBothHalvesOfTheOverride()
        {
            foreach (var declaration in new[] { "private void AttachFlyByWire(", "private void DetachFlyByWire(" })
            {
                var body = Body(declaration);

                Assert.Contains("_flyByWireCallback", body);
                Assert.Contains("_beforeSasCallback", body);
            }
        }

        [Fact]
        public void ThePlayersStickIsClearedBeforeSasOnlyWhileArmed()
        {
            var body = Body("private void ClearStickBeforeSas(");

            var gate = body.IndexOf("!_fbw.Enabled", System.StringComparison.Ordinal);
            Assert.True(gate >= 0);
            foreach (var axis in new[] { "st.pitch = 0f", "st.yaw = 0f", "st.roll = 0f" })
            {
                Assert.True(body.IndexOf(axis, System.StringComparison.Ordinal) > gate, axis);
            }
        }

        [Fact]
        public void SasDecayIsGivenBackInTheSamePassAndOnEveryDetach()
        {
            var body = Body("private void ApplyFlyByWireOverride(");

            var restore = body.IndexOf("RestoreSasDecay()", System.StringComparison.Ordinal);
            Assert.True(restore >= 0);
            Assert.True(restore < body.IndexOf("return;", System.StringComparison.Ordinal));
            Assert.Contains("RestoreSasDecay()", Body("private void DetachFlyByWire("));
        }

        [Fact]
        public void AHeldAxisMovesTheAttitudeSasHolds()
        {
            Assert.Contains("TellSasOfStick(", Body("private void ApplyFlyByWireOverride("));
            Assert.Contains("LockRotation(vessel.ReferenceTransform.rotation)", Body("private static void TellSasOfStick("));
        }

        [Fact]
        public void TranslationAndTrimsAreAlwaysTheOverrides()
        {
            var body = Body("private void ApplyFlyByWireOverride(");

            foreach (var write in new[]
            {
                "st.X = _fbw.X;", "st.Y = _fbw.Y;", "st.Z = _fbw.Z;",
                "st.pitchTrim = _fbw.PitchTrim;", "st.yawTrim = _fbw.YawTrim;", "st.rollTrim = _fbw.RollTrim;",
            })
            {
                Assert.Contains(write, body);
            }
        }
    }
}
