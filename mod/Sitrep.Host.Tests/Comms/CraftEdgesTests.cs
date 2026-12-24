using System.Collections.Generic;
using System.Linq;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    public class CraftEdgesTests
    {
        private const string Home = "ground:Home";
        private const string Far = "ground:Far";
        private const string Craft = "X";

        [Fact]
        public void NothingHasArrivedUntilOneDelayAfterTheRouteIsFirstSeen()
        {
            var edge = new CraftEdge();
            edge.Advance(100, 30);
            Assert.Null(edge.At(100));
            Assert.Null(edge.At(129));
            Assert.Equal(100, edge.At(130));
        }

        [Fact]
        public void WhileTheRouteStandsTheEdgeFollowsThePresentByTheDelay()
        {
            var edge = new CraftEdge();
            edge.Advance(100, 30);
            edge.Advance(200, 30);
            Assert.Equal(170, edge.At(200));
            edge.Advance(201, 30);
            Assert.Equal(171, edge.At(201));
        }

        [Fact]
        public void ALongerDelayHoldsTheEdgeWhereItWas()
        {
            var edge = new CraftEdge();
            edge.Advance(100, 30);
            edge.Advance(200, 30);
            edge.Advance(201, 90);
            Assert.Equal(171, edge.At(201));
            edge.Advance(260, 90);
            Assert.Equal(171, edge.At(260));
            edge.Advance(270, 90);
            Assert.Equal(180, edge.At(270));
        }

        [Fact]
        public void WhatWasSentBeforeTheRouteWasLostStillArrivesAndNothingAfterItDoes()
        {
            var edge = new CraftEdge();
            edge.Advance(100, 30);
            edge.Advance(200, 30);
            edge.Advance(201, null);
            Assert.Equal(171, edge.At(201));
            edge.Advance(215, null);
            Assert.Equal(185, edge.At(215));
            edge.Advance(230, null);
            Assert.Equal(200, edge.At(230));
            edge.Advance(5000, null);
            Assert.Equal(200, edge.At(5000));
        }

        [Fact]
        public void AReturnedRouteHoldsTheEdgeForOneDelay()
        {
            var edge = new CraftEdge();
            edge.Advance(100, 30);
            edge.Advance(200, 30);
            edge.Advance(201, null);
            edge.Advance(500, 30);
            Assert.Equal(200, edge.At(500));
            edge.Advance(529, 30);
            Assert.Equal(200, edge.At(529));
            edge.Advance(531, 30);
            Assert.Equal(501, edge.At(531));
        }

        [Fact]
        public void ARouteLostBeforeItsFirstInstantArrivedStillDeliversWhatItCarried()
        {
            var edge = new CraftEdge();
            edge.Advance(100, 30);
            edge.Advance(110, 30);
            edge.Advance(111, null);
            Assert.Null(edge.At(111));
            edge.Advance(135, null);
            Assert.Equal(105, edge.At(135));
            edge.Advance(400, null);
            Assert.Equal(110, edge.At(400));
        }

        [Fact]
        public void ARouteLostForAMomentDoesNotHoldBackWhatWasAlreadyOnItsWay()
        {
            var edge = new CraftEdge();
            edge.Advance(100, 30);
            edge.Advance(200, 30);
            edge.Advance(201, null);
            edge.Advance(202, 30);
            Assert.Equal(172, edge.At(202));
            edge.Advance(225, 30);
            Assert.Equal(195, edge.At(225));
            edge.Advance(231, 30);
            Assert.Equal(200, edge.At(231));
            edge.Advance(232, 30);
            Assert.Equal(202, edge.At(232));
        }

        [Fact]
        public void EveryRouteLostWithinOneDelayStillDeliversWhatItCarried()
        {
            var edge = new CraftEdge();
            edge.Advance(100, 30);
            edge.Advance(200, 30);
            edge.Advance(201, null);
            edge.Advance(202, 30);
            edge.Advance(210, 30);
            edge.Advance(211, null);
            edge.Advance(212, 30);
            Assert.Equal(182, edge.At(212));
            edge.Advance(235, 30);
            Assert.Equal(205, edge.At(235));
            edge.Advance(241, 30);
            Assert.Equal(210, edge.At(241));
            edge.Advance(245, 30);
            Assert.Equal(215, edge.At(245));
        }

        [Fact]
        public void ADelayThatIsNotANumberCountsAsNoRoute()
        {
            var edge = new CraftEdge();
            edge.Advance(100, double.NaN);
            edge.Advance(200, double.PositiveInfinity);
            edge.Advance(300, -1);
            Assert.Null(edge.At(1000));
        }

        [Fact]
        public void ACentreThatNeverHadARouteHasNoEdge()
        {
            var edges = new CraftEdges();
            edges.Advance(Home, Craft, 100, null);
            edges.Tick(100, new[] { Home });
            Assert.Null(edges.EdgeAt(Home, Craft));
            Assert.Null(edges.EdgeOf(Craft));
        }

        [Fact]
        public void TheEdgeOfACraftIsThatOfTheOneCentreViewedFrom()
        {
            var edges = Both(200);
            edges.Tick(200, new[] { Far });
            Assert.Equal(190, edges.EdgeOf(Craft));
        }

        [Fact]
        public void WithScreensAtSeveralCentresTheEdgeOfACraftIsTheOldest()
        {
            var edges = Both(200);
            edges.Tick(200, new[] { Far, Home });
            Assert.Equal(140, edges.EdgeOf(Craft));
        }

        [Fact]
        public void TheEdgeOfACraftIsNullWhileAnyViewingCentreHasNone()
        {
            var edges = new CraftEdges();
            edges.Advance(Far, Craft, 100, 10);
            edges.Advance(Far, Craft, 200, 10);
            edges.Tick(200, new[] { Far, Home });
            Assert.Equal(190, edges.EdgeAt(Far, Craft));
            Assert.Null(edges.EdgeOf(Craft));
        }

        [Fact]
        public void TheEdgeOfACraftIsNullWithNoCentreViewedFrom()
        {
            var edges = Both(200);
            edges.Tick(200, new string[0]);
            Assert.Null(edges.EdgeOf(Craft));
        }

        [Fact]
        public void UntilARouteHasDeliveredTheEdgeIsTheLastStateHeard()
        {
            var edges = new CraftEdges();
            edges.Heard(Home, Craft, 50);
            edges.Heard(Home, Craft, 40);
            edges.Tick(100, new[] { Home });
            Assert.Equal(50, edges.EdgeAt(Home, Craft));

            edges.Advance(Home, Craft, 100, 30);
            edges.Tick(100, new[] { Home });
            Assert.Equal(50, edges.EdgeAt(Home, Craft));

            edges.Advance(Home, Craft, 140, 30);
            edges.Heard(Home, Craft, 139);
            edges.Tick(140, new[] { Home });
            Assert.Equal(110, edges.EdgeAt(Home, Craft));
        }

        [Fact]
        public void ACraftNoLongerAdvancedKeepsTheEdgeItsLastInstantLeft()
        {
            var edges = Both(200);
            edges.Tick(200, new[] { Home });
            Assert.Equal(140, edges.EdgeAt(Home, Craft));
            edges.Tick(5000, new[] { Home });
            Assert.Equal(200, edges.EdgeAt(Home, Craft));
            Assert.Equal(200, edges.EdgeAt(Far, Craft));
        }

        [Fact]
        public void AResetTimelineHasNoEdges()
        {
            var edges = Both(200);
            edges.Heard(Home, Craft, 150);
            edges.Tick(200, new[] { Home });
            edges.Reset();
            Assert.Null(edges.EdgeAt(Home, Craft));
            Assert.Null(edges.EdgeAt(Far, Craft));
        }

        private static CraftEdges Both(double ut)
        {
            var edges = new CraftEdges();
            edges.Advance(Home, Craft, 100, 60);
            edges.Advance(Far, Craft, 100, 10);
            edges.Advance(Home, Craft, ut, 60);
            edges.Advance(Far, Craft, ut, 10);
            return edges;
        }

        private static CraftEdges Loaded(bool linksSettling, params (string Centre, double Ut)[] saved)
        {
            var edges = new CraftEdges();
            edges.GameLoaded(new[] { "a" }, saved.ToDictionary(
                s => s.Centre, s => (IReadOnlyDictionary<string, double>)new Dictionary<string, double> { ["a"] = s.Ut, ["not in the game"] = s.Ut }), linksSettling);
            return edges;
        }

        private static double? At(CraftEdges edges, string centre, double ut, double? seconds, string craft = "a")
        {
            edges.Advance(centre, craft, ut, seconds);
            edges.Tick(ut, new[] { centre });
            return edges.EdgeAt(centre, craft);
        }

        [Fact]
        public void ACentreThatOpensAfterTheLoadWaitsTheSignalDelay()
        {
            var edges = Loaded(linksSettling: false);
            Assert.Equal(900, At(edges, "ksc", 1000, 100));
            edges.NoteLook(linksSettling: false);

            Assert.Null(At(edges, "outpost", 1001, 100));
            Assert.Null(At(edges, "outpost", 1100, 100));
            Assert.Equal(1002, At(edges, "outpost", 1102, 100));
        }

        [Fact]
        public void ACraftFoundOutOfContactOnceTheLinksHaveSettledWaitsForItsNextRoute()
        {
            var edges = Loaded(linksSettling: true, ("ksc", 700));
            Assert.Equal(700, At(edges, "ksc", 1000, null));
            edges.NoteLook(linksSettling: false);
            Assert.Equal(700, At(edges, "ksc", 1001, null));

            Assert.Equal(700, At(edges, "ksc", 1050, 100));
            Assert.Equal(1050, At(edges, "ksc", 1150, 100));
        }

        [Fact]
        public void ALongerDelayAfterTheLoadNeverMovesTheSavedEdgeBack()
        {
            var edges = Loaded(linksSettling: false, ("ksc", 950));

            Assert.Equal(950, At(edges, "ksc", 1000, 100));
            Assert.Equal(960, At(edges, "ksc", 1060, 100));
        }

        [Fact]
        public void ASavedEdgeOfACraftTheLoadedGameDoesNotHaveIsDropped()
        {
            var edges = Loaded(linksSettling: false, ("ksc", 950));
            edges.Tick(1000, new[] { "ksc" });

            Assert.Null(edges.EdgeAt("ksc", "not in the game"));
            Assert.Equal(950, edges.Snapshot()["ksc"]["a"]);
        }

        [Fact]
        public void AResetForgetsTheLoadBeforeIt()
        {
            var edges = Loaded(linksSettling: false, ("ksc", 950));
            edges.Reset();

            Assert.Null(At(edges, "ksc", 1000, 100));
            Assert.Empty(edges.Snapshot());
        }
    }
}
