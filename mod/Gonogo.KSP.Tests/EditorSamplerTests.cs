using System;
using System.Collections.Generic;
using Gonogo.KSP;
using Sitrep.Host;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The producer of <c>editor.craft</c> and <c>editor.parts</c> against a fake
    /// editor floor: the craft is read after an edit and not every tick, the
    /// revision steps once for an edit, and the editor being left is reported once.
    /// </summary>
    public class EditorSamplerTests
    {
        private sealed class FakeFloor : IEditorFloor
        {
            public bool IsOpen = true;
            public double Clock;
            public bool PartHeld;
            public bool DvReady = true;
            public bool Replaced;
            public bool ReadFails;
            public int Reads;
            public int LaunchReads;
            public string Site = "LaunchPad";
            public string Name = "Hopper";
            public ulong Unannounced;
            public int Session = 1;
            public bool LaunchFails;

            /* A read after an edit differs from the one before it unless this is cleared, as an edit that changed nothing reads. */
            public bool EditsChangeTheCraft = true;

            /* The thrust of the craft's first stage as the game's ΔV simulation last worked it out. */
            public double StageThrust = 162.9;

            /* The kerbals' weight by the id of the part they sit in. When set, the craft is read as a pod and a tank, every list, row and array built again for each read as the game's floor builds them. */
            public Dictionary<string, double>? Crew;

            private EditorRead Crewed(int revision, bool dvReady)
            {
                var rows = new List<object?>
                {
                    new Dictionary<string, object?> { ["id"] = "pod", ["dryMass"] = 2.6, ["position"] = new double[] { 0, 1.5, 0 }, ["modules"] = new List<object?> { "ModuleCommand" } },
                    new Dictionary<string, object?> { ["id"] = "tank", ["dryMass"] = 0.5, ["position"] = new double[] { 0, 0, 0 }, ["modules"] = new List<object?>() },
                };
                var craft = new Dictionary<string, object?>
                {
                    ["revision"] = revision,
                    ["dvReady"] = dvReady,
                    ["name"] = Name,
                    ["mass"] = 7.1,
                    ["dryMass"] = 3.1,
                    ["centreOfMass"] = new double[] { 0, 0.4, 0 },
                };
                EditorCrewMass.Add(craft, rows, Crew!);
                return new EditorRead
                {
                    Craft = craft,
                    Parts = new Dictionary<string, object?> { ["revision"] = revision, ["parts"] = rows },
                    Physics = new Dictionary<string, object?> { ["revision"] = revision, ["parts"] = new List<object?> { new Dictionary<string, object?> { ["id"] = "pod", ["crewCapacity"] = 3 } } },
                };
            }

            bool IEditorFloor.IsOpen => IsOpen;
            int IEditorFloor.Session => Session;
            double IEditorFloor.Clock => Clock;
            bool IEditorFloor.PartHeld => PartHeld;
            bool IEditorFloor.DvReady => DvReady;
            string IEditorFloor.LaunchSite => Site;
            string IEditorFloor.ShipName => Name;
            ulong IEditorFloor.Unannounced => Unannounced;

            public IDictionary<string, object?>? ReadLaunch()
            {
                LaunchReads++;
                if (LaunchFails)
                {
                    throw new InvalidOperationException("no spawn point");
                }

                return new Dictionary<string, object?> { ["siteName"] = Site };
            }

            public bool TakeCraftReplaced()
            {
                var replaced = Replaced;
                Replaced = false;
                return replaced;
            }

            public EditorRead Read(int revision, bool dvReady)
            {
                Reads++;
                if (ReadFails)
                {
                    throw new InvalidOperationException("the craft was torn");
                }

                if (Crew != null)
                {
                    return Crewed(revision, dvReady);
                }

                return new EditorRead
                {
                    Craft = new Dictionary<string, object?> { ["revision"] = revision, ["dvReady"] = dvReady, ["name"] = Name, ["thrust"] = StageThrust },
                    Parts = new Dictionary<string, object?>
                    {
                        ["revision"] = revision,
                        ["parts"] = new List<object?> { new Dictionary<string, object?> { ["mass"] = EditsChangeTheCraft ? Reads : 1 } },
                    },
                    Physics = new Dictionary<string, object?> { ["revision"] = revision },
                };
            }
        }

        private static (FakeFloor Floor, EditorSampler Sampler) Opened()
        {
            var floor = new FakeFloor();
            return (floor, new EditorSampler(floor));
        }

        /* Opens the editor and takes the first read once the debounce has passed. */
        private static EditorSample? Settle(FakeFloor floor, EditorSampler sampler, double at)
        {
            floor.Clock = at;
            sampler.Capture(at);
            floor.Clock = at + 0.5;
            return sampler.Capture(at);
        }

        [Fact]
        public void TheCraftIsReadOnceItHasSettledAfterOpeningTheEditor()
        {
            var (floor, sampler) = Opened();

            Assert.Null(sampler.Capture(0)!.Craft);
            floor.Clock = 0.5;
            var sample = sampler.Capture(1);

            Assert.NotNull(sample);
            Assert.Equal(1, sample!.Craft!["revision"]);
            Assert.Equal(1, sample.Parts!["revision"]);
        }

        [Fact]
        public void AnIdleEditorIsNotReadOnEveryTick()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);

            for (var tick = 0; tick < 100; tick++)
            {
                floor.Clock = 2 + tick * 0.02;
                Assert.Null(sampler.Capture(2));
            }

            Assert.Equal(1, floor.Reads);
        }

        [Fact]
        public void AnEditIsReadOnceAndStepsTheRevisionOnce()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);

            floor.Clock = 5;
            sampler.EditEvent();
            sampler.EditEvent();
            sampler.EditEvent();
            floor.Clock = 5.1;
            Assert.Null(sampler.Capture(5));
            floor.Clock = 5.5;
            var sample = sampler.Capture(5);

            Assert.Equal(2, sample!.Craft!["revision"]);
            Assert.Equal(2, sampler.Revision);
            floor.Clock = 6;
            Assert.Null(sampler.Capture(6));
            Assert.Equal(2, floor.Reads);
        }

        [Fact]
        public void NothingIsReadWhileAPartIsHeld()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);
            floor.Clock = 5;
            sampler.EditEvent();
            floor.PartHeld = true;
            floor.Clock = 9;

            Assert.Null(sampler.Capture(9));

            floor.PartHeld = false;
            Assert.NotNull(sampler.Capture(9));
        }

        [Fact]
        public void TheDeltaVSimulationFinishingPublishesTheSameRevisionAgain()
        {
            var (floor, sampler) = Opened();
            floor.DvReady = false;
            var first = Settle(floor, sampler, 1);

            floor.DvReady = true;
            floor.Clock = 3;
            var second = sampler.Capture(3);

            Assert.Equal(false, first!.Craft!["dvReady"]);
            Assert.Equal(true, second!.Craft!["dvReady"]);
            Assert.Equal(first.Craft["revision"], second.Craft["revision"]);
        }

        [Fact]
        public void FiguresWorkedOutAfterTheCraftWasReadArePublishedAtTheSameRevision()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);

            /* The game's simulation stays ready through an edit and gives the old craft's figures until it has run again. */
            sampler.EditEvent();
            floor.Clock = 3;
            var edited = sampler.Capture(3);
            floor.StageThrust = 593.7;
            sampler.DeltaVCalculated();
            floor.Clock = 4;
            var worked = sampler.Capture(4);

            Assert.Equal(162.9, edited!.Craft!["thrust"]);
            Assert.Equal(593.7, worked!.Craft!["thrust"]);
            Assert.Equal(edited.Craft["revision"], worked.Craft["revision"]);
        }

        [Fact]
        public void ASimulationThatWorksOutTheSameFiguresPublishesNothing()
        {
            var (floor, sampler) = Opened();
            floor.EditsChangeTheCraft = false;
            Settle(floor, sampler, 1);

            sampler.DeltaVCalculated();
            floor.Clock = 3;

            Assert.Null(sampler.Capture(3));
        }

        [Fact]
        public void PartsShieldedAfterTheEditWasReadAreReadAgainAsAStepOfTheRevision()
        {
            var (floor, sampler) = Opened();
            var first = Settle(floor, sampler, 1);

            floor.Unannounced = 7;
            floor.Clock = 3;
            Assert.Null(sampler.Capture(3));
            floor.Clock = 3.5;
            var second = sampler.Capture(3);

            Assert.Equal((int)first!.Craft!["revision"]! + 1, second!.Craft!["revision"]);
            floor.Clock = 4;
            Assert.Null(sampler.Capture(4));
        }

        [Fact]
        public void ACraftReadWithItsPartsAlreadyShieldedIsNotReadAgainForIt()
        {
            var (floor, sampler) = Opened();
            floor.Unannounced = 7;
            Settle(floor, sampler, 1);

            floor.Clock = 3;
            Assert.Null(sampler.Capture(3));
            floor.Clock = 3.5;
            Assert.Null(sampler.Capture(3));
            Assert.Equal(1, floor.Reads);
        }

        [Fact]
        public void RenamingTheCraftPublishesItAgainAtTheSameRevisionWithTheNewName()
        {
            var (floor, sampler) = Opened();
            var first = Settle(floor, sampler, 1);

            floor.Name = "Hopper Two";
            floor.Clock = 3;
            Assert.Null(sampler.Capture(3));
            floor.Clock = 3.5;
            var second = sampler.Capture(3);

            Assert.Equal("Hopper", first!.Craft!["name"]);
            Assert.Equal("Hopper Two", second!.Craft!["name"]);
            Assert.Equal(first.Craft["revision"], second.Craft["revision"]);
            floor.Clock = 4;
            Assert.Null(sampler.Capture(4));
        }

        [Fact]
        public void ANameStillBeingTypedIsReadOnceItHasStopped()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);

            floor.Name = "H";
            floor.Clock = 3;
            Assert.Null(sampler.Capture(3));
            floor.Name = "Ho";
            floor.Clock = 3.2;
            Assert.Null(sampler.Capture(3.2));
            floor.Clock = 3.6;
            var read = sampler.Capture(3.6);

            Assert.Equal("Ho", read!.Craft!["name"]);
        }

        [Fact]
        public void LeavingTheEditorWithdrawsBothOnceAndThenSaysNothing()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);

            floor.IsOpen = false;
            var gone = sampler.Capture(2);

            Assert.NotNull(gone);
            Assert.Null(gone!.Craft);
            Assert.Null(gone.Parts);
            Assert.Null(sampler.Capture(3));
        }

        [Fact]
        public void NothingIsSaidBeforeTheEditorHasBeenOpen()
        {
            var (floor, sampler) = Opened();
            floor.IsOpen = false;

            Assert.Null(sampler.Capture(1));
        }

        [Fact]
        public void ReopeningTheEditorIsANewRevision()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);
            floor.IsOpen = false;
            sampler.Capture(2);

            floor.IsOpen = true;
            var sample = Settle(floor, sampler, 10);

            Assert.Equal(2, sample!.Craft!["revision"]);
        }

        [Fact]
        public void ACraftReplacedWithNoEventIsAnEditOfItsOwn()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);

            floor.Replaced = true;
            floor.Clock = 50;
            sampler.Capture(50);
            floor.Clock = 51;
            var sample = sampler.Capture(51);

            Assert.Equal(2, sample!.Craft!["revision"]);
        }

        [Fact]
        public void AReadThatFailsIsLoggedAndRetriedLaterWithoutSteppingTheRevision()
        {
            var floor = new FakeFloor();
            var log = new List<string>();
            var sampler = new EditorSampler(floor, log.Add);
            floor.ReadFails = true;

            Assert.Null(Settle(floor, sampler, 1));
            Assert.Single(log);
            floor.ReadFails = false;
            floor.Clock = 2;
            var sample = sampler.Capture(2);

            Assert.Equal(1, sample!.Craft!["revision"]);
        }

        [Fact]
        public void PhysicsIsReadWithTheCraftAtTheSameRevision()
        {
            var (floor, sampler) = Opened();

            var sample = Settle(floor, sampler, 1);

            Assert.Equal(sample!.Craft!["revision"], sample.Physics!["revision"]);
        }

        [Fact]
        public void TheLaunchSiteIsReadAtOnceOnOpeningAndNotAgainForAnEdit()
        {
            var (floor, sampler) = Opened();
            floor.Clock = 1;
            var opening = sampler.Capture(1);
            floor.Clock = 1.5;
            var firstCraft = sampler.Capture(1);
            floor.Clock = 5;
            sampler.EditEvent();
            floor.Clock = 6;
            var edit = sampler.Capture(6);

            Assert.NotNull(opening!.Launch);
            Assert.Null(opening.Craft);
            Assert.Null(firstCraft!.Launch);
            Assert.Null(edit!.Launch);
            Assert.Equal(1, floor.LaunchReads);
        }

        [Fact]
        public void ChangingTheLaunchSiteReadsItAloneWithoutANewRevision()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);

            floor.Site = "Runway";
            floor.Clock = 3;
            var sample = sampler.Capture(3);

            Assert.True(sample!.Open);
            Assert.Null(sample.Craft);
            Assert.Equal("Runway", sample.Launch!["siteName"]);
            Assert.Equal(1, sampler.Revision);
        }

        [Fact]
        public void ASiteThatCannotBeReadIsNotRetriedEveryTick()
        {
            var (floor, sampler) = Opened();
            floor.LaunchFails = true;
            Settle(floor, sampler, 1);

            for (var tick = 0; tick < 20; tick++)
            {
                floor.Clock = 3 + tick * 0.02;
                sampler.Capture(3);
            }

            Assert.Equal(1, floor.LaunchReads);
        }

        [Fact]
        public void LeavingTheEditorForgetsTheSiteSoReopeningReadsItAgain()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);
            floor.IsOpen = false;
            sampler.Capture(2);

            floor.IsOpen = true;
            floor.Clock = 10;
            var reopening = sampler.Capture(10);

            Assert.NotNull(reopening!.Launch);
        }

        private static Func<string, bool> Subscribed(params string[] topics)
        {
            var set = new HashSet<string>(topics);
            return set.Contains;
        }

        private static readonly string[] EveryTopic = { "editor.craft", "editor.parts", "editor.physics", "editor.launch" };

        /* The host drops a publish nobody subscribes to, so the craft read before a client subscribed is told again to that client. */
        [Fact]
        public void AClientThatSubscribesAfterTheCraftWasReadIsToldTheCurrentCraftAtOnce()
        {
            var (floor, sampler) = Opened();
            floor.Clock = 1;
            sampler.Capture(1, Subscribed());
            floor.Clock = 1.5;
            var read = sampler.Capture(1, Subscribed());
            Assert.NotNull(read!.Craft);

            floor.Clock = 40;
            Assert.Null(sampler.Capture(40, Subscribed()));
            var told = sampler.Capture(40, Subscribed(EveryTopic));

            Assert.NotNull(told);
            Assert.Equal(1, told!.Craft!["revision"]);
            Assert.NotNull(told.Launch);
            Assert.Equal(new HashSet<string>(EveryTopic), told.Only);
            Assert.Equal(1, floor.Reads);
        }

        [Fact]
        public void ASubscriberThatWasToldIsNotToldAgainWhileItStaysSubscribed()
        {
            var (floor, sampler) = Opened();
            floor.Clock = 1;
            sampler.Capture(1, Subscribed(EveryTopic));
            floor.Clock = 1.5;
            Assert.NotNull(sampler.Capture(1, Subscribed(EveryTopic)));

            floor.Clock = 20;
            Assert.Null(sampler.Capture(20, Subscribed(EveryTopic)));
            Assert.Null(sampler.Capture(21, Subscribed(EveryTopic)));
        }

        [Fact]
        public void OnlyTheTopicsANewSubscriberAsksForAreToldAgain()
        {
            var (floor, sampler) = Opened();
            floor.Clock = 1;
            sampler.Capture(1, Subscribed("editor.craft"));
            floor.Clock = 1.5;
            Assert.NotNull(sampler.Capture(1, Subscribed("editor.craft")));

            floor.Clock = 30;
            var again = sampler.Capture(30, Subscribed("editor.craft", "editor.launch"));

            Assert.Equal(new HashSet<string> { "editor.launch" }, again!.Only);
            Assert.NotNull(again.Launch);
        }

        [Fact]
        public void ATopicThatLostItsSubscribersIsToldAgainWhenOneReturns()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);
            floor.Clock = 10;
            sampler.Capture(10, Subscribed("editor.physics"));
            Assert.Null(sampler.Capture(11, Subscribed("editor.physics")));
            sampler.Capture(12, Subscribed());

            floor.Clock = 20;
            var again = sampler.Capture(20, Subscribed("editor.physics"));

            Assert.Equal(new HashSet<string> { "editor.physics" }, again!.Only);
        }

        [Fact]
        public void ALateSubscriberAfterTheEditorWasLeftIsToldTheTopicsHoldNothing()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);
            floor.IsOpen = false;
            sampler.Capture(2, Subscribed());

            var told = sampler.Capture(3, Subscribed("editor.craft"));

            Assert.False(told!.Open);
            Assert.Equal(new HashSet<string> { "editor.craft" }, told.Only);
            Assert.Null(sampler.Capture(4, Subscribed("editor.craft")));
        }

        [Fact]
        public void LeavingTheEditorTellsASubscriberOnceAndNotAgainOnTheNextTick()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);
            sampler.Capture(1.6, Subscribed(EveryTopic));
            floor.IsOpen = false;

            Assert.False(sampler.Capture(2, Subscribed(EveryTopic))!.Open);
            Assert.Null(sampler.Capture(3, Subscribed(EveryTopic)));
        }

        /* The scene change from one hangar to the other, seen as an editor that never reported closed. */
        [Fact]
        public void ACraftReadInAnotherEditorSceneIsWithdrawnBeforeAnythingIsReadInTheNewOne()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);
            sampler.Capture(1.6, Subscribed(EveryTopic));

            floor.Session = 2;
            var withdrawn = sampler.Capture(2, Subscribed(EveryTopic));

            Assert.False(withdrawn!.Open);
            Assert.Null(withdrawn.Craft);
            Assert.Equal(1, floor.Reads);
        }

        [Fact]
        public void TheNewSceneIsReadAfterTheWithdrawal()
        {
            var (floor, sampler) = Opened();
            Settle(floor, sampler, 1);
            floor.Session = 2;
            sampler.Capture(2, Subscribed(EveryTopic));

            floor.Clock = 3;
            sampler.Capture(3, Subscribed(EveryTopic));
            floor.Clock = 3.5;
            var read = sampler.Capture(3, Subscribed(EveryTopic));

            Assert.NotNull(read!.Craft);
            Assert.Equal(2, floor.Reads);
        }

        [Fact]
        public void ASubscriberDuringTheFirstReadOfASceneIsToldTheTopicsHoldNothingYet()
        {
            var (floor, sampler) = Opened();
            floor.Clock = 1;
            sampler.Capture(1, Subscribed());
            floor.Clock = 1.1;
            var told = sampler.Capture(1, Subscribed("editor.craft"));

            Assert.False(told!.Open);
            Assert.Equal(new HashSet<string> { "editor.craft" }, told.Only);
        }

        /* One edit event and the read that follows it, once the debounce has passed. */
        private static EditorSample? Edit(FakeFloor floor, EditorSampler sampler, double at, string? raisedBy = null)
        {
            floor.Clock = at;
            sampler.EditEvent(raisedBy);
            floor.Clock = at + 0.5;
            return sampler.Capture(at);
        }

        [Fact]
        public void AnEditEventThatChangedNothingPublishesNothingAndKeepsTheRevision()
        {
            var (floor, sampler) = Opened();
            floor.EditsChangeTheCraft = false;
            Settle(floor, sampler, 1);

            var published = 0;
            for (var second = 0; second < 180; second++)
            {
                if (Edit(floor, sampler, 5 + second) != null)
                {
                    published++;
                }
            }

            Assert.Equal(0, published);
            Assert.Equal(1, sampler.Revision);
            Assert.Equal(181, floor.Reads);
        }

        [Fact]
        public void ACrewedCraftWhoseCrewEventsChangeNothingIsPublishedOnce()
        {
            var (floor, sampler) = Opened();
            floor.Crew = new Dictionary<string, double> { ["pod"] = 0.28 };
            var first = Settle(floor, sampler, 1);

            var published = 0;
            for (var second = 0; second < 262; second++)
            {
                /* The seats are read into a new table for every read, in whatever order the game lists them. */
                floor.Crew = new Dictionary<string, double> { ["pod"] = 0.28 };
                if (Edit(floor, sampler, 5 + second, "onEditorShipCrewModified") != null)
                {
                    published++;
                }
            }

            Assert.Equal(2.88, ((Dictionary<string, object?>)((List<object?>)first!.Parts!["parts"]!)[0]!)["dryMass"]);
            Assert.Equal(0, published);
            Assert.Equal(1, sampler.Revision);
        }

        [Fact]
        public void AKerbalMovedToAnotherPartStepsTheRevision()
        {
            var (floor, sampler) = Opened();
            floor.Crew = new Dictionary<string, double> { ["pod"] = 0.28 };
            Settle(floor, sampler, 1);
            Edit(floor, sampler, 5, "onEditorShipCrewModified");

            floor.Crew = new Dictionary<string, double> { ["tank"] = 0.28 };
            var sample = Edit(floor, sampler, 6, "onEditorShipCrewModified");

            Assert.Equal(2, sample!.Craft!["revision"]);
        }

        [Fact]
        public void AnEditThatChangesTheCraftAfterOnesThatDidNotStepsTheRevisionOnce()
        {
            var (floor, sampler) = Opened();
            floor.EditsChangeTheCraft = false;
            Settle(floor, sampler, 1);
            Edit(floor, sampler, 5);
            Edit(floor, sampler, 6);

            floor.EditsChangeTheCraft = true;
            var sample = Edit(floor, sampler, 7);

            Assert.Equal(2, sample!.Craft!["revision"]);
            Assert.Equal(2, sample.Parts!["revision"]);
            Assert.Equal(2, sample.Physics!["revision"]);
        }

        [Fact]
        public void ASubscriberAfterAnEditThatChangedNothingIsStillToldTheCraft()
        {
            var (floor, sampler) = Opened();
            floor.EditsChangeTheCraft = false;
            Settle(floor, sampler, 1);
            floor.Clock = 5;
            sampler.EditEvent();
            floor.Clock = 5.5;

            var told = sampler.Capture(5, Subscribed("editor.parts"));

            Assert.Equal(new HashSet<string> { "editor.parts" }, told!.Only);
            Assert.Equal(1, told.Parts!["revision"]);
        }

        [Fact]
        public void EditEventsThatKeepChangingNothingAreLoggedOnceWithTheEventThatRaisedThem()
        {
            var floor = new FakeFloor { EditsChangeTheCraft = false };
            var log = new List<string>();
            var sampler = new EditorSampler(floor, log.Add);
            Settle(floor, sampler, 1);

            for (var second = 0; second < 60; second++)
            {
                Edit(floor, sampler, 5 + second, "onEditorShipModified");
            }

            Assert.Single(log);
            Assert.Contains("onEditorShipModified", log[0]);
        }
    }
}
