using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Gonogo.KSP.CurrencyDelay;
using Gonogo.KSP.ObjectiveDelay;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A craft destroyed where no centre could see it is declared lost by home
    /// once home's wait for it has run out, as one that is only silent is.
    ///
    /// <para>The relay is ten light-minutes from the home station and five from
    /// the far one, which is where the engine has home.</para>
    /// </summary>
    public class CraftLostOutOfContactTests
    {
        private const string Active = ScriptedContactGame.ActiveGuid;
        private const string Relay = ScriptedContactGame.RelayGuid;

        private const string RelayNode = "vessel:" + Relay;

        private static readonly CraftCapability InTheAir = new CraftCapability(null, null, 200.0, false);

        private static void Ticks(ReckonedVantageWorld world, params double[] uts)
        {
            foreach (var ut in uts)
            {
                world.Tick(ut);
            }
        }

        /// <summary>The relay is heard, then loses its link at 1000 and is given until 2000 to be heard again.</summary>
        private static async Task<ReckonedVantageWorld> RelaySilentAsync(bool inTheAir)
        {
            var game = new ScriptedContactGame { RelayCapability = inTheAir ? InTheAir : null, TracksBySight = false };
            var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1, 2, 700, 702);
            game.RelayConnected = false;
            game.Forecasts[Relay] = ScriptedContactGame.Forecast(Relay, 1000.0, 2000.0);
            Ticks(world, 1000, 1002, 1700, 1702);
            Assert.Equal(HomeVerdictState.Silent, world.Uplink.HomeView(Relay)?.Verdict);
            return world;
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task ACraftDestroyedOutOfContactIsDeclaredLostOnceTheWaitRunsOut(bool inTheAir)
        {
            await using var world = await RelaySilentAsync(inTheAir);

            world.Game.DestroyRelay();
            Ticks(world, 1800, 1802, 1999);
            Assert.Equal(HomeVerdictState.Silent, world.Uplink.HomeView(Relay)?.Verdict);

            Ticks(world, 2700, 2701, 2702);

            Assert.Equal(HomeVerdictState.Lost, world.Uplink.HomeView(Relay)?.Verdict);
            Assert.Equal(1, world.Uplink.HomeView(Relay)?.LostSeq);
        }

        [Fact]
        public async Task ALandedCraftDestroyedOutOfContactIsDeclaredLostOnceTheWaitRunsOut()
        {
            var game = new ScriptedContactGame { TracksBySight = false };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1, 2, 700, 702);
            game.ActiveConnected = false;
            game.ActiveOffTheGround = true;
            game.Unroutable.Add((ScriptedContactGame.Home, Active));
            game.Unroutable.Add((ScriptedContactGame.Far, Active));
            game.Forecasts[Active] = ScriptedContactGame.Forecast(Active, 1000.0, 2000.0);
            Ticks(world, 1000, 1002, 1700, 1702);
            Assert.Equal(HomeVerdictState.Silent, world.Uplink.HomeView(Active)?.Verdict);

            game.ActiveEnd = CraftEnd.Destroyed;
            game.ActiveDestroyed = true;
            Ticks(world, 1800, 1802, 2700, 2701, 2702);

            Assert.Equal(HomeVerdictState.Lost, world.Uplink.HomeView(Active)?.Verdict);
        }

        /// <summary>
        /// What the career holds back for the crash of the relay: a failed
        /// contract, a crew death on the roster and the penalty for it, each
        /// released by the production rule from home's view of the craft.
        /// </summary>
        private sealed class HeldNews
        {
            private readonly ReckonedVantageWorld _world;
            private readonly double _crashUt;
            private readonly ObjectiveDelayBook _book = new ObjectiveDelayBook();
            private readonly HomeNews _news = new HomeNews();
            private bool _penaltyHeld = true;

            public HeldNews(ReckonedVantageWorld world, double crashUt)
            {
                _world = world;
                _crashUt = crashUt;
                _book.Offer(
                    new ObjectiveChange
                    {
                        ContractId = new Guid("33333333-0000-0000-0000-000000000000"),
                        OwnerId = ObjectiveDelayCapability.StockOwner,
                        ObjectivePath = "",
                        Target = ObjectiveState.Failed,
                        SourceVesselIds = new[] { Relay },
                        CraftUt = crashUt,
                        Description = "Bring the crew home",
                    },
                    () => ContractFailures++,
                    true,
                    _ => null);
                ShownDead(crashUt - 1.0, dead: false);
            }

            public int ContractFailures { get; private set; }

            public int Penalties { get; private set; }

            public int DeathsShown { get; private set; }

            public (int Contract, int Penalty, int Death) Landed => (ContractFailures, Penalties, DeathsShown);

            private bool _shownDead;

            private bool ShownDead(double ut, bool dead)
            {
                var row = new Dictionary<string, object?> { ["name"] = "Jeb", ["rosterStatusOrdinal"] = dead ? 2 : 1 };
                var aboard = dead ? new Dictionary<string, string>() : new Dictionary<string, string> { ["Jeb"] = Relay };
                var roster = _news.CrewRoster(new List<object?> { row }, aboard, ut, new HomeReach(_ => null, _world.Uplink.Source.HomeViewOf, delayed: true));
                return (int)((Dictionary<string, object?>)roster.Single()!)["rosterStatusOrdinal"]! == 2;
            }

            /// <summary>Ticks the world, and settles what is held after each tick as the game's own frame does.</summary>
            public void Ticks(params double[] uts)
            {
                foreach (var ut in uts)
                {
                    _world.Tick(ut);
                    var home = _world.Uplink.Source.HomeViewOf(Relay);
                    _book.Release(
                        ut,
                        _world.Uplink.Source.HomeViewOf,
                        _ => new ContractView(readable: true, found: true, active: ContractFailures == 0, deadlineUt: null, objectiveFound: true, objectiveState: ObjectiveState.Unmet));
                    if (_penaltyHeld && HeldCreditRelease.Outcome(DelayedCurrency.Reputation, _crashUt, home) == HeldOutcome.Lands)
                    {
                        _penaltyHeld = false;
                        Penalties++;
                    }
                    var dead = ShownDead(ut, dead: true);
                    if (dead && !_shownDead)
                    {
                        DeathsShown++;
                    }
                    Assert.False(_shownDead && !dead, "the roster showed a death and took it back");
                    _shownDead = dead;
                }
            }
        }

        private static readonly (int, int, int) NothingLanded = (0, 0, 0);
        private static readonly (int, int, int) EachLandedOnce = (1, 1, 1);

        private static HeardSnapshot Saved(ReckonedVantageWorld world) =>
            HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(world.Engine.HeardSnapshotNow()!))!;

        private static HomeVerdictState? Verdict(ReckonedVantageWorld world) => world.Uplink.HomeView(Relay)?.Verdict;

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task TheContractThePenaltyAndTheDeathLandOnceEachWhenTheCraftIsDeclaredLost(bool inTheAir)
        {
            await using var world = await RelaySilentAsync(inTheAir);
            var held = new HeldNews(world, 1800.0);

            world.Game.DestroyRelay();
            held.Ticks(1800, 1802, 1999);
            Assert.Equal(NothingLanded, held.Landed);

            held.Ticks(2700, 2701, 2702, 2703, 5000, 9000, 40000);

            Assert.Equal(EachLandedOnce, held.Landed);
            Assert.Equal(HomeVerdictState.Lost, Verdict(world));
        }

        /// <summary>The relay is dismissed the instant home declares it, before the game's next frame settles what is held for it.</summary>
        [Fact]
        public async Task DismissingTheLostCraftAtOnceKeepsNothingHeld()
        {
            await using var world = await RelaySilentAsync(inTheAir: true);
            var held = new HeldNews(world, 1800.0);
            world.Game.DestroyRelay();
            held.Ticks(1800, 1802, 1999);

            Ticks(world, 2700, 2701, 2702);
            Assert.Equal(HomeVerdictState.Lost, Verdict(world));
            Assert.Equal(NothingLanded, held.Landed);
            foreach (var centre in new[] { ScriptedContactGame.Home, ScriptedContactGame.Far })
            {
                Assert.True(world.Uplink.Source.Dismiss(new TrackingStationDismissArgs { VesselId = Relay }, centre).Success);
            }
            Ticks(world, 2703, 2704);
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), Saved(world));

            held.Ticks(2705, 2706, 2707, 9000);

            Assert.Equal(EachLandedOnce, held.Landed);
        }

        /// <summary>A tick at the highest warp covers a day or more, so the look after the crash can already be long past the wait.</summary>
        [Fact]
        public async Task OneWarpStepFarPastTheWaitStillDeclaresTheCraftLost()
        {
            await using var world = await RelaySilentAsync(inTheAir: true);
            var held = new HeldNews(world, 1800.0);

            world.Game.DestroyRelay();
            held.Ticks(1800, 101800, 201800, 301800);

            Assert.Equal(EachLandedOnce, held.Landed);
            Assert.Equal(HomeVerdictState.Lost, Verdict(world));
        }

        /// <summary>The craft is gone from the list at the first look that is already past the wait.</summary>
        [Fact]
        public async Task ACraftDestroyedInsideTheWarpStepThatPassesTheWaitIsDeclaredLost()
        {
            await using var world = await RelaySilentAsync(inTheAir: true);
            var held = new HeldNews(world, 1800.0);

            world.Game.DestroyRelay();
            held.Ticks(101800, 201800, 301800);

            Assert.Equal(EachLandedOnce, held.Landed);
            Assert.Equal(HomeVerdictState.Lost, Verdict(world));
        }

        /// <summary>At the space center and in the tracking station the game lists its craft and none is flown.</summary>
        [Fact]
        public async Task ThePlayerAwayFromTheFlightChangesNothing()
        {
            await using var world = await RelaySilentAsync(inTheAir: true);
            var held = new HeldNews(world, 1800.0);

            world.Game.DestroyRelay();
            held.Ticks(1800);
            world.Game.LeftFlight = true;
            held.Ticks(1802, 1999);
            Assert.Equal(NothingLanded, held.Landed);

            held.Ticks(2700, 2701, 2702);

            Assert.Equal(EachLandedOnce, held.Landed);
            Assert.Equal(HomeVerdictState.Lost, Verdict(world));
        }

        [Fact]
        public async Task ACraftDestroyedBeforeASaveIsDeclaredLostAfterTheLoadWhenItsWaitRunsOut()
        {
            await using var world = await RelaySilentAsync(inTheAir: true);
            var held = new HeldNews(world, 1800.0);
            world.Game.DestroyRelay();
            held.Ticks(1800, 1802);

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), Saved(world));
            held.Ticks(1803, 1804, 1805, 1999);
            Assert.Equal(NothingLanded, held.Landed);

            held.Ticks(2700, 2701, 2702, 2703);

            Assert.Equal(EachLandedOnce, held.Landed);
            Assert.Equal(HomeVerdictState.Lost, Verdict(world));
        }

        /// <summary>
        /// The home station hears the crewed relay before the save and has no
        /// route to it after the load, while the far one still has. Both then
        /// lose it, it is destroyed, the player leaves for the space center
        /// through a scene that lists no craft, warps, and flies another craft.
        /// </summary>
        [Fact]
        public async Task ACraftOneStationCouldHearBeforeALoadAndNotAfterIsDeclaredLost()
        {
            var game = new ScriptedContactGame { RelayCapability = InTheAir, TracksBySight = false, RelayIsCentre = true, RelayCrew = 1 };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1, 2, 700, 702);

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), Saved(world));
            game.Unroutable.Add((ScriptedContactGame.Home, Relay));
            Ticks(world, 703, 704, 705, 900);
            game.RelayConnected = false;
            game.Forecasts[Relay] = ScriptedContactGame.Forecast(Relay, 1000.0, 2000.0);
            Ticks(world, 1000, 1002, 1700, 1702);
            Assert.Equal(HomeVerdictState.Silent, Verdict(world));

            var held = new HeldNews(world, 1800.0);
            game.DestroyRelay();
            held.Ticks(1800);
            game.LeftFlight = true;
            game.OutOfFlight = true;
            held.Ticks(1801, 1802);
            game.OutOfFlight = false;
            held.Ticks(1803, 1999);
            Assert.Equal(NothingLanded, held.Landed);
            held.Ticks(101800, 201800);
            game.LeftFlight = false;
            held.Ticks(201801, 201802, 201803);

            Assert.Equal(EachLandedOnce, held.Landed);
            Assert.Equal(HomeVerdictState.Lost, Verdict(world));
        }

        /// <summary>The station that lost its route across the load is told, and the craft is heard again by the other and then by both.</summary>
        [Fact]
        public async Task ACraftOneStationLostAcrossALoadThatComesBackIsNeverDeclaredLost()
        {
            var game = new ScriptedContactGame { RelayCapability = InTheAir, TracksBySight = false };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1, 2, 700, 702);

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), Saved(world));
            game.Unroutable.Add((ScriptedContactGame.Home, Relay));
            Ticks(world, 703, 704, 705, 900);
            Assert.Equal(HomeVerdictState.Nominal, Verdict(world));
            game.RelayConnected = false;
            game.Forecasts[Relay] = ScriptedContactGame.Forecast(Relay, 1000.0, 2000.0);
            Ticks(world, 1000, 1002, 1700, 1702);
            Assert.Equal(HomeVerdictState.Silent, Verdict(world));

            game.RelayConnected = true;
            Ticks(world, 1800, 1802, 2700, 2702);
            game.Unroutable.Clear();
            Ticks(world, 3400, 3402, 9000, 9002, 101800);

            Assert.Equal(HomeVerdictState.Nominal, Verdict(world));
            Assert.Equal(0, world.Uplink.HomeView(Relay)?.LostSeq);
        }

        /// <summary>The save as it would be had the home station never been told it lost its route to the relay, and so never judged it.</summary>
        private static HeardSnapshot HearingTheRelayAtHome(HeardSnapshot saved)
        {
            var hears = new CraftReach(RelayNode, 2.0, new Dictionary<string, double> { [ScriptedContactGame.Home] = 2.0, [ScriptedContactGame.Far] = 2.0 });
            return new HeardSnapshot(
                saved.Centres
                    .Select(c => c.Centre != ScriptedContactGame.Home
                        ? c
                        : new HeardAtCentre(
                            c.Centre,
                            c.States,
                            c.Links,
                            c.Radios,
                            c.Sightings,
                            c.Reaches.Where(r => r.Id != RelayNode).Append(hears).ToList(),
                            c.Reports,
                            c.Forecasts,
                            c.Verdicts.Where(v => v.Id != RelayNode).ToList(),
                            c.Dismissed))
                    .ToList(),
                saved.Edges,
                saved.Mark,
                saved.Departures);
        }

        /// <summary>The same save loaded long after the wait ran out, as a game left running at the space center is.</summary>
        [Fact]
        public async Task ASaveInWhichOneStationStillHearsADestroyedCraftSettlesAtOnceWhenLoadedLongAfter()
        {
            await using var world = await RelaySilentAsync(inTheAir: true);
            var held = new HeldNews(world, 1800.0);
            world.Game.DestroyRelay();
            held.Ticks(1800, 1802);
            var stuck = HearingTheRelayAtHome(Saved(world));

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), stuck);
            held.Ticks(63087, 63088, 63089, 63090, 63091, 163000);

            Assert.Equal(EachLandedOnce, held.Landed);
            Assert.Equal(HomeVerdictState.Lost, Verdict(world));
        }

        /// <summary>
        /// A save made after the craft was destroyed, in which the home station
        /// still holds word from before an earlier load that it can hear the craft.
        /// </summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task ASaveInWhichOneStationStillHearsADestroyedCraftDeclaresItLostAfterTheLoad(bool intoAFreshStart)
        {
            await using var before = await RelaySilentAsync(inTheAir: true);
            var world = before;
            var held = new HeldNews(world, 1800.0);
            world.Game.DestroyRelay();
            held.Ticks(1800, 1802);
            var saved = Saved(world);
            var stuck = HearingTheRelayAtHome(saved);

            var gone = new ScriptedContactGame { RelayCapability = InTheAir, TracksBySight = false, RelayConnected = false };
            gone.DestroyRelay(how: null);
            await using var fresh = await ReckonedVantageWorld.StartAsync(gone);
            if (intoAFreshStart)
            {
                world = fresh;
                held = new HeldNews(world, 1800.0);
            }

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), stuck);
            held.Ticks(1803, 1804, 1805, 1999);
            Assert.Equal(NothingLanded, held.Landed);

            held.Ticks(2700, 2701, 2702, 2703);

            Assert.Equal(EachLandedOnce, held.Landed);
            Assert.Equal(HomeVerdictState.Lost, Verdict(world));
        }

        /// <summary>
        /// Both stations hear the relay before the save and neither has a route
        /// to it after the load. Each learns so one signal delay after the
        /// load, 300 seconds for the far station and 600 for the home one, and
        /// home reads the craft in contact until the later of the two.
        /// </summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task AStationWithNoRouteAfterALoadLearnsSoOneSignalDelayLater(bool intoAFreshStart)
        {
            var game = new ScriptedContactGame { RelayCapability = InTheAir, TracksBySight = false };
            await using var before = await ReckonedVantageWorld.StartAsync(game);
            Ticks(before, 1, 2, 700, 702);
            var saved = Saved(before);
            var world = before;
            var restarted = new ScriptedContactGame { RelayCapability = InTheAir, TracksBySight = false };
            await using var fresh = await ReckonedVantageWorld.StartAsync(restarted);
            if (intoAFreshStart)
            {
                world = fresh;
                game = restarted;
            }

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), saved);
            game.Unroutable.Add((ScriptedContactGame.Home, Relay));
            game.Unroutable.Add((ScriptedContactGame.Far, Relay));
            Ticks(world, 703, 704, 1000, 1300);
            Assert.Equal(CentreContactState.InContact, world.Uplink.HomeView(Relay)?.Contact);

            Ticks(world, 1310, 1311);

            Assert.Equal(CentreContactState.Silent, world.Uplink.HomeView(Relay)?.Contact);
        }

        /// <summary>
        /// A save in which the home station has long had no route to a living
        /// relay and still holds word that it has one. The far station hears
        /// the relay 300 seconds away, so the home station is told within that
        /// of the load, and not after the age of the word it holds.
        /// </summary>
        [Fact]
        public async Task AStationLongWrongAboutALivingCraftIsToldOneSignalDelayAfterTheLoad()
        {
            var game = new ScriptedContactGame { RelayCapability = InTheAir, TracksBySight = false };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1, 2, 700, 702);
            game.Unroutable.Add((ScriptedContactGame.Home, Relay));
            Ticks(world, 703, 704, 1400, 1402, 30000, 30001);

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), HearingTheRelayAtHome(Saved(world)));
            Ticks(world, 30002, 30003);
            game.Unroutable.Add((ScriptedContactGame.Far, Relay));
            Ticks(world, 30004, 30005, 30250);
            Assert.Equal(CentreContactState.InContact, world.Uplink.HomeView(Relay)?.Contact);

            Ticks(world, 30320, 30321);

            Assert.Equal(CentreContactState.Silent, world.Uplink.HomeView(Relay)?.Contact);
        }

        /// <summary>
        /// The same save loaded while no station has a route to the relay, so
        /// no delay is quoted for it. The far station finds one later, and the
        /// home station is told within that route's delay of its being found.
        /// </summary>
        [Fact]
        public async Task AStationLongWrongAboutALivingCraftNoStationHearsIsToldOnceADelayIsQuoted()
        {
            var game = new ScriptedContactGame { RelayCapability = InTheAir, TracksBySight = false };
            game.Unroutable.Add((ScriptedContactGame.Far, Relay));
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1, 2, 700, 702);
            game.Unroutable.Add((ScriptedContactGame.Home, Relay));
            Ticks(world, 703, 704, 1400, 1402, 30000, 30001);

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), HearingTheRelayAtHome(Saved(world)));
            Ticks(world, 30002, 30003, 30010);
            game.Unroutable.Remove((ScriptedContactGame.Far, Relay));
            Ticks(world, 30011, 30012, 30400);
            game.Unroutable.Add((ScriptedContactGame.Far, Relay));
            Ticks(world, 30401, 30402, 30720, 30721);

            Assert.Equal(CentreContactState.Silent, world.Uplink.HomeView(Relay)?.Contact);
        }

        /// <summary>
        /// The one station that hears the relay still has its route after the
        /// load, and the game reads no link for the relay while its links come
        /// up. Home reads the craft in contact throughout.
        /// </summary>
        [Fact]
        public async Task AStationThatKeepsItsRouteAcrossALoadReadsTheCraftInContactWhileTheLinksComeUp()
        {
            var game = new ScriptedContactGame { RelayCapability = InTheAir, TracksBySight = false };
            game.Unroutable.Add((ScriptedContactGame.Far, Relay));
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1, 2, 700, 702);

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), Saved(world));
            game.LinksSettling = true;
            game.RelayConnected = false;
            Ticks(world, 703, 704, 705);
            game.LinksSettling = false;
            game.RelayConnected = true;

            foreach (var ut in new[] { 706.0, 707, 1000, 1303, 1304, 1305, 1306, 1307, 1400, 2000 })
            {
                world.Tick(ut);
                Assert.Equal(CentreContactState.InContact, world.Uplink.HomeView(Relay)?.Contact);
            }
        }

        [Fact]
        public async Task ACraftDeclaredLostBeforeASaveIsStillLostAfterTheLoadAndLandsNothingAgain()
        {
            await using var world = await RelaySilentAsync(inTheAir: true);
            var held = new HeldNews(world, 1800.0);
            world.Game.DestroyRelay();
            held.Ticks(1800, 1802, 2700, 2701, 2702, 3400);
            Assert.Equal(EachLandedOnce, held.Landed);

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), Saved(world));
            held.Ticks(3401, 3402, 3403, 9000);

            Assert.Equal(EachLandedOnce, held.Landed);
            Assert.Equal(HomeVerdictState.Lost, Verdict(world));
            Assert.Equal(1, world.Uplink.HomeView(Relay)?.LostSeq);
        }

        /// <summary>Home has no wait to run out, so nothing is gained by waiting: what is held settles as for a craft known to be gone.</summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task WithNoForecastWhatIsHeldSettlesOnceTheCraftIsGone(bool inTheAir)
        {
            var game = new ScriptedContactGame { RelayCapability = inTheAir ? InTheAir : null, TracksBySight = false };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1, 2, 700, 702);
            game.RelayConnected = false;
            Ticks(world, 1000, 1002, 1700, 1702);
            var held = new HeldNews(world, 1800.0);

            game.DestroyRelay();
            held.Ticks(1800, 1802, 1804, 1806, 9000);

            Assert.Equal(EachLandedOnce, held.Landed);
            Assert.NotEqual(HomeVerdictState.Lost, Verdict(world));
        }

        /// <summary>A save whose held news names a craft that neither the game nor home has any record of.</summary>
        [Fact]
        public async Task ASaveHoldingNewsOfACraftNobodyKnowsSettlesAfterTheLoad()
        {
            await using var world = await RelaySilentAsync(inTheAir: true);
            var saved = Saved(world);
            var stuck = new HeardSnapshot(saved.Centres
                .Select(c => new HeardAtCentre(
                    c.Centre,
                    c.States.Where(s => s.Id != RelayNode).ToList(),
                    new Dictionary<string, bool>()))
                .ToList());
            world.Game.DestroyRelay();
            var held = new HeldNews(world, 1800.0);

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), stuck);
            world.Game.ListNotStanding = true;
            held.Ticks(63087, 63088, 63089, 63090);
            Assert.Equal(NothingLanded, held.Landed);

            world.Game.ListNotStanding = false;
            held.Ticks(63091, 63092, 63093, 63094, 63095);

            Assert.Equal(EachLandedOnce, held.Landed);
        }

        [Fact]
        public async Task ACraftTheGameHasButHomeHasNoWordOfIsNotTakenForGone()
        {
            var game = new ScriptedContactGame { RelayConnected = false, TracksBySight = false };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var held = new HeldNews(world, 2.0);

            held.Ticks(1, 2, 3, 4, 5, 6);

            Assert.Null(world.Uplink.HomeView(Relay));
            Assert.Equal(NothingLanded, held.Landed);
        }

        [Theory]
        [InlineData(CraftEnd.Recovered, true)]
        [InlineData(CraftEnd.Recovered, false)]
        [InlineData(CraftEnd.Terminated, true)]
        [InlineData(CraftEnd.Terminated, false)]
        [InlineData(CraftEnd.Absorbed, true)]
        [InlineData(CraftEnd.Absorbed, false)]
        public async Task ACraftThatWasNotDestroyedIsNeverDeclaredLost(CraftEnd end, bool inTheAir)
        {
            await using var world = await RelaySilentAsync(inTheAir);

            world.Game.DestroyRelay(end);
            foreach (var ut in new[] { 1800.0, 1802, 1999, 2700, 2701, 2702, 2703, 9000, 9001 })
            {
                world.Tick(ut);
                Assert.NotEqual(HomeVerdictState.Lost, Verdict(world));
            }
        }

        [Theory]
        [InlineData(CraftEnd.Recovered, true)]
        [InlineData(CraftEnd.Recovered, false)]
        [InlineData(CraftEnd.Absorbed, true)]
        [InlineData(CraftEnd.Absorbed, false)]
        public async Task ACraftThatWasNotDestroyedIsNotDeclaredLostAfterALoadEither(CraftEnd end, bool inTheAir)
        {
            await using var world = await RelaySilentAsync(inTheAir);
            world.Game.DestroyRelay(end);
            Ticks(world, 1800, 1802);

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), Saved(world));
            foreach (var ut in new[] { 1803.0, 1804, 2700, 2701, 2702, 2703, 9000 })
            {
                world.Tick(ut);
                Assert.NotEqual(HomeVerdictState.Lost, Verdict(world));
            }
        }

        /// <summary>The craft was flying on the timeline a load left behind, and the loaded game never had it.</summary>
        [Fact]
        public async Task ACraftOnlyAnAbandonedTimelineHadIsForgottenAndNeverDeclaredLost()
        {
            var game = new ScriptedContactGame { RelayCapability = InTheAir, TracksBySight = false };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            world.Game.DestroyRelay(null);
            Ticks(world, 1, 2);
            var before = Saved(world);
            game.LaunchRelay();
            Ticks(world, 3, 4, 700, 702);
            game.RelayConnected = false;
            game.Forecasts[Relay] = ScriptedContactGame.Forecast(Relay, 1000.0, 2000.0);
            Ticks(world, 1000, 1002, 1700, 1702);
            Assert.Equal(HomeVerdictState.Silent, Verdict(world));

            game.DestroyRelay(null);
            game.Forecasts.Clear();
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), before);
            foreach (var ut in new[] { 1703.0, 1704, 2700, 2701, 2702 })
            {
                world.Tick(ut);
                Assert.NotEqual(HomeVerdictState.Lost, Verdict(world));
            }

            Assert.DoesNotContain(world.Engine.HeardSnapshotNow()!.Centres, c => c.States.Any(s => s.Id == RelayNode));
        }
    }
}
