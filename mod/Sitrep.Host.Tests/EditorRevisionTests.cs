using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>The rule for when the craft in the editor is read again and when its revision steps.</summary>
    public class EditorRevisionTests
    {
        private static EditorRevision Opened()
        {
            var revision = new EditorRevision();
            revision.Entered(0);
            return revision;
        }

        [Fact]
        public void TheFirstReadAfterOpeningIsRevisionOneOnceTheDebounceHasPassed()
        {
            var revision = Opened();

            Assert.False(revision.ShouldBuild(0.1, false, false));
            Assert.True(revision.ShouldBuild(0.4, false, false));
            Assert.Equal(1, revision.Pending);
            revision.Built();
            Assert.Equal(1, revision.Revision);
        }

        [Fact]
        public void ManyEventsForOneEditAreOneStep()
        {
            var revision = Opened();
            revision.Built();

            revision.EditEvent(1.0);
            revision.EditEvent(1.0);
            revision.EditEvent(1.1);
            revision.CraftReplaced(1.2);

            Assert.True(revision.ShouldBuild(1.6, false, false));
            revision.Built();

            Assert.Equal(2, revision.Revision);
            Assert.False(revision.ShouldBuild(5, false, false));
        }

        [Fact]
        public void EachEditIsItsOwnStep()
        {
            var revision = Opened();
            revision.Built();

            revision.EditEvent(1);
            revision.Built();
            revision.EditEvent(2);
            revision.Built();

            Assert.Equal(3, revision.Revision);
        }

        [Fact]
        public void ACraftReplacedSoonAfterAnEventIsThatEditsRebuildAndDoesNotStep()
        {
            var revision = Opened();
            revision.Built();
            revision.EditEvent(10);
            revision.Built();

            revision.CraftReplaced(14);

            Assert.True(revision.ShouldBuild(14.4, false, false));
            Assert.Equal(2, revision.Pending);
            revision.Built();
            Assert.Equal(2, revision.Revision);
        }

        [Fact]
        public void ARenameIsPublishedAgainAtTheSameRevision()
        {
            var revision = Opened();
            revision.Built();
            var before = revision.Revision;

            revision.Renamed(20);

            Assert.False(revision.ShouldBuild(20.1, false, false));
            Assert.True(revision.ShouldBuild(20.4, false, false));
            Assert.Equal(before, revision.Pending);
            revision.Built();
            Assert.Equal(before, revision.Revision);
        }

        [Fact]
        public void ACraftReplacedWithNoRecentEventIsAnEditOfItsOwn()
        {
            var revision = Opened();
            revision.Built();
            revision.EditEvent(10);
            revision.Built();

            revision.CraftReplaced(10 + EditorRevision.EventWindowSeconds + 1);

            Assert.Equal(3, revision.Pending);
        }

        [Fact]
        public void NothingIsReadWhileAPartIsHeldAndTheEditIsReadWhenItIsDropped()
        {
            var revision = Opened();
            revision.Built();
            revision.EditEvent(1);

            Assert.False(revision.ShouldBuild(5, false, partHeld: true));
            Assert.True(revision.ShouldBuild(5, false, partHeld: false));
        }

        [Fact]
        public void ADeltaVSimulationFinishingRepublishesTheSameRevision()
        {
            var revision = Opened();
            revision.Built();

            Assert.True(revision.ShouldBuild(5, deltaVChanged: true, partHeld: false));
            Assert.Equal(1, revision.Pending);
            revision.Built();
            Assert.Equal(1, revision.Revision);
        }

        [Fact]
        public void AnIdleEditorIsNeverReadAgain()
        {
            var revision = Opened();
            revision.Built();

            Assert.False(revision.ShouldBuild(100, false, false));
        }

        [Fact]
        public void ReopeningTheEditorContinuesTheCountSoARevisionNeverRepeats()
        {
            var revision = Opened();
            revision.Built();
            revision.EditEvent(1);
            revision.Built();

            revision.Entered(100);
            revision.Built();

            Assert.Equal(3, revision.Revision);
        }

        [Fact]
        public void AFailedReadIsRetriedAfterTheDebounceAndKeepsTheEditWaiting()
        {
            var revision = Opened();

            revision.Failed(1);

            Assert.False(revision.ShouldBuild(1.1, false, false));
            Assert.True(revision.ShouldBuild(1.4, false, false));
            Assert.Equal(1, revision.Pending);
        }
    }
}
