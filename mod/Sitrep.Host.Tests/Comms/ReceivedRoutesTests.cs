using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    /// <summary>
    /// A relay chain to Eeloo, 286.49 s of signal delay from the probe to KSC.
    /// Relay 7 is destroyed at UT 350304158 and the game reroutes the probe
    /// from Relay 8 straight to the Jool relay. KSC learns of the new route
    /// from the first sample sent over it, one signal delay later.
    /// </summary>
    public class ReceivedRoutesTests
    {
        private const string Ksc = "ground:Kerbin: KSC";
        private const string Probe = "vessel:probe";
        private const double DeletedAt = 350304158.0;

        /// <summary>A route home over <paramref name="relays"/>, each hop a share of 85.89 Gm.</summary>
        private static IReadOnlyList<CommsHop> Over(params string[] relays)
        {
            var hops = new List<CommsHop>();
            var from = "probe";
            var each = 85_888_000_000.0 / (relays.Length + 1);
            foreach (var to in relays.Concat(new[] { "ksc" }))
            {
                hops.Add(new CommsHop { From = from, To = to, DistanceMeters = each });
                from = to;
            }
            return hops;
        }

        private static readonly IReadOnlyList<CommsHop> Chain = Over("r8", "r7", "r6", "r5", "r4", "r3", "r2", "r1");

        private static readonly IReadOnlyList<CommsHop> Rerouted = Over("r8", "r6", "r4", "r2", "r1");

        private static string? First(IReadOnlyList<CommsHop>? route) => route?[1].To;

        [Fact]
        public void AnOpenRouteReportsItsDelayOnlyForTheCraftItWasTakenFrom()
        {
            var routes = new ReceivedRoutes();
            Assert.Null(routes.OpenSeconds(Ksc, Probe));

            routes.Note(Ksc, Probe, 100.0, Chain, 1.0);
            routes.Note(Ksc, Probe, 500.0, Chain, 1.0);

            Assert.True(routes.OpenSeconds(Ksc, Probe) > 0.0);
            Assert.Null(routes.OpenSeconds(Ksc, "vessel:other"));

            routes.Note(Ksc, Probe, 900.0, null, 1.0);
            routes.Note(Ksc, Probe, 1500.0, null, 1.0);
            Assert.Null(routes.OpenSeconds(Ksc, Probe));
        }

        [Fact]
        public void ARerouteReachesTheCentreOneSignalDelayAfterIt()
        {
            var routes = new ReceivedRoutes();
            for (var ut = DeletedAt - 600.0; ut < DeletedAt; ut += 1.0)
            {
                routes.Note(Ksc, Probe, ut, Chain, 1.0);
            }

            Assert.Equal("r7", First(routes.Note(Ksc, Probe, DeletedAt, Rerouted, 1.0)));
            for (var ut = DeletedAt + 1.0; ut < DeletedAt + 286.0; ut += 1.0)
            {
                Assert.Equal("r7", First(routes.Note(Ksc, Probe, ut, Rerouted, 1.0)));
            }
            Assert.Equal("r6", First(routes.Note(Ksc, Probe, DeletedAt + 287.0, Rerouted, 1.0)));
        }

        [Fact]
        public void ALostRouteReachesTheCentreWithTheLastSamplesSentOverIt()
        {
            var routes = new ReceivedRoutes();
            for (var ut = DeletedAt - 600.0; ut < DeletedAt; ut += 1.0)
            {
                routes.Note(Ksc, Probe, ut, Chain, 1.0);
            }

            Assert.NotNull(routes.Note(Ksc, Probe, DeletedAt, null, 1.0));
            Assert.NotNull(routes.Note(Ksc, Probe, DeletedAt + 285.0, null, 1.0));
            Assert.Null(routes.Note(Ksc, Probe, DeletedAt + 287.0, null, 1.0));
        }

        [Fact]
        public void ARouteTheCentreHasNotYetHeardOverIsNoRoute()
        {
            var routes = new ReceivedRoutes();

            Assert.Null(routes.Note(Ksc, Probe, DeletedAt, Chain, 1.0));
            Assert.NotNull(routes.Note(Ksc, Probe, DeletedAt + 287.0, Chain, 1.0));
        }

        [Fact]
        public void WithNoDelayAppliedTheRouteIsKnownAtOnce()
        {
            var routes = new ReceivedRoutes();

            Assert.Equal("r7", First(routes.Note(Ksc, Probe, DeletedAt, Chain, 0.0)));
            Assert.Equal("r6", First(routes.Note(Ksc, Probe, DeletedAt + 1.0, Rerouted, 0.0)));
        }

        [Fact]
        public void ACraftNotedInTheBackgroundIsKnownWhenItBecomesTheActiveOne()
        {
            var routes = new ReceivedRoutes();
            routes.Note(Ksc, Probe, DeletedAt, Chain, 1.0);
            routes.NoteOther(Ksc, "vessel:other", DeletedAt, Placed(Rerouted), 1.0);
            routes.NoteOther(Ksc, "vessel:other", DeletedAt + 30.0, Placed(Chain), 1.0);

            Assert.Equal("r6", First(routes.Note(Ksc, "vessel:other", DeletedAt + 290.0, Chain, 1.0)));
            Assert.False(routes.AwaitingFirst(Ksc));
        }

        [Fact]
        public void ACraftNotedInTheBackgroundChangesNothingSaidOfTheActiveOne()
        {
            var routes = new ReceivedRoutes();
            routes.Note(Ksc, Probe, DeletedAt, Chain, 1.0);
            routes.Note(Ksc, Probe, DeletedAt + 287.0, Chain, 1.0);
            routes.NoteOther(Ksc, "vessel:other", DeletedAt + 288.0, null, 1.0);

            Assert.False(routes.AwaitingFirst(Ksc));
            Assert.False(routes.Lost(Ksc));
        }

        [Fact]
        public void NoRouteWhileTheLinksComeUpIsNotALostRoute()
        {
            var routes = new ReceivedRoutes();
            routes.Note(Ksc, Probe, DeletedAt, Chain, 1.0);
            routes.Note(Ksc, Probe, DeletedAt + 1.0, null, 1.0, settling: true);
            routes.Note(Ksc, Probe, DeletedAt + 2.0, Chain, 1.0);

            Assert.NotNull(routes.Note(Ksc, Probe, DeletedAt + 287.6, Chain, 1.0));
            Assert.False(routes.Lost(Ksc));
        }

        [Fact]
        public void ACraftGoneFromTheGameIsForgotten()
        {
            var routes = new ReceivedRoutes();
            routes.NoteOther(Ksc, "vessel:other", DeletedAt, Placed(Chain), 1.0);
            routes.KeepOnly(craft => craft == Probe);

            Assert.Null(routes.Note(Ksc, "vessel:other", DeletedAt + 290.0, Chain, 1.0));
        }

        /// <summary>Loading a save puts back what the centre had learned by it, and a reroute still crossing then lands when it would have.</summary>
        [Fact]
        public void ASaveIsGoneBackToWithTheNewsStillCrossingThen()
        {
            var routes = new ReceivedRoutes();
            for (var ut = DeletedAt - 300.0; ut < DeletedAt; ut += 10.0)
            {
                routes.Note(Ksc, Probe, ut, Chain, 1.0);
            }
            routes.Note(Ksc, Probe, DeletedAt, Rerouted, 1.0);
            routes.Note(Ksc, Probe, DeletedAt + 50.0, Rerouted, 1.0);
            routes.KeepFor("save");
            routes.Note(Ksc, Probe, DeletedAt + 340.0, null, 1.0);
            routes.Note(Ksc, Probe, DeletedAt + 700.0, null, 1.0);
            routes.KeepFor("later save");

            foreach (var _ in new[] { "first load", "second load" })
            {
                routes.GoBackTo("save");

                Assert.Equal("r7", First(routes.Note(Ksc, Probe, DeletedAt + 51.0, Rerouted, 1.0)));
                Assert.Equal("r7", First(routes.Note(Ksc, Probe, DeletedAt + 285.0, Rerouted, 1.0)));
                Assert.Equal("r6", First(routes.Note(Ksc, Probe, DeletedAt + 288.0, Rerouted, 1.0)));
            }

            Assert.False(routes.HasKept("later save"));
        }

        [Fact]
        public void AGameWithNoneOfItsPastHereLeavesNoRouteAndNoSaveOfTheLastOne()
        {
            var routes = new ReceivedRoutes();
            routes.Note(Ksc, Probe, DeletedAt, Chain, 1.0);
            routes.Note(Ksc, Probe, DeletedAt + 290.0, Chain, 1.0);
            routes.KeepFor("save");

            routes.StartAfresh(DeletedAt + 5000.0);

            Assert.Null(routes.OpenSeconds(Ksc, Probe));
            Assert.False(routes.HasKept("save"));
        }

        /// <summary>The first route a loaded game has for a craft is known at once. One read before the load belongs to the game left, and one gained later is news that has to cross.</summary>
        [Fact]
        public void OnlyTheRouteTheLoadedGameHadIsKnownAtOnce()
        {
            var routes = new ReceivedRoutes();
            routes.StartAfresh(DeletedAt);
            var old = Placed(Chain, DeletedAt - 0.5);
            Assert.Null(routes.Note(Ksc, Probe, DeletedAt, old.Hops, 1.0, old));

            var loaded = Placed(Rerouted, DeletedAt + 1.0);
            Assert.Equal("r6", First(routes.Note(Ksc, Probe, DeletedAt + 1.0, loaded.Hops, 1.0, loaded)));
            Assert.Equal("r6", First(routes.Note(Ksc, Probe, DeletedAt + 200.0, Chain, 1.0)));
            routes.EndLook(false);
            routes.EndLook(false);

            var later = Placed(Chain, DeletedAt + 201.0);
            Assert.Null(routes.Note(Ksc, "vessel:launched", DeletedAt + 201.0, later.Hops, 1.0, later));
        }

        [Fact]
        public void ALostRouteAndARegainedOneAreEachKnownWhenTheyReachTheCentre()
        {
            const double delay = 286.49;
            var routes = new ReceivedRoutes();
            for (var ut = 0.0; ut < 3000.0; ut += 1.0)
            {
                routes.Note(Ksc, Probe, ut, ut >= 1000.0 && ut < 2000.0 ? null : Chain, 1.0);

                if (ut > delay + 1.0)
                {
                    var none = ut >= 1000.0 + delay && ut < 2000.0 + delay;
                    Assert.Equal(none, routes.KnownToHaveNone(Ksc, Probe));
                    Assert.Equal(none, routes.OpenRoute(Ksc, Probe) == null);
                }
            }
        }

        [Fact]
        public void AFirstRouteStillCrossingLeavesACraftWithoutOneKnownToHaveNone()
        {
            var routes = new ReceivedRoutes();
            Assert.Null(routes.KnownToHaveNone(Ksc, Probe));
            routes.Note(Ksc, Probe, 1.0, null, 1.0);
            routes.Note(Ksc, Probe, 2.0, null, 1.0);
            Assert.Null(routes.KnownToHaveNone(Ksc, Probe));

            routes.Note(Ksc, Probe, 3.0, Chain, 1.0);
            Assert.True(routes.KnownToHaveNone(Ksc, Probe));

            routes.Note(Ksc, Probe, 300.0, Chain, 1.0);
            Assert.False(routes.KnownToHaveNone(Ksc, Probe));
        }

        [Fact]
        public void OneLookBeforeTheRadioIsUpDoesNotSayTheCraftHasNoRoute()
        {
            var routes = new ReceivedRoutes();
            routes.Note(Ksc, Probe, 1.0, null, 1.0);
            routes.Note(Ksc, Probe, 2.0, Chain, 1.0);

            Assert.False(routes.KnownToHaveNone(Ksc, Probe));
        }

        private static PlacedRoute Placed(IReadOnlyList<CommsHop> hops, double ut = DeletedAt) =>
            new PlacedRoute(hops, hops.Select(_ => new HopEnds(null, null)).ToList(), ut);

        [Fact]
        public void AnotherCraftStartsWithNothingHeard()
        {
            var routes = new ReceivedRoutes();
            routes.Note(Ksc, Probe, DeletedAt, Chain, 1.0);
            Assert.NotNull(routes.Note(Ksc, Probe, DeletedAt + 287.0, Chain, 1.0));

            Assert.Null(routes.Note(Ksc, "vessel:other", DeletedAt + 288.0, Chain, 1.0));
        }
    }
}
