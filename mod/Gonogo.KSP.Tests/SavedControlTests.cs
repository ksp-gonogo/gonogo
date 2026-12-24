using CommNet;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>The control of a craft on rails, part by part, as the game's own command module decides it for a loaded one.</summary>
    public class SavedControlTests
    {
        private static SavedControlPart Probe() => new SavedControlPart
        {
            Supplied = true, RequiresPilot = true, RemoteControl = true, RequiresTelemetry = true,
        };

        private static SavedControlPart Pod(int crew, int pilots) => new SavedControlPart
        {
            Supplied = true, RequiresPilot = true, RemoteControl = true, RequiresTelemetry = true,
            MinimumCrew = 1, Seats = 3, Crew = crew, ActiveCrew = crew, Pilots = pilots,
        };

        private static VesselControlState Of(SavedControlPart part, bool connected = true, bool signalRequired = false) =>
            SavedControl.Of(new[] { part }, connected, signalRequired);

        [Theory]
        [InlineData(true, false, VesselControlState.ProbeFull)]
        [InlineData(true, true, VesselControlState.ProbeFull)]
        [InlineData(false, false, VesselControlState.ProbePartial)]
        [InlineData(false, true, VesselControlState.Probe)]
        public void AProbeCoreHasTheControlItsLinkAllows(bool connected, bool signalRequired, VesselControlState expected)
        {
            Assert.Equal(expected, Of(Probe(), connected, signalRequired));
        }

        [Fact]
        public void AProbeCoreThatNeedsNoTelemetryKeepsFullControlWithNoLink()
        {
            var probe = Probe();
            probe.RequiresTelemetry = false;

            Assert.Equal(VesselControlState.ProbeFull, Of(probe, connected: false));
        }

        [Fact]
        public void APartWithNothingToRunOnGivesNoControl()
        {
            var probe = Probe();
            probe.Supplied = false;
            var pod = Pod(1, 1);
            pod.Supplied = false;

            Assert.Equal(VesselControlState.Probe, Of(probe));
            Assert.Equal(VesselControlState.Kerbal, Of(pod));
        }

        [Fact]
        public void AHibernatingPartGivesPartialControl()
        {
            var probe = Probe();
            probe.Hibernating = true;
            var pod = Pod(1, 1);
            pod.Hibernating = true;

            Assert.Equal(VesselControlState.ProbePartial, Of(probe));
            Assert.Equal(VesselControlState.KerbalPartial, Of(pod));
        }

        [Theory]
        [InlineData(1, true, VesselControlState.KerbalFull)]
        [InlineData(1, false, VesselControlState.KerbalFull)]
        [InlineData(0, true, VesselControlState.KerbalFull)]
        [InlineData(0, false, VesselControlState.KerbalPartial)]
        public void ACrewedPodNeedsAPilotOrALink(int pilots, bool connected, VesselControlState expected)
        {
            Assert.Equal(expected, Of(Pod(1, pilots), connected));
        }

        [Fact]
        public void APodThatCannotBeFlownFromAfarNeedsAPilotWhateverItsLink()
        {
            var pod = Pod(1, 0);
            pod.RemoteControl = false;

            Assert.Equal(VesselControlState.KerbalPartial, Of(pod));
        }

        [Fact]
        public void APodWithTooFewFitToActGivesNoControl()
        {
            var unfit = Pod(1, 0);
            unfit.ActiveCrew = 0;

            Assert.Equal(VesselControlState.Kerbal, Of(Pod(0, 0)));
            Assert.Equal(VesselControlState.Kerbal, Of(unfit));
        }

        [Theory]
        [InlineData(true, 1, VesselControlState.KerbalFull)]
        [InlineData(true, 0, VesselControlState.KerbalPartial)]
        [InlineData(false, 0, VesselControlState.None)]
        public void ASeatIsAsGoodAsWhoSitsInIt(bool active, int pilots, VesselControlState expected)
        {
            Assert.Equal(expected, Of(new SavedControlPart { Seat = true, OccupantActive = active, Pilots = pilots }, connected: false));
        }

        [Fact]
        public void ACraftHasTheBestControlAnyPartGives()
        {
            Assert.Equal(VesselControlState.ProbeFull, SavedControl.Of(new[] { Pod(0, 0), Probe() }, true, false));
            Assert.Equal(VesselControlState.KerbalFull, SavedControl.Of(new[] { Probe(), Pod(1, 1) }, true, false));
        }

        [Fact]
        public void ACraftWithNoPartToControlItHasNone()
        {
            Assert.Equal(VesselControlState.None, SavedControl.Of(new SavedControlPart[0], true, false));
        }
    }
}
