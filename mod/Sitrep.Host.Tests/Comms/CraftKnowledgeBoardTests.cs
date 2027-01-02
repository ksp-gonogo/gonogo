using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Contract.TestSupport;
using Sitrep.Host.Comms;
using Sitrep.Propagation;
using Sitrep.Propagation.Contacts;
using Sitrep.Propagation.Visibility;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    public class CraftKnowledgeBoardTests
    {
        private const double KerbinMu = 3.5316e12;
        private const string Probe = "vessel:probe";
        private const string Home = "ground:home";

        private static readonly OrbitElements FarOrbit = new OrbitElements(1e8, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu);

        private static readonly IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>> InView =
            new Dictionary<string, IReadOnlyDictionary<string, double>> { [Probe] = new Dictionary<string, double> { [Home] = 0.3 } };

        private static readonly IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>> OutOfView =
            new Dictionary<string, IReadOnlyDictionary<string, double>> { [Probe] = new Dictionary<string, double>() };

        private static readonly Dictionary<string, double> Reached = new Dictionary<string, double> { [Home] = 1000.0 };

        private static CraftState Orbiting(double capturedUt = 1000.0, double? airspeed = null) =>
            CraftState.Orbiting(Probe, capturedUt, 1, FarOrbit, null, null, true, new Dictionary<string, CraftLink>())
                .WithCapability(new CraftCapability(2000.0, 10.0, airspeed, false));

        private static (CraftKnowledgeBoard Board, CentreHearing Hearing, Telling Host) Listening()
        {
            var host = new Telling();
            var hearing = new CentreHearing(host);
            hearing.Listen(new[] { Home }, new[] { "probe" });
            return (new CraftKnowledgeBoard(), hearing, host);
        }

        private static CraftKnowledgeReading Read(CraftKnowledgeBoard board, double ut) =>
            CraftKnowledgeConformance.AssertKnowledgeContract(board, Home, "probe", ut);

        [Fact]
        public void ACraftNeverInViewAddsNothingToTheBoardHoweverLongItIsLookedFor()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting());
            host.Reach!(new CraftReach(Probe, 1000.0, Reached));

            for (var ut = 1100.0; ut < 1100.0 + 5000.0; ut += 1.0)
            {
                board.Note(new[] { Home }, hearing, ut, OutOfView);
            }

            Assert.Equal((1L, 1), board.CensusCounts());
            Assert.False(Read(board, 6000.0).LineOfSight);
        }

        [Fact]
        public void ACraftThatComesIntoViewAfterLongOutOfItIsSeenOnceItsLightArrives()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting());
            host.Reach!(new CraftReach(Probe, 1000.0, Reached));
            for (var ut = 1100.0; ut < 1200.0; ut += 1.0)
            {
                board.Note(new[] { Home }, hearing, ut, OutOfView);
            }

            board.Note(new[] { Home }, hearing, 1200.0, InView);
            Assert.False(Read(board, 1200.0).LineOfSight);
            board.Note(new[] { Home }, hearing, 1201.0, InView);

            Assert.True(Read(board, 1201.0).LineOfSight);
            // What is kept is the looks whose light is on its way or newest to have landed, never the looks before them.
            Assert.True(board.CensusCounts().Samples <= 2, "kept " + board.CensusCounts().Samples);
        }

        [Fact]
        public void ACraftWhoseLinkReachesTheCentreIsHeardWhereItSaysItIs()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting());
            host.Reach!(new CraftReach(Probe, 1000.0, Reached));

            board.Note(new[] { Home }, hearing, 1100.0, OutOfView);
            var reading = Read(board, 1060.0);

            Assert.Equal(CraftKnowledgeState.Heard, reading.State);
            Assert.Equal(1000.0, reading.LastKnownUt);
            Assert.Equal(18_000.0, reading.UncertaintyM!.Value, 1);
        }

        [Fact]
        public void ACraftThatCannotBeReckonedIsHeldWithNoFiguresAndCostsNoOtherCraftItsReading()
        {
            const string Bad = "vessel:bad";
            var hearing = new CentreHearing(new Telling());
            var unreadable = CraftState.Orbiting(Bad, 1000.0, 1, FarOrbit, null, null, true, new Dictionary<string, CraftLink>())
                .WithCapability(new CraftCapability(
                    2000.0, 10.0, 100.0, false, false, null, new ThrustAcceleration(1.0, 0.0, 0.0), 0.0, new Unreadable(), 1.0));
            hearing.Restore(new HeardSnapshot(new[]
            {
                new HeardAtCentre(Home, new[] { unreadable, Orbiting() }, new Dictionary<string, bool>()),
            }));
            hearing.Listen(new[] { Home }, new[] { "bad", "probe" });
            var warnings = new List<string>();
            var board = new CraftKnowledgeBoard(warnings.Add);
            board.Note(new[] { Home }, hearing, 1100.0, OutOfView);
            var buffer = new CraftKnowledgeSample[4];

            Assert.Equal(2, board.ReadCentre(Home, 1060.0, buffer, out _));
            Assert.Equal(2, board.ReadCentre(Home, 1061.0, buffer, out _));

            var bad = buffer.Single(sample => sample.VesselId == "bad");
            Assert.Equal(CraftKnowledgeState.Held, bad.State);
            Assert.Equal(1000.0, bad.LastKnownUt);
            Assert.Null(bad.UncertaintyM);
            Assert.Null(bad.Place);
            Assert.Equal(18_605.0, buffer.Single(sample => sample.VesselId == "probe").UncertaintyM!.Value, 0);
            Assert.Contains("craft bad ", Assert.Single(warnings));
        }

        /// <summary>A craft's parachutes as a reading that fails when it is used.</summary>
        private sealed class Unreadable : IReadOnlyList<CanopyReading>
        {
            public int Count => throw new InvalidOperationException("no canopies");

            public CanopyReading this[int index] => throw new InvalidOperationException("no canopies");

            public IEnumerator<CanopyReading> GetEnumerator() => throw new InvalidOperationException("no canopies");

            System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => GetEnumerator();
        }

        [Fact]
        public void ACraftLostWhileCoastingIsModelledAndItsUncertaintyGrowsFromTheLastInstantKnown()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting());
            host.Reach!(new CraftReach(Probe, 1000.0, Reached));
            host.Reach!(new CraftReach(Probe, 1100.0, Reached));

            board.Note(new[] { Home }, hearing, 1100.0, OutOfView);
            var reading = Read(board, 1060.0);

            Assert.Equal(CraftKnowledgeState.Modelled, reading.State);
            Assert.Null(reading.HeldGrade);
            Assert.Equal(1000.0, reading.LastKnownUt);
            // 2000 m/s at 10 m/s² is still burning a minute in: 10 × 60² / 2.
            Assert.Equal(18_000.0, reading.UncertaintyM!.Value, 1);
        }

        [Fact]
        public void ACraftLostMidBurnIsHeldAtItsLastPlaceBeforeTheBlackout()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting().Unsettled());
            host.Reach!(new CraftReach(Probe, 1000.0, Reached));
            host.Reach!(new CraftReach(Probe, 1100.0, Reached));

            board.Note(new[] { Home }, hearing, 1100.0, OutOfView);
            var reading = Read(board, 1200.0);

            Assert.Equal(CraftKnowledgeState.Held, reading.State);
            Assert.Equal(HeldGrade.LastBeforeBlackout, reading.HeldGrade);
        }

        [Fact]
        public void ACraftLostInsideAnAtmosphereIsHeldRatherThanModelled()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting(airspeed: 1800.0));

            board.Note(new[] { Home }, hearing, 1100.0, OutOfView);
            var reading = Read(board, 1200.0);

            Assert.Equal(CraftKnowledgeState.Held, reading.State);
            Assert.Equal(HeldGrade.Held, reading.HeldGrade);
        }

        [Fact]
        public void ACraftOnTheGroundIsModelledWhereItStandsEvenUnderAnAtmosphere()
        {
            var (board, hearing, host) = Listening();
            var surface = new RotatingGroundStation(new Vector3d(1.0, 0.0, 0.0), 0.0, 21_549.425, 600_000.0, 0.0, new Vector3d(0.0, 0.0, 1.0));
            host.State!(CraftState.Landed(Probe, 1000.0, 1, surface, new Dictionary<string, CraftLink>())
                .WithCapability(new CraftCapability(500.0, 5.0, 0.0, false)));

            board.Note(new[] { Home }, hearing, 1100.0, OutOfView);

            Assert.Equal(CraftKnowledgeState.Modelled, Read(board, 1200.0).State);
        }

        [Fact]
        public void ACraftNoLinkReachesIsSeenWhileItsNewestPlaceIsASightingThatHasReachedTheCentre()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting().Unsettled());
            host.Sighting!(CraftSighting.Of(Probe, 1500.0, null, Orbiting(1500.0).PlaceOnly()));

            board.Note(new[] { Home }, hearing, 1500.0, InView);

            var seen = Read(board, 1500.0);
            Assert.Equal(CraftKnowledgeState.Seen, seen.State);
            Assert.Equal(1500.0, seen.LastKnownUt);
            Assert.True(seen.LineOfSight);
        }

        [Fact]
        public void ACraftThatWentBehindABodyIsStillSeenUntilTheLightOfItsGoingHasReachedTheCentre()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting().Unsettled());
            host.Sighting!(CraftSighting.Of(Probe, 1500.0, null, Orbiting(1500.0).PlaceOnly()));
            board.Note(new[] { Home }, hearing, 1500.0, InView);

            // It passes behind a body at 1600; its 0.3 s of light reaches the centre at 1600.3.
            board.Note(new[] { Home }, hearing, 1600.0, OutOfView);
            board.Note(new[] { Home }, hearing, 1600.5, OutOfView);

            Assert.Equal(CraftKnowledgeState.Seen, Read(board, 1600.0).State);
            Assert.True(Read(board, 1600.2).LineOfSight);
            Assert.Equal(CraftKnowledgeState.Seen, Read(board, 1600.2).State);
            var lost = Read(board, 1600.4);
            Assert.Equal(CraftKnowledgeState.Modelled, lost.State);
            Assert.False(lost.LineOfSight);
        }

        [Fact]
        public void AskedAheadOfTheLastLookTheSightAnswerIsWhatTheLightThatHadReachedTheCentreByThatLookShowed()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting().Unsettled());
            host.Sighting!(CraftSighting.Of(Probe, 1500.0, null, Orbiting(1500.0).PlaceOnly()));
            board.Note(new[] { Home }, hearing, 1500.0, InView);
            board.Note(new[] { Home }, hearing, 1600.0, OutOfView);

            // The look at 1600 is the newest light the board has; asked later, it must not count that light as arrived.
            var ahead = Read(board, 1700.0);

            Assert.Equal(CraftKnowledgeState.Seen, ahead.State);
            Assert.True(ahead.LineOfSight);
        }

        [Fact]
        public void TheVersionMovesOnEveryNoteAndNotWithTheInstantAsked()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting());
            host.Reach!(new CraftReach(Probe, 1000.0, Reached));
            var start = board.Version;

            board.Note(new[] { Home }, hearing, 1100.0, OutOfView);
            var first = board.Version;
            board.KnowledgeAt(Home, "probe", 5000.0);
            board.Note(new[] { Home }, hearing, 1200.0, OutOfView);

            Assert.Equal(start + 1, first);
            Assert.Equal(first + 1, board.Version);
        }

        [Fact]
        public void TheBulkReadCarriesTheSizeOfTheCraftAsLastHeardAndNoneForOneWhoseSizeWasNot()
        {
            var (board, hearing, host) = Listening();
            host.State!(CraftState.Orbiting(Probe, 1000.0, 1, FarOrbit, null, null, true, new Dictionary<string, CraftLink>())
                .WithCapability(new CraftCapability(0.0, 0.0, 6.0, false, false, null, null, 0.0, new CanopyReading[0], 1.1, 300.0, 11.5)));
            host.Reach!(new CraftReach(Probe, 1000.0, Reached));
            board.Note(new[] { Home }, hearing, 1100.0, OutOfView);
            var buffer = new CraftKnowledgeSample[4];

            board.ReadCentre(Home, 1160.0, buffer, out _);

            Assert.Equal(11.5, buffer[0].ExtentM);

            var (unread, unreadHearing, unreadHost) = Listening();
            unreadHost.State!(Orbiting());
            unreadHost.Reach!(new CraftReach(Probe, 1000.0, Reached));
            unread.Note(new[] { Home }, unreadHearing, 1100.0, OutOfView);
            unread.ReadCentre(Home, 1160.0, buffer, out _);

            Assert.Null(buffer[0].ExtentM);
        }

        [Fact]
        public void TheBulkReadFillsTheBufferWithWhatEachSingleReadAnswers()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting());
            host.Reach!(new CraftReach(Probe, 1000.0, Reached));
            board.Note(new[] { Home }, hearing, 1100.0, OutOfView);
            var buffer = new CraftKnowledgeSample[4];

            var count = board.ReadCentre(Home, 1160.0, buffer, out var version);

            var single = board.KnowledgeAt(Home, "probe", 1160.0);
            Assert.Equal(1, count);
            Assert.Equal(board.Version, version);
            Assert.Equal("probe", buffer[0].VesselId);
            Assert.Equal(single.State, buffer[0].State);
            Assert.Equal(single.LastKnownUt, buffer[0].LastKnownUt);
            Assert.Equal(single.UncertaintyM, buffer[0].UncertaintyM);
            Assert.Equal(single.LineOfSight, buffer[0].LineOfSight);
            Assert.Equal(0, board.ReadCentre("ground:elsewhere", 1160.0, buffer, out _));
            Assert.Equal(1, board.ReadCentre(Home, 1160.0, new CraftKnowledgeSample[0], out _));
        }

        [Fact]
        public void TheBulkReadAllocatesNothingOnceWarm()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting());
            host.Reach!(new CraftReach(Probe, 1000.0, Reached));
            board.Note(new[] { Home }, hearing, 1100.0, OutOfView);
            var buffer = new CraftKnowledgeSample[4];
            board.ReadCentre(Home, 1160.0, buffer, out _);

            var before = GC.GetAllocatedBytesForCurrentThread();
            board.ReadCentre(Home, 1160.0, buffer, out _);

            Assert.Equal(0L, GC.GetAllocatedBytesForCurrentThread() - before);
        }

        [Fact]
        public void ACentreThatKnowsNothingOfACraftReadsUnknownEvenWhenALineToItExists()
        {
            var (board, hearing, _) = Listening();

            board.Note(new[] { Home }, hearing, 1000.0, InView);

            Assert.Same(CraftKnowledgeReading.Unknown, Read(board, 1060.0));
            Assert.Same(CraftKnowledgeReading.Unknown, board.KnowledgeAt("ground:elsewhere", "probe", 1000.0));
        }

        private const double KerbinRadius = 600_000.0;
        private const double KerbinDay = 21_549.425;
        private const int Kerbin = 1;
        private const double OrbitRadius = 900_000.0;
        private const double OneWay = 8.0;

        private static readonly SystemBody[] Bodies =
        {
            new SystemBody(-1, null),
            new SystemBody(0, new OrbitElements(13_599_840_256.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.1723328e18), 21_549.425, 0.0),
        };

        private static readonly PlanNode Station = PlanNode.OnSurface(
            Home, Kerbin, RotatingGroundStation.FromLatitudeLongitude(0.0, 0.0, 0.0, KerbinDay, KerbinRadius, 0.0));

        private static readonly CraftState LowOrbit = CraftState.Orbiting(
            Probe, 0.0, Kerbin, new OrbitElements(OrbitRadius, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu), null, null, true, new Dictionary<string, CraftLink>());

        /// <summary>When an equatorial craft on <see cref="LowOrbit"/> dips below the horizon of a station on the equator that it started above.</summary>
        private static double SetsAt()
        {
            var meanMotion = Math.Sqrt(KerbinMu / (OrbitRadius * OrbitRadius * OrbitRadius));
            var spin = 2.0 * Math.PI / KerbinDay;
            return Math.Acos(KerbinRadius / OrbitRadius) / (meanMotion - spin);
        }

        /// <summary>The first instant the board's light shows the craft out of view, scanned finely, for looks spaced <paramref name="gap"/> apart, the last in view a tenth of a second before the setting.</summary>
        private static double ReadOutAt(double gap, CraftKnowledgeBoard.LineCrossing? crossing)
        {
            var (board, hearing, host) = Listening();
            var sets = SetsAt();
            host.State!(Orbiting(0.0).Unsettled());
            host.Sighting!(CraftSighting.Of(Probe, sets - 0.1 - (3 * gap), null, Orbiting(sets - 0.1 - (3 * gap)).PlaceOnly()));
            var inView = new Dictionary<string, IReadOnlyDictionary<string, double>> { [Probe] = new Dictionary<string, double> { [Home] = OneWay } };
            var nextLook = -3;
            for (var ut = sets - 0.1 - (3 * gap); ut < sets + OneWay + (2 * gap); ut += 0.05)
            {
                while (sets - 0.1 + (nextLook * gap) <= ut)
                {
                    var lookUt = sets - 0.1 + (nextLook * gap);
                    board.Note(new[] { Home }, hearing, lookUt, nextLook <= 0 ? inView : OutOfView, crossing);
                    nextLook++;
                }
                if (!board.KnowledgeAt(Home, "probe", ut).LineOfSight)
                {
                    return ut;
                }
            }
            throw new InvalidOperationException("the board never showed the craft out of view");
        }

        private static readonly PlanGround Ground = new PlanGround(new[] { Station }, Bodies, Kerbin, index => index == Kerbin ? KerbinRadius : 0.0);

        /// <summary>The crossings the geometry solves, each given the delay the looks measured so the light arrives on the scale the sight rows use.</summary>
        private static CraftKnowledgeBoard.LineCrossing Solved() =>
            (id, centre, from, to) => SightCrossing.Between(LowOrbit, Ground, new[] { Station }, from, to)
                ?.Select(change => new LineChange(change.Ut, change.Opened, OneWay)).ToList();

        [Theory]
        [InlineData(0.5)]
        [InlineData(5.0)]
        public void ACraftThatSetsBetweenTwoLooksIsSeenUntilTheLightOfItsSettingArrives(double gap)
        {
            var seenUntil = ReadOutAt(gap, Solved());

            Assert.Equal(SetsAt() + OneWay, seenUntil, 0.3);
        }

        [Fact]
        public void WithNoCrossingSolvedTheSettingIsTakenAtTheLookThatNoticedIt()
        {
            var seenUntil = ReadOutAt(5.0, null);

            Assert.True(seenUntil > SetsAt() + OneWay + 4.0, "flipped at " + (seenUntil - SetsAt() - OneWay) + " s past the setting plus one delay");
        }

        [Fact]
        public void ALineThatClosedAndReopenedInsideOneSpanIsOutOfViewBetweenThose()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting(0.0).Unsettled());
            host.Sighting!(CraftSighting.Of(Probe, 0.0, null, Orbiting(0.0).PlaceOnly()));
            var inView = new Dictionary<string, IReadOnlyDictionary<string, double>> { [Probe] = new Dictionary<string, double> { [Home] = OneWay } };

            board.Note(new[] { Home }, hearing, 0.0, inView, Solved());
            board.Note(new[] { Home }, hearing, 3500.0, inView, Solved());

            Assert.False(board.KnowledgeAt(Home, "probe", 1500.0).LineOfSight, "the craft was below the horizon at 1500, in view at both looks");
            Assert.True(board.KnowledgeAt(Home, "probe", 3500.0).LineOfSight);
        }

        [Fact]
        public void TheHomeLineClosesWhenTheLastStationToCloseDoes()
        {
            var west = Station;
            var east = PlanNode.OnSurface(
                "ground:east", Kerbin, RotatingGroundStation.FromLatitudeLongitude(0.0, 68.75, 0.0, KerbinDay, KerbinRadius, 0.0));
            var ground = new PlanGround(new[] { west, east }, Bodies, Kerbin, index => index == Kerbin ? KerbinRadius : 0.0);
            var rate = Math.Sqrt(KerbinMu / (OrbitRadius * OrbitRadius * OrbitRadius)) - (2.0 * Math.PI / KerbinDay);

            var changes = SightCrossing.Between(LowOrbit, ground, new[] { west, east }, 0.0, 3000.0);

            Assert.NotNull(changes);
            var first = changes![0];
            Assert.False(first.Opened);
            Assert.Equal(SetsAt() + (68.75 * Math.PI / 180.0 / rate), first.Ut, 0.5);
        }

        [Fact]
        public void AnInstantOutOfViewWithNoDelayEverMeasuredIsNotCountedAsArrived()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting().Unsettled());
            host.Sighting!(CraftSighting.Of(Probe, 1500.0, null, Orbiting(1500.0).PlaceOnly()));

            board.Note(new[] { Home }, hearing, 1600.0, OutOfView);

            var reading = Read(board, 1600.0);
            Assert.Equal(CraftKnowledgeState.Seen, reading.State);
            Assert.True(reading.LineOfSight);
        }

        [Fact]
        public void AChangeWhoseDelayCannotBeWorkedOutIsTakenAtTheLookThatNoticedIt()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting().Unsettled());
            host.Sighting!(CraftSighting.Of(Probe, 1500.0, null, Orbiting(1500.0).PlaceOnly()));
            board.Note(new[] { Home }, hearing, 1500.0, InView);

            board.Note(new[] { Home }, hearing, 1600.0, OutOfView, (id, centre, from, to) => new[] { new LineChange(1550.0, false, null) });

            Assert.True(board.KnowledgeAt(Home, "probe", 1550.2).LineOfSight);
        }

        [Fact]
        public void ATimelineResetEmptiesTheBoardUntilTheNextLookRebuildsIt()
        {
            var (board, hearing, host) = Listening();
            host.State!(Orbiting());
            host.Reach!(new CraftReach(Probe, 1000.0, Reached));
            board.Note(new[] { Home }, hearing, 1100.0, InView);
            Assert.Equal(CraftKnowledgeState.Heard, Read(board, 1060.0).State);
            var before = board.Version;

            board.Reset();

            Assert.Same(CraftKnowledgeReading.Unknown, Read(board, 1060.0));
            Assert.True(board.Version > before);
            board.Refresh(new[] { Home }, hearing);
            Assert.Same(CraftKnowledgeReading.Unknown, Read(board, 1060.0));

            // The delay measured on the abandoned timeline is gone: an instant out of view is not counted as arrived.
            board.Note(new[] { Home }, hearing, 900.0, OutOfView);
            var rebuilt = Read(board, 1060.0);
            Assert.NotSame(CraftKnowledgeReading.Unknown, rebuilt);
            Assert.False(rebuilt.LineOfSight);
        }

        private sealed class Telling : ICraftStateHost
        {
            public bool TimelineResetChangedSave => false;

            public Action<CraftReach>? Reach { get; private set; }

            public Action<CraftState>? State { get; private set; }

            public Action<CraftSighting>? Sighting { get; private set; }

            public void RecordCraftState(string vesselId, CraftState state, double ut)
            {
            }

            public void NoteCraftPresent(string vesselId, double ut)
            {
            }

            public void RecordCraftGone(string vesselId, double ut, CraftEnd end, CrewAtEnd? crew = null)
            {
            }

            public void RecordCraftSighting(string vesselId, CraftSighting sighting, double ut, IReadOnlyDictionary<string, double> lightSeconds)
            {
            }

            public void KeepCraftUntil(string vesselId, double untilUt)
            {
            }

            public Action HearCraftSighting(string vesselId, string centre, Action<CraftSighting> seen)
            {
                Sighting = seen;
                return () => { };
            }

            public Action HearCraftLink(string vesselId, string centre, Action<bool> heard) => () => { };

            public System.Collections.Generic.IReadOnlyDictionary<string, System.Collections.Generic.IReadOnlyDictionary<string, double>> MeasuredDelays() =>
                new System.Collections.Generic.Dictionary<string, System.Collections.Generic.IReadOnlyDictionary<string, double>>();

            public void RecallMeasuredDelays(System.Collections.Generic.IReadOnlyDictionary<string, System.Collections.Generic.IReadOnlyDictionary<string, double>> delays)
            {
            }

            public void RecallCraftReach(string vesselId, string centre, double lastReachedUt, double seconds)
            {
            }

            public double? CraftNewsDueUt(string vesselId) => null;

            public IReadOnlyCollection<string> CraftWhoseEndIsCrossing() => new string[0];

            public CraftEnd? EndOnItsWay(string vesselId, string centre) => null;

            public bool NoRouteOnItsWay(string vesselId, string centre) => false;

            public Action HearCraftReach(string vesselId, string centre, Action<CraftReach> heard)
            {
                Reach = heard;
                return () => { };
            }

            public void RecordCentreReport(string vesselId, CentreReport report, double ut)
            {
            }

            public Action HearCentreReport(string vesselId, string centre, Action<CentreReport> heard) => () => { };

            public Action HearCraftForecast(string vesselId, string centre, Action<CraftForecast> heard) => () => { };

            public void RecordHomeVerdict(string vesselId, HomeVerdict verdict, double ut)
            {
            }

            public Action HearHomeVerdict(string vesselId, string centre, Action<HomeVerdict> heard) => () => { };

            public void RecordCraftRadio(string vesselId, ContactRadio radio, double ut)
            {
            }

            public Action HearCraftRadio(string vesselId, string centre, Action<ContactRadio> heard) => () => { };

            public Action HearCraftState(string vesselId, string centre, Action<CraftState> heard)
            {
                State = heard;
                return () => { };
            }

            public void OnTimelineReset(Action reset)
            {
            }

            public void OnCraftReleased(Action<string> released)
            {
            }
        }
    }
}
