using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Propagation.Contacts;
using Sitrep.Propagation.Visibility;
using Xunit;
using Xunit.Abstractions;

namespace Sitrep.Propagation.Tests.Contacts
{
    public class ContactPlannerTests
    {
        private const double KerbinMu = 3.5316e12;
        private const double KerbinRadius = 600_000.0;
        private const double KerbinSiderealDay = 21_549.425;
        private const double MunMu = 6.5138398e10;
        private const double MunRadius = 200_000.0;
        private const double MunSma = 12_000_000.0;
        private const double SunMu = 1.1723328e18;
        private const double KerbinSma = 13_599_840_256.0;
        internal const int Sun = 0, Kerbin = 1, Mun = 2;

        private readonly ITestOutputHelper _output;

        public ContactPlannerTests(ITestOutputHelper output) => _output = output;

        private static IReadOnlyList<SystemBody> System() => new[]
        {
            new SystemBody(-1, new OrbitElements(0.0, 1.0, 0, 0, 0, 0, 0, 0.0)),
            new SystemBody(Sun, new OrbitElements(KerbinSma, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, SunMu), KerbinSiderealDay, 0.0),
            new SystemBody(Kerbin, new OrbitElements(MunSma, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu)),
        };

        internal static IPropagationProvider Propagator() => new KeplerProvider(System());

        internal static OrbitElements KerbinOrbit(double altitude, double meanAnomaly, double inclination = 0.0, double lan = 0.0) =>
            new OrbitElements(KerbinRadius + altitude, 0.0, inclination, lan, 0.0, meanAnomaly, 0.0, KerbinMu);

        private static RotatingGroundStation Station(double longitudeDeg) =>
            RotatingGroundStation.FromLatitudeLongitude(0.0, longitudeDeg, 0.0, KerbinSiderealDay, KerbinRadius, 0.0);

        internal static PlanNode Craft(string id, OrbitElements orbit, int parent = Kerbin) =>
            PlanNode.Orbiting(id, PropagationTarget.Vessel(id, parent, orbit));

        internal static OccludingBody[] KerbinOnly() => new[] { new OccludingBody(Kerbin, KerbinRadius) };

        [Fact]
        public void AStationOnABodyTheProviderDoesNotTurnIsNotKnownForTheWholePlan()
        {
            var unturned = new[]
            {
                new SystemBody(-1, new OrbitElements(0.0, 1.0, 0, 0, 0, 0, 0, 0.0)),
                new SystemBody(Sun, new OrbitElements(KerbinSma, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, SunMu)),
                new SystemBody(Kerbin, new OrbitElements(MunSma, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu)),
            };
            var nodes = new[] { Craft("vessel:a", KerbinOrbit(100_000.0, 0.3)), PlanNode.OnSurface("ground:ksc", Kerbin, Station(10.0)) };
            var pairs = new[] { new PlanPair("vessel:a", "ground:ksc", KerbinOnly(), null) };

            var plan = ContactPlanner.Plan(nodes, pairs, new KeplerProvider(unturned), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);

            Assert.Empty(plan.Pairs[0].Windows);
            var notKnown = Assert.Single(plan.Pairs[0].NotKnown);
            Assert.Null(notKnown.OpenUt);
            Assert.Null(notKnown.CloseUt);
        }

        private sealed class FramesProbe : IContactLinkModel
        {
            public IContactFrames? Frames;

            public double MarginAt(double ut, Vector3d from, Vector3d to, IContactPositions positions)
            {
                Frames = positions as IContactFrames;
                return 1.0;
            }
        }

        [Fact]
        public void ALinkModelIsHandedTheProvidersOrientationAndTheCraftsVelocity()
        {
            var probe = new FramesProbe();
            var nodes = new[] { Craft("vessel:a", KerbinOrbit(100_000.0, 0.3)), PlanNode.OnSurface("ground:ksc", Kerbin, Station(10.0)) };
            var pairs = new[] { new PlanPair("vessel:a", "ground:ksc", KerbinOnly(), null, probe) };

            ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 600.0, 10.0, 0.05);

            var frames = Assert.IsAssignableFrom<IContactFrames>(probe.Frames);
            var turn = frames.BodyOrientationAt(Kerbin, 1000.0);
            var expected = (360.0 * 1000.0 / KerbinSiderealDay) % 360.0 * Math.PI / 360.0;
            Assert.Equal(Math.Sin(expected), turn!.Value.Z, 9);
            Assert.Equal(Math.Cos(expected), turn.Value.W, 9);
            Assert.Null(frames.BodyOrientationAt(Sun, 1000.0));
            var speed = frames.NodeVelocityAt("vessel:a", 100.0)!.Value.Magnitude();
            Assert.Equal(Math.Sqrt(KerbinMu / (KerbinRadius + 100_000.0)), speed, 3);
            Assert.Null(frames.NodeVelocityAt("ground:ksc", 100.0));
        }

        [Fact]
        public void AStationOnATurnedBodyIsKnown()
        {
            var nodes = new[] { Craft("vessel:a", KerbinOrbit(100_000.0, 0.3)), PlanNode.OnSurface("ground:ksc", Kerbin, Station(10.0)) };
            var pairs = new[] { new PlanPair("vessel:a", "ground:ksc", KerbinOnly(), null) };

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);

            Assert.Empty(plan.Pairs[0].NotKnown);
        }

        [Fact]
        public void APlanForOneStationAndOneCraftMatchesTheSingleStationSweep()
        {
            var orbit = KerbinOrbit(100_000.0, 0.3);
            var nodes = new[] { Craft("vessel:a", orbit), PlanNode.OnSurface("ground:ksc", Kerbin, Station(10.0)) };
            var pairs = new[] { new PlanPair("vessel:a", "ground:ksc", KerbinOnly(), null) };
            const double horizon = 6 * 3600.0;
            const double step = 10.0;

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, horizon, step, 0.05);

            var single = VisibilitySweep.Run(
                new OrbitToRemoteStationGeometry(
                    PropagationTarget.Vessel("vessel:a", Kerbin, orbit),
                    PropagationFrame.CentredOn(Kerbin),
                    new OccludingBody[0],
                    Station(10.0),
                    KerbinRadius,
                    Propagator()),
                0.0,
                plan.Pairs[0].HorizonUt,
                step,
                0.05);
            var expected = single.Changes.Select(c => c.Ut).ToArray();
            var actual = plan.Pairs[0].Windows
                .SelectMany(w => new[] { w.OpenUt, w.CloseUt })
                .Where(t => t != null)
                .Select(t => t!.Value)
                .ToArray();

            Assert.NotEmpty(expected);
            Assert.Equal(expected.Length, actual.Length);
            for (var i = 0; i < expected.Length; i++)
            {
                Assert.InRange(actual[i], expected[i] - 0.1, expected[i] + 0.1);
            }
        }

        private static PlanNode SurfaceNode(string id, double longitudeDeg, double altitude) =>
            PlanNode.OnSurface(
                id,
                Kerbin,
                RotatingGroundStation.FromLatitudeLongitude(0.0, longitudeDeg, 0.0, KerbinSiderealDay, KerbinRadius, altitude));

        private static ContactPlan PlanSurfacePair(double apartMeters, double altitude)
        {
            var apartDeg = apartMeters / KerbinRadius * 180.0 / Math.PI;
            var nodes = new[]
            {
                SurfaceNode("ground:ksc", 10.0, altitude),
                SurfaceNode("vessel:pad", 10.0 + apartDeg, altitude),
            };
            var pairs = new[] { new PlanPair("vessel:pad", "ground:ksc", KerbinOnly(), null) };
            return ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 3600.0, 10.0, 0.05);
        }

        [Theory]
        [InlineData(0.0)]
        [InlineData(70.0)]
        public void ACraftOnThePadSeesAStationAtTheSameHeightBesideIt(double altitude)
        {
            var window = Assert.Single(PlanSurfacePair(1000.0, altitude).Pairs[0].Windows);

            Assert.Null(window.OpenUt);
            Assert.Null(window.CloseUt);
        }

        [Fact]
        public void ACraftFloatingJustBelowTheOccludingRadiusSeesNoStation()
        {
            // A splashed probe read 0.0776 m below sea level, 2315 m from a station 70 m up: a backend that occludes at the bare radius gives it no link.
            var apartDeg = 2315.0 / KerbinRadius * 180.0 / Math.PI;
            var nodes = new[]
            {
                SurfaceNode("ground:ksc", 10.0, 70.0),
                SurfaceNode("vessel:splashed", 10.0 + apartDeg, -0.0776),
            };
            var pairs = new[] { new PlanPair("vessel:splashed", "ground:ksc", KerbinOnly(), null) };

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 3600.0, 10.0, 0.05);

            Assert.Empty(plan.Pairs[0].Windows);
        }

        [Fact]
        public void ACraftAndAStationOnOppositeSidesOfTheBodyNeverSeeEachOther()
        {
            Assert.Empty(PlanSurfacePair(KerbinRadius * Math.PI * 0.5, 70.0).Pairs[0].Windows);
        }

        [Fact]
        public void TwoCraftOnOpposideSidesOfTheirPlanetNeverTalk()
        {
            var nodes = new[]
            {
                Craft("vessel:a", KerbinOrbit(100_000.0, 0.0)),
                Craft("vessel:b", KerbinOrbit(100_000.0, Math.PI)),
            };
            var pairs = new[] { new PlanPair("vessel:a", "vessel:b", KerbinOnly(), null) };

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);

            Assert.Empty(plan.Pairs[0].Windows);
        }

        [Fact]
        public void TwoCraftCloseTogetherOnOneOrbitTalkThroughout()
        {
            var nodes = new[]
            {
                Craft("vessel:a", KerbinOrbit(700_000.0, 0.0)),
                Craft("vessel:b", KerbinOrbit(700_000.0, 0.5)),
            };
            var pairs = new[] { new PlanPair("vessel:a", "vessel:b", KerbinOnly(), null) };

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);

            var window = Assert.Single(plan.Pairs[0].Windows);
            Assert.Null(window.OpenUt);
            Assert.Null(window.CloseUt);
        }

        [Fact]
        public void TwoCraftOnDifferentOrbitsMeetAndPartInTurn()
        {
            var nodes = new[]
            {
                Craft("vessel:low", KerbinOrbit(80_000.0, 0.0)),
                Craft("vessel:high", KerbinOrbit(2_000_000.0, 0.0)),
            };
            var pairs = new[] { new PlanPair("vessel:low", "vessel:high", KerbinOnly(), null) };

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);

            var windows = plan.Pairs[0].Windows;
            Assert.True(windows.Count >= 3, "the low craft laps the high one, so contact must come and go repeatedly");
            for (var i = 1; i < windows.Count; i++)
            {
                Assert.True(windows[i].OpenUt > windows[i - 1].CloseUt, "windows are in time order and do not overlap");
            }
        }

        [Fact]
        public void ALinkBeyondItsReachIsNeverInContact()
        {
            var nodes = new[]
            {
                Craft("vessel:a", KerbinOrbit(700_000.0, 0.0)),
                Craft("vessel:b", KerbinOrbit(700_000.0, 0.5)),
            };
            var pairs = new[] { new PlanPair("vessel:a", "vessel:b", KerbinOnly(), 1_000.0) };

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);

            Assert.Empty(plan.Pairs[0].Windows);
        }

        [Fact]
        public void AMoonBlocksACraftBehindItFromTheStations()
        {
            var behindMun = PlanNode.Orbiting(
                "vessel:lander",
                PropagationTarget.Vessel("vessel:lander", Mun, new OrbitElements(MunRadius + 20_000.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, MunMu)));
            var nodes = new[] { behindMun, PlanNode.OnSurface("ground:ksc", Kerbin, Station(0.0)) };
            var pairs = new[]
            {
                new PlanPair("vessel:lander", "ground:ksc", new[] { new OccludingBody(Kerbin, KerbinRadius), new OccludingBody(Mun, MunRadius) }, null),
            };

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);

            Assert.True(plan.Pairs[0].Windows.Count >= 2, "the lander's own orbit takes it behind the Mun and back out");
        }

        [Fact]
        public void ACraftOnAParabolaIsLeftOutWithoutSinkingTheOtherPairs()
        {
            var escaping = new OrbitElements(-2_000_000.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu);
            var nodes = new[]
            {
                Craft("vessel:a", KerbinOrbit(700_000.0, 0.0)),
                Craft("vessel:b", KerbinOrbit(700_000.0, 0.5)),
                Craft("vessel:away", escaping),
            };
            var pairs = new[]
            {
                new PlanPair("vessel:a", "vessel:b", KerbinOnly(), null),
                new PlanPair("vessel:a", "vessel:away", KerbinOnly(), null),
            };

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 3600.0, 10.0, 0.05);

            var only = Assert.Single(plan.Pairs);
            Assert.Equal("vessel:b", only.B);
        }

        [Fact]
        public void ACraftDriftingAtItsOwnMeanMotionAloneIsPlannedAsItsConic()
        {
            var orbit = KerbinOrbit(100_000.0, 0.3);
            var meanMotion = Math.Sqrt(KerbinMu / Math.Pow(orbit.Sma, 3));
            var seed = new SecularOrbit(orbit, 0.0, 0.0, meanMotion, null, SecularBasis.J2Estimate);
            var target = PropagationTarget.Vessel("vessel:a", Kerbin, orbit);
            var station = PlanNode.OnSurface("ground:ksc", Kerbin, Station(10.0));
            var pairs = new[] { new PlanPair("vessel:a", "ground:ksc", KerbinOnly(), null) };

            var conic = ContactPlanner.Plan(new[] { PlanNode.Orbiting("vessel:a", target), station }, pairs, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);
            var drifting = ContactPlanner.Plan(new[] { PlanNode.Drifting("vessel:a", target, seed), station }, pairs, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);

            Assert.Equal(conic.Pairs[0].Windows.Count, drifting.Pairs[0].Windows.Count);
            for (var i = 0; i < conic.Pairs[0].Windows.Count; i++)
            {
                Assert.Equal(conic.Pairs[0].Windows[i].OpenUt ?? 0.0, drifting.Pairs[0].Windows[i].OpenUt ?? 0.0, 3);
                Assert.Equal(conic.Pairs[0].Windows[i].CloseUt ?? 0.0, drifting.Pairs[0].Windows[i].CloseUt ?? 0.0, 3);
            }
        }

        [Fact]
        public void ANodeThatPrecessesMovesItsWindowsAndASeedsSpanBoundsThePair()
        {
            var orbit = KerbinOrbit(100_000.0, 0.3, inclination: 0.9);
            var meanMotion = Math.Sqrt(KerbinMu / Math.Pow(orbit.Sma, 3));
            var target = PropagationTarget.Vessel("vessel:a", Kerbin, orbit);
            var station = PlanNode.OnSurface("ground:ksc", Kerbin, Station(10.0));
            var pairs = new[] { new PlanPair("vessel:a", "ground:ksc", KerbinOnly(), null) };
            var still = new SecularOrbit(orbit, 0.0, 0.0, meanMotion, 5_000.0, SecularBasis.Analysis);
            var turning = new SecularOrbit(orbit, 1e-4, 0.0, meanMotion, 5_000.0, SecularBasis.Analysis);

            var a = ContactPlanner.Plan(new[] { PlanNode.Drifting("vessel:a", target, still), station }, pairs, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);
            var b = ContactPlanner.Plan(new[] { PlanNode.Drifting("vessel:a", target, turning), station }, pairs, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);

            Assert.InRange(a.Pairs[0].HorizonUt, 4_990.0, 5_000.0);
            var edgesA = a.Pairs[0].Windows.Select(w => w.CloseUt ?? w.OpenUt ?? 0.0).ToArray();
            var edgesB = b.Pairs[0].Windows.Select(w => w.CloseUt ?? w.OpenUt ?? 0.0).ToArray();
            Assert.NotEqual(edgesA, edgesB);
        }

        /// <summary>A dish on the first end, aimed at a node, seeing the second end only inside its beam.</summary>
        private sealed class Dish : IContactLinkModel
        {
            private readonly string _aim;
            private readonly double _beamwidth;

            public Dish(string aim, double beamwidth)
            {
                _aim = aim;
                _beamwidth = beamwidth;
            }

            public double MarginAt(double ut, Vector3d from, Vector3d to, IContactPositions positions)
            {
                var toward = positions.NodeAt(_aim, ut)!.Value - from;
                var peer = to - from;
                var cos = Vector3d.Dot(toward, peer) / (toward.Magnitude() * peer.Magnitude());
                return _beamwidth - Math.Acos(Math.Max(-1.0, Math.Min(1.0, cos)));
            }
        }

        [Fact]
        public void ADishAimedElsewhereIsNeverAContactAndOneAimedAtThePeerIs()
        {
            var nodes = new[]
            {
                Craft("vessel:a", KerbinOrbit(700_000.0, 0.0)),
                Craft("vessel:b", KerbinOrbit(700_000.0, 0.5)),
                Craft("vessel:c", KerbinOrbit(700_000.0, 3.0)),
            };
            var aimedAway = new[] { new PlanPair("vessel:a", "vessel:b", KerbinOnly(), null, new Dish("vessel:c", 0.05)) };
            var aimedAt = new[] { new PlanPair("vessel:a", "vessel:b", KerbinOnly(), null, new Dish("vessel:b", 0.05)) };

            var away = ContactPlanner.Plan(nodes, aimedAway, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);
            var at = ContactPlanner.Plan(nodes, aimedAt, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);

            Assert.Empty(away.Pairs[0].Windows);
            var window = Assert.Single(at.Pairs[0].Windows);
            Assert.Null(window.OpenUt);
            Assert.Null(window.CloseUt);
        }

        private sealed class Broken : IContactLinkModel
        {
            public double MarginAt(double ut, Vector3d from, Vector3d to, IContactPositions positions) =>
                throw new InvalidOperationException("a backend's own state is broken");
        }

        [Fact]
        public void ALinkModelThatThrowsLeavesItsPairOnGeometry()
        {
            var nodes = new[]
            {
                Craft("vessel:a", KerbinOrbit(700_000.0, 0.0)),
                Craft("vessel:b", KerbinOrbit(700_000.0, 0.5)),
            };
            var pairs = new[] { new PlanPair("vessel:a", "vessel:b", KerbinOnly(), null, new Broken()) };

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 6 * 3600.0, 10.0, 0.05);

            var window = Assert.Single(plan.Pairs[0].Windows);
            Assert.Null(window.OpenUt);
            Assert.Null(window.CloseUt);
        }

        [Fact]
        public void ANodeIsSolvedOncePerGridPointWhateverNumberOfPairsItIsIn()
        {
            var nodes = Enumerable.Range(0, 6)
                .Select(i => Craft("vessel:" + i, KerbinOrbit(500_000.0 + (i * 100_000.0), i)))
                .ToArray();
            var pairs = new List<PlanPair>();
            for (var i = 0; i < nodes.Length; i++)
            {
                for (var j = i + 1; j < nodes.Length; j++)
                {
                    pairs.Add(new PlanPair(nodes[i].Id, nodes[j].Id, KerbinOnly(), null));
                }
            }
            const double horizon = 3600.0;
            const double step = 10.0;

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, horizon, step, 0.05);

            var gridPoints = (long)(horizon / step) + 1;
            var onGrid = (nodes.Length + 1) * gridPoints;
            Assert.True(
                plan.PositionSolves < onGrid * 2,
                "fifteen pairs over six craft must not solve each craft once per pair (" + plan.PositionSolves + " solves, grid alone is " + onGrid + ")");
        }

        /// <summary>
        /// The cost a busy stock save asks of one plan, measured rather than
        /// assumed: twenty craft, ten ground stations, six hours. The figure is
        /// printed for the record rather than asserted, since wall time on a shared
        /// machine is not a fact about the code.
        /// </summary>
        [Fact]
        public void TheCostOfABusySavesPlanIsMeasured()
        {
            var nodes = new List<PlanNode>();
            var random = new Random(782);
            for (var i = 0; i < 20; i++)
            {
                var altitude = 80_000.0 + (random.NextDouble() * 3_000_000.0);
                nodes.Add(Craft("vessel:" + i, KerbinOrbit(altitude, random.NextDouble() * 2 * Math.PI, random.NextDouble() * 0.5, random.NextDouble() * 6.0)));
            }
            for (var s = 0; s < 10; s++)
            {
                nodes.Add(PlanNode.OnSurface("ground:" + s, Kerbin, Station(s * 36.0)));
            }
            var pairs = new List<PlanPair>();
            for (var i = 0; i < nodes.Count; i++)
            {
                for (var j = i + 1; j < nodes.Count; j++)
                {
                    if (nodes[i].Surface != null && nodes[j].Surface != null)
                    {
                        continue;
                    }
                    pairs.Add(new PlanPair(nodes[i].Id, nodes[j].Id, new[] { new OccludingBody(Kerbin, KerbinRadius), new OccludingBody(Mun, MunRadius) }, null));
                }
            }
            const double horizon = 6 * 3600.0;
            var propagator = Propagator();
            var step = ContactPlanner.StepFor(nodes, propagator, horizon);

            var clock = Stopwatch.StartNew();
            var plan = ContactPlanner.Plan(nodes, pairs, propagator, Kerbin, 0.0, horizon, step, 0.5);
            clock.Stop();

            var windows = plan.Pairs.Sum(p => p.Windows.Count);
            _output.WriteLine(
                "busy-save plan: " + nodes.Count + " nodes, " + pairs.Count + " pairs, step " + step.ToString("F1")
                + " s, " + plan.PositionSolves + " solves, " + plan.MarginEvaluations + " margin evaluations, "
                + windows + " windows, " + clock.ElapsedMilliseconds + " ms");

            Assert.Equal(pairs.Count, plan.Pairs.Count);
        }

        [Fact]
        public void ACraftOnAnEscapePathIsPlannedForWhileItsElementsHold()
        {
            // Periapsis 150 km over the equator at the station's longitude, then out along the hyperbola.
            var escape = new OrbitElements(-1_500_000.0, 1.5, 0.0, 0.0, 0.0, -0.05, 0.0, KerbinMu);
            var nodes = new[] { Craft("vessel:a", escape), PlanNode.OnSurface("ground:ksc", Kerbin, Station(0.0)) };
            var pairs = new[] { new PlanPair("vessel:a", "ground:ksc", KerbinOnly(), null) };

            var plan = ContactPlanner.Plan(nodes, pairs, Propagator(), Kerbin, 0.0, 1800.0, 10.0, 0.05);

            var pair = Assert.Single(plan.Pairs);
            Assert.True(pair.HorizonUt > 1700.0);
            Assert.NotEmpty(pair.Windows);
        }
    }
}
