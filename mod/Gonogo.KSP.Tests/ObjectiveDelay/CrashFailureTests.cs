using System;
using System.Reflection;
using Gonogo.KSP.CurrencyDelay;
using Gonogo.KSP.ObjectiveDelay;
using Gonogo.KSP.Tests.Comms;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Xunit;

namespace Gonogo.KSP.Tests.ObjectiveDelay
{
    /// <summary>
    /// A contract a crash fails is news from the craft that crashed. The game
    /// takes the craft's link apart before it kills the crew and fails the
    /// contract, so the failure is timed by the route the craft had while it was
    /// whole, and is never lost for want of one.
    /// </summary>
    [Collection(CommsCoreUplinkStatics.Name)]
    public class CrashFailureTests : IDisposable
    {
        private const double CrashUt = 100.0;
        private const double OneLightSecond = SignalDelay.SpeedOfLightMetersPerSecond;

        private static readonly Guid CraftId = new Guid("11111111-0000-0000-0000-000000000000");
        private static readonly Guid OtherId = new Guid("22222222-0000-0000-0000-000000000000");
        private static readonly Guid Contract = new Guid("33333333-0000-0000-0000-000000000000");

        private readonly UnityStandIns _ksp = new UnityStandIns(CrashUt, new SignalDelayConfig { Enabled = true, LightSpeedScale = 1.0 });
        private readonly StockCurrencyInterceptor _interceptor =
            new StockCurrencyInterceptor(new PendingCreditLedger(), new VesselScienceAggregator(), new CurrencyDelayGuard());
        private readonly ObjectiveDelayBook _book = new ObjectiveDelayBook();

        public CrashFailureTests()
        {
            CraftDeaths.Clear();
            ObjectiveDelayLine.Bind(_book);
        }

        public void Dispose()
        {
            ObjectiveDelayLine.Unbind(_book);
            CraftDeaths.Clear();
            _ksp.Dispose();
        }

        private void Destroy(Vessel craft) =>
            typeof(StockCurrencyInterceptor)
                .GetMethod("OnVesselWillDestroy", BindingFlags.NonPublic | BindingFlags.Instance)!
                .Invoke(_interceptor, new object[] { craft });

        private static Vessel Routed(Guid id, double seconds, VesselType type = VesselType.Ship) =>
            UnityStandIns.Craft(id, UnityStandIns.Link(connected: true, UnityStandIns.Hop(OneLightSecond * seconds, endsAtHome: true)), type);

        private static Vessel Unrouted(Guid id, VesselType type = VesselType.Ship) =>
            UnityStandIns.Craft(id, UnityStandIns.Link(connected: false), type);

        private static ObjectiveChange Failure(Guid source, string path = "0") =>
            new ObjectiveChange
            {
                ContractId = Contract,
                OwnerId = ObjectiveDelayCapability.StockOwner,
                ObjectivePath = path,
                Target = ObjectiveState.Failed,
                SourceVesselIds = new[] { source.ToString() },
                CraftUt = CrashUt,
                Description = "Bring the tourist home",
            };

        private static ContractView Active(ObjectiveChange _) =>
            new ContractView(readable: true, found: true, active: true, deadlineUt: null, objectiveFound: true, objectiveState: ObjectiveState.Unmet);

        [Fact]
        public void TheFailureReachesHomeOneDelayAfterTheCrashThoughTheLinkIsGoneByThen()
        {
            var craft = Routed(CraftId, seconds: 42);
            Destroy(craft);
            craft.connection = null!;
            var failed = 0;

            Assert.True(ObjectiveDelayLine.Hold(Failure(CraftId), () => failed++));

            Assert.Equal(CrashUt + 42.0, Assert.Single(_book.Held).ArrivesUt!.Value, 6);
            _book.Release(CrashUt + 41.9, _ => null, Active);
            Assert.Equal(0, failed);
            _book.Release(CrashUt + 42.1, _ => null, Active);
            Assert.Equal(1, failed);
        }

        [Theory]
        [InlineData(CentreContactState.Gone, HomeVerdictState.Gone)]
        [InlineData(CentreContactState.Silent, HomeVerdictState.Lost)]
        public void AFailureOutOfContactLandsWhenHomeLearnsOfTheEndRatherThanBeingDropped(CentreContactState contact, HomeVerdictState verdict)
        {
            Destroy(Unrouted(CraftId));
            var failed = 0;
            ObjectiveDelayLine.Hold(Failure(CraftId), () => failed++);

            _book.Release(CrashUt + 1_000, _ => new HomeCraftView(CentreContactState.Silent, CrashUt - 10, HomeVerdictState.Nominal, 0), Active);
            Assert.Equal(0, failed);
            Assert.Single(_book.Held);

            _book.Release(CrashUt + 5_000, _ => new HomeCraftView(contact, CrashUt - 10, verdict, 1), Active);
            Assert.Equal(1, failed);
            Assert.Equal(ObjectiveSettlement.Applied, Assert.Single(_book.Settled).Outcome);
        }

        [Fact]
        public void AFailureHeldOverASaveStillReachesTheContract()
        {
            Destroy(Routed(CraftId, seconds: 42));
            ObjectiveDelayLine.Hold(Failure(CraftId), () => { });
            ObjectiveDelayLine.Hold(Failure(CraftId, path: ""), () => { });
            var save = new ConfigNode("SCENARIO");
            ObjectiveDelayPersistence.Save(_book, save);

            var loaded = new ObjectiveDelayBook();
            ObjectiveDelayPersistence.Load(loaded, save);
            var applied = new System.Collections.Generic.List<string>();
            loaded.Rebind(ObjectiveDelayCapability.StockOwner, change => () => applied.Add(change.ObjectivePath));
            loaded.Release(CrashUt + 43, _ => null, Active);

            Assert.Equal(new[] { "0", "" }, applied);
        }

        /// <summary>A contract mod's objective that arrives home can fail its contract through the game's own method, which must not start another delay.</summary>
        [Fact]
        public void WhatAnArrivalBringsAboutIsNotHeldAgain()
        {
            var books = new CurrencyDelayBooks();
            var before = ObjectiveDelayLine.ContractViewOf;
            var save = new ConfigNode("SCENARIO");
            Destroy(Routed(CraftId, seconds: 42));
            ObjectiveDelayLine.Hold(Failure(CraftId), () => { });
            ObjectiveDelayPersistence.Save(_book, save);
            books.Load(save);
            var guarded = false;
            ObjectiveDelayLine.Rebind(ObjectiveDelayCapability.StockOwner, _ => () => guarded = ObjectiveDelayLine.Replaying.Active);
            try
            {
                ObjectiveDelayLine.Bind(BookOf(books));
                ObjectiveDelayLine.ContractViewOf = Active;
                _ksp.Ut = CrashUt + 43;
                books.Tick();
            }
            finally
            {
                ObjectiveDelayLine.ContractViewOf = before;
                ObjectiveDelayLine.Unbind(BookOf(books));
            }

            Assert.True(guarded);
        }

        private static ObjectiveDelayBook BookOf(CurrencyDelayBooks books) =>
            (ObjectiveDelayBook)typeof(CurrencyDelayBooks)
                .GetField("_objectives", BindingFlags.NonPublic | BindingFlags.Instance)!
                .GetValue(books)!;

        [Fact]
        public void AFailureRightAfterAFarCraftDiesIsThatCraftsNewsNotTheFlownOnes()
        {
            Destroy(Routed(OtherId, seconds: 42));

            Assert.Equal(OtherId.ToString(), CraftDeaths.SourceOfFailure(CraftId.ToString()));
            Assert.Equal(OtherId.ToString(), CraftDeaths.SourceOfFailure(""));
        }

        /// <summary>A contract that ends itself because the space programme no longer meets its terms is not news from whatever is being flown.</summary>
        [Fact]
        public void AContractThatFailsItselfWithNothingLostIsAnEventAtHome()
        {
            Assert.Equal("", CraftDeaths.SourceOfContractFailure(CraftId.ToString()));

            Destroy(Routed(CraftId, seconds: 42));
            Assert.Equal(CraftId.ToString(), CraftDeaths.SourceOfContractFailure(CraftId.ToString()));
        }

        [Fact]
        public void ADeathExplainsFailuresForTwoFramesOnly()
        {
            Destroy(Routed(OtherId, seconds: 42));
            CraftDeaths.Tick();
            CraftDeaths.Tick();
            Assert.Equal(OtherId.ToString(), CraftDeaths.SourceOfFailure(CraftId.ToString()));

            CraftDeaths.Tick();
            Assert.Equal(CraftId.ToString(), CraftDeaths.SourceOfFailure(CraftId.ToString()));
            Assert.Equal("", CraftDeaths.SourceOfFailure(""));
            Assert.NotNull(CraftDeaths.DelayOf(OtherId.ToString()));
        }

        [Fact]
        public void AWreckWithNoRouteLeavesTheFlownCraftToReportTheFailure()
        {
            Destroy(Unrouted(OtherId));

            Assert.Equal(CraftId.ToString(), CraftDeaths.SourceOfFailure(CraftId.ToString()));
            Assert.Equal(OtherId.ToString(), CraftDeaths.SourceOfFailure(""));
        }

        [Fact]
        public void DebrisHittingTheGroundExplainsNoFailure()
        {
            Destroy(Routed(OtherId, seconds: 42, VesselType.Debris));

            Assert.Equal(CraftId.ToString(), CraftDeaths.SourceOfFailure(CraftId.ToString()));
        }

        [Fact]
        public void AKerbalWhoDiesAboardAStandingCraftFailsTheContractFromThatCraft()
        {
            var craft = Routed(OtherId, seconds: 42);
            _interceptor.NoteAboard("Melsey Kerman", craft);

            _interceptor.NoteCrewDied("Melsey Kerman", CrashUt);

            Assert.Equal(OtherId.ToString(), CraftDeaths.SourceOfFailure(CraftId.ToString()));
            Assert.Null(CraftDeaths.DelayOf(OtherId.ToString()));
        }
    }
}
