using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Sitrep.Propagation;
using Sitrep.Propagation.Contacts;
using Sitrep.Propagation.Visibility;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    public class PlacedRouteTests
    {
        private static readonly object A = new object();
        private static readonly object B = new object();

        private static (string, bool)? Name(CommsNodeHandle? handle) =>
            handle == null ? null : ReferenceEquals(handle.As<object>(), A) ? ("probe", false) : ("relay", false);

        private static Vector3d? Plan(CommsNodeHandle? node, Vector3d? world) =>
            world is { } w ? new Vector3d(w.X + 1.0, w.Y, w.Z) : (Vector3d?)null;

        private static List<CommsRouteHop> Route(Vector3d? from, Vector3d? to) =>
            new List<CommsRouteHop>
            {
                new CommsRouteHop(5.0, false, CommsNodeHandle.Of(A), CommsNodeHandle.Of(B), CommsDirection.Both, CommsDirection.None, from, to),
            };

        [Fact]
        public void EachHopsEndsAreTheBackendsWorldPositionsPlacedInThePlansAxes()
        {
            var placed = ActiveRoute.Placed(Route(new Vector3d(1, 2, 3), null), Name, Plan, 100.0)!;

            Assert.Equal(100.0, placed.Ut);
            Assert.Equal(new Vector3d(2, 2, 3), placed.Ends[0].From);
            Assert.Null(placed.Ends[0].To);
            Assert.Same(placed.Hops, placed.Hops);
            Assert.Equal("probe", placed.Hops[0].From);
        }

        [Fact]
        public void ARouteWithNoPlacingHasNoEndsPlaced()
        {
            var placed = ActiveRoute.Placed(Route(new Vector3d(1, 2, 3), new Vector3d(4, 5, 6)), Name, null, 100.0)!;

            Assert.Null(placed.Ends[0].From);
            Assert.Null(placed.Ends[0].To);
        }

        [Fact]
        public void ReversedTheRouteReadsFromTheCraftWithEachHopsEndsSwappedToo()
        {
            var placed = ActiveRoute.Placed(Route(new Vector3d(1, 0, 0), new Vector3d(9, 0, 0)), Name, Plan, 100.0)!;

            var shown = placed.Reversed();

            Assert.Equal("relay", shown.Hops[0].From);
            Assert.Equal(new Vector3d(10, 0, 0), shown.Ends[0].From);
            Assert.Equal(new Vector3d(2, 0, 0), shown.Ends[0].To);
            Assert.Equal(100.0, shown.Ut);
        }

        [Fact]
        public void ARouteHeardByACentreComesBackWithItsPositionsWhenItsOwnHopsWereGiven()
        {
            var placed = ActiveRoute.Placed(Route(new Vector3d(1, 0, 0), new Vector3d(9, 0, 0)), Name, Plan, 100.0)!;
            var routes = new ReceivedRoutes();

            routes.Note("centre", "craft", 100.0, placed.Hops, 0.0, placed);

            Assert.Same(placed, routes.PlacedOf("centre", "craft"));
            Assert.Null(routes.PlacedOf("centre", "another"));
            Assert.Null(routes.PlacedOf("elsewhere", "craft"));
        }

        [Fact]
        public void PositionsOfAnotherListOfHopsAreNotTakenForThisOnes()
        {
            var placed = ActiveRoute.Placed(Route(new Vector3d(1, 0, 0), new Vector3d(9, 0, 0)), Name, Plan, 100.0)!;
            var routes = new ReceivedRoutes();

            routes.Note("centre", "craft", 100.0, new List<CommsHop>(placed.Hops), 0.0, placed);

            Assert.Null(routes.PlacedOf("centre", "craft"));
        }

        private sealed class Pointed : IPointedLinkStrength
        {
            public double? SeenUt;
            public ContactHopGeometry? Seen;

            public ContactHopFacts FactsAt(double ut, double separationMeters) =>
                new ContactHopFacts(0.25, SignalQuantity.RangeFraction, null);

            public ContactHopFacts FactsAt(double ut, double separationMeters, ContactHopGeometry geometry)
            {
                SeenUt = ut;
                Seen = geometry;
                return new ContactHopFacts(0.75, SignalQuantity.RangeFraction, null);
            }
        }

        private sealed class Positions : IContactPositions
        {
            public Vector3d? NodeAt(string nodeId, double ut) => null;

            public Vector3d BodyAt(int bodyIndex, double ut) => new Vector3d(0, 0, 0);
        }

        private static readonly OrbitElements AnOrbit = new OrbitElements(700_000.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 3.5316e12);

        private static PathStrengths HeardWith(IContactLinkStrength strength) =>
            new PathStrengths(
                new[]
                {
                    CraftState.Orbiting(
                        "vessel:probe", 0.0, 1, AnOrbit, null, null, true,
                        new Dictionary<string, CraftLink> { ["vessel:relay"] = new CraftLink(1e12, null, strength) }),
                },
                null);

        private static (CentrePathView View, PlacedRoute Placed) Taken(Vector3d? from, Vector3d? to, IContactPositions? positions, IContactLinkStrength strength)
        {
            var placed = ActiveRoute.Placed(
                new List<CommsRouteHop> { new CommsRouteHop(5.0, false, CommsNodeHandle.Of(A), CommsNodeHandle.Of(B), CommsDirection.Both, CommsDirection.None, from, to) },
                Name,
                Plan,
                100.0)!;
            var view = CentrePath.Taken(
                placed.Hops, "probe", new ContactGameNode[0], id => null, 500.0, HeardWith(strength), placed, positions);
            return (view, placed);
        }

        [Fact]
        public void AHopWithBothEndsPlacedIsWeighedWhereItsDishesPointedAtTheTimeItWasTaken()
        {
            var pointed = new Pointed();

            var (view, placed) = Taken(new Vector3d(1, 0, 0), new Vector3d(9, 0, 0), new Positions(), pointed);

            Assert.Equal(0.75, view.Path.Hops[0].Strength);
            Assert.Equal(placed.Ut, pointed.SeenUt);
            Assert.Equal(new Vector3d(2, 0, 0), pointed.Seen!.Value.From);
            Assert.Equal(new Vector3d(10, 0, 0), pointed.Seen!.Value.To);
        }

        [Fact]
        public void AHopWithAnEndNotPlacedOrNoPositionsAnswersOnSeparationAlone()
        {
            var noEnd = new Pointed();
            var noPositions = new Pointed();

            var (a, _) = Taken(new Vector3d(1, 0, 0), null, new Positions(), noEnd);
            var (b, _) = Taken(new Vector3d(1, 0, 0), new Vector3d(9, 0, 0), null, noPositions);

            Assert.Equal(0.25, a.Path.Hops[0].Strength);
            Assert.Null(noEnd.Seen);
            Assert.Equal(0.25, b.Path.Hops[0].Strength);
            Assert.Null(noPositions.Seen);
        }
    }
}
