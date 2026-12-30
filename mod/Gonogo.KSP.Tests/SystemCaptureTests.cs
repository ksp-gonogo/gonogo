using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The bodies and the roster of every vessel are read in every scene of a
    /// loaded game, not only in flight, and never from a vessel list that is
    /// still being filled. The active vessel is read in flight alone.
    /// </summary>
    public class SystemCaptureTests
    {
        [Fact]
        public void InFlightTheSystemIsReadOnceFlightIsReadyAsBefore()
        {
            Assert.True(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: true, inFlight: true, flightReady: true, listed: 7, inGameState: 7));
            Assert.False(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: true, inFlight: true, flightReady: false, listed: 7, inGameState: 7));
        }

        [Fact]
        public void AtTheSpaceCentreTheTrackingStationAndInAnEditorTheSystemIsReadThoughFlightIsNotReady()
        {
            Assert.True(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: true, inFlight: false, flightReady: false, listed: 34, inGameState: 34));
            Assert.True(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: true, inFlight: false, flightReady: false, listed: 0, inGameState: 0));
        }

        [Fact]
        public void AListStillBeingFilledIsNotReadOutOfFlightEither()
        {
            Assert.False(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: true, inFlight: false, flightReady: false, listed: 0, inGameState: 34));
        }

        [Fact]
        public void InAnEditorWhoseVesselListIsEmptyTheBodiesAreReadAndTheRosterIsNot()
        {
            /* The vehicle editor, in a save with 34 vessels: the list holds none, so it does not stand. */
            Assert.False(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: true, inFlight: false, flightReady: false, listed: 0, inGameState: 34));
            Assert.True(SystemCapture.ReadsTheBodies(globalsPresent: true, inAGame: true));
        }

        [Fact]
        public void TheBodiesAreReadWhileAFlightIsStillLoadingAndNotOutsideAGame()
        {
            Assert.False(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: true, inFlight: true, flightReady: false, listed: 0, inGameState: 7));
            Assert.True(SystemCapture.ReadsTheBodies(globalsPresent: true, inAGame: true));
            Assert.False(SystemCapture.ReadsTheBodies(globalsPresent: true, inAGame: false));
            Assert.False(SystemCapture.ReadsTheBodies(globalsPresent: false, inAGame: true));
        }

        [Fact]
        public void NothingIsReadWithNoGameLoadedOrBeforeTheGamesGlobalsExist()
        {
            Assert.False(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: false, inFlight: false, flightReady: false, listed: 0, inGameState: null));
            Assert.False(SystemCapture.ReadsTheSystem(globalsPresent: false, inAGame: true, inFlight: false, flightReady: false, listed: 0, inGameState: 0));
            Assert.False(SystemCapture.ReadsTheSystem(globalsPresent: false, inAGame: true, inFlight: true, flightReady: true, listed: 3, inGameState: 3));
        }

        [Fact]
        public void TheActiveVesselIsReadInFlightAlone()
        {
            Assert.True(SystemCapture.ReadsTheActiveVessel(globalsPresent: true, flightReady: true));
            Assert.False(SystemCapture.ReadsTheActiveVessel(globalsPresent: true, flightReady: false));
            Assert.False(SystemCapture.ReadsTheActiveVessel(globalsPresent: false, flightReady: true));
        }

        [Fact]
        public void PlantedFlagsAreListedAtTheSpaceCentreAndTheTrackingStationThoughFlightIsNotReady()
        {
            Assert.True(SystemCapture.ReadsPlantedFlags(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: true, inFlight: false, flightReady: false, listed: 34, inGameState: 34)));
            Assert.True(SystemCapture.ReadsPlantedFlags(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: true, inFlight: false, flightReady: false, listed: 0, inGameState: 0)));
        }

        [Fact]
        public void PlantedFlagsAreNotListedFromAListStillBeingFilledOrWithNoGameLoaded()
        {
            Assert.False(SystemCapture.ReadsPlantedFlags(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: true, inFlight: false, flightReady: false, listed: 0, inGameState: 34)));
            Assert.False(SystemCapture.ReadsPlantedFlags(SystemCapture.ReadsTheSystem(globalsPresent: true, inAGame: false, inFlight: false, flightReady: false, listed: 0, inGameState: null)));
        }

        [Theory]
        [InlineData(true, true, true)]
        [InlineData(true, false, false)]
        public void InFlightEveryOtherCraftIsReadOnceTheFlownOneIsKnown(bool stands, bool flownKnown, bool reads)
        {
            Assert.Equal(reads, SystemCapture.ReadsTheOtherCraft(stands, "FLIGHT", flightReady: true, flownKnown, flownLost: false));
        }

        [Fact]
        public void AFlightStillLoadingReadsNoOtherCraft()
        {
            Assert.False(SystemCapture.ReadsTheOtherCraft(true, "FLIGHT", flightReady: false, flownKnown: true, flownLost: false));
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public void TheOtherCraftAreStillReadFromTheWreckOfTheFlownOne(bool flightReady)
        {
            Assert.True(SystemCapture.ReadsTheOtherCraft(true, "FLIGHT", flightReady, flownKnown: false, flownLost: true));
        }

        [Fact]
        public void LeavingAWreckForACraftStillLoadingReadsNoOtherCraft()
        {
            Assert.False(SystemCapture.ReadsTheOtherCraft(false, "FLIGHT", flightReady: false, flownKnown: false, flownLost: true));
        }

        [Theory]
        [InlineData("SPACECENTER")]
        [InlineData("TRACKSTATION")]
        public void WithNoFlightEveryCraftIsReadOnceTheListStands(string scene)
        {
            Assert.True(SystemCapture.ReadsTheOtherCraft(true, scene, flightReady: false, flownKnown: false, flownLost: false));
            Assert.False(SystemCapture.ReadsTheOtherCraft(false, scene, flightReady: false, flownKnown: false, flownLost: false));
        }

        [Theory]
        [InlineData("EDITOR")]
        [InlineData("MAINMENU")]
        public void ASceneWhoseClockIsStoppedReadsNone(string scene)
        {
            Assert.False(SystemCapture.ReadsTheOtherCraft(true, scene, flightReady: false, flownKnown: false, flownLost: false));
        }
    }
}
