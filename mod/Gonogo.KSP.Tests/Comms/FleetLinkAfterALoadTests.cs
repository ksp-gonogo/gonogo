using System;
using System.Collections.Generic;
using Xunit;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// A scene load makes every craft anew, and the game marks the link of the one
    /// it loads as down until its network has been solved. That is no reading of
    /// the link, so it must not be reported as a loss of contact.
    /// </summary>
    [Collection(CommsCoreUplinkStatics.Name)]
    public class FleetLinkAfterALoadTests
    {
        private static readonly Guid Craft = Guid.NewGuid();

        private static Vessel Loaded(bool connected)
        {
            var vessel = UnityStandIns.Craft(Craft, UnityStandIns.Link(connected));
            vessel.loaded = true;
            return vessel;
        }

        private static FleetLinkReader Reader(List<string>? lines = null) =>
            new FleetLinkReader { Log = (_, line) => lines?.Add(line) };

        [Fact]
        public void ACraftJustLoadedHasNoReadingUntilTheGameHasSolvedItsLink()
        {
            var reader = Reader();
            Assert.True(reader.Read(Loaded(connected: true), null, 90.0));

            var vessel = Loaded(connected: false);
            Assert.Null(reader.Read(vessel, null, 100.0));

            vessel.connection = UnityStandIns.Link(true);
            Assert.True(reader.Read(vessel, null, 100.4));
        }

        [Fact]
        public void ALinkLostAfterItWasUpIsReportedAtOnce()
        {
            var reader = Reader();
            var vessel = Loaded(connected: true);
            Assert.True(reader.Read(vessel, null, 100.0));

            vessel.connection = UnityStandIns.Link(false);
            Assert.False(reader.Read(vessel, null, 100.2));
        }

        [Fact]
        public void ACraftThatStaysDownAfterTheLoadIsReportedDown()
        {
            var reader = Reader();
            var vessel = Loaded(connected: false);

            Assert.Null(reader.Read(vessel, null, 100.0));
            Assert.False(reader.Read(vessel, null, 100.0 + ConnectivitySettle.WindowSeconds + 0.1));
        }

        [Fact]
        public void ReadingOtherCraftBetweenDoesNotStartTheWaitAgain()
        {
            var reader = Reader();
            var vessel = Loaded(connected: false);
            var other = UnityStandIns.Craft(Guid.NewGuid(), UnityStandIns.Link(false));
            other.loaded = true;

            Assert.Null(reader.Read(vessel, null, 100.0));
            Assert.Null(reader.Read(other, null, 100.0));
            reader.KeepOnly(new HashSet<Guid> { Craft, other.id });
            Assert.False(reader.Read(vessel, null, 104.0));
        }

        [Fact]
        public void ALoadedCraftsLinkIsTracedOnceForEachStateItIsIn()
        {
            var lines = new List<string>();
            var reader = Reader(lines);
            var vessel = Loaded(connected: true);

            reader.Read(vessel, null, 100.0);
            reader.Read(vessel, null, 100.2);
            Assert.Single(lines);

            vessel.connection = UnityStandIns.Link(false);
            reader.Read(vessel, null, 100.4);
            reader.Read(vessel, null, 100.6);
            Assert.Equal(2, lines.Count);
            Assert.Contains("connected=False", lines[1]);
        }
    }
}
