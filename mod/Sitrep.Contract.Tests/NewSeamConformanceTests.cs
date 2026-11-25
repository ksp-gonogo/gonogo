using System;
using System.Collections.Generic;
using Sitrep.Contract.TestSupport;
using Xunit;

namespace Sitrep.Contract.Tests
{
    /// <summary>
    /// The conformance assertions for four seams, shown to pass for an implementation
    /// that keeps each seam's promise and to fail for one that breaks it, so a
    /// green run of an implementer's own tests means the assertion looked.
    /// </summary>
    public class NewSeamConformanceTests
    {
        private sealed class Links : ICommsEditorLinks
        {
            private readonly double _reach;

            public Links(double reach) => _reach = reach;

            public CommsEditorLinks? EditorLinks(IReadOnlyList<EditorAntenna> antennas, bool hasRelayEnabler) =>
                new CommsEditorLinks
                {
                    SignalSpeed = 299_792_458.0,
                    Nodes = new List<CommsEditorLinkNode>
                    {
                        new CommsEditorLinkNode { Id = "kerbin-ksc", Name = "KSC", ReachMeters = antennas.Count == 0 ? 0 : _reach },
                    },
                };
        }

        [Fact]
        public void EditorLinksPassForAnHonestAnswerAndFailForANegativeReach()
        {
            var antennas = new List<EditorAntenna> { new EditorAntenna { Power = 5e6, Relay = false } };
            CommsEditorLinksConformance.AssertEditorLinksContract(new Links(2e9), antennas, false);
            Assert.ThrowsAny<Exception>(() =>
                CommsEditorLinksConformance.AssertEditorLinksContract(new Links(-1.0), antennas, false));
        }

        private sealed class StockNetwork : ICommsStockModel
        {
            private readonly double? _range;
            private readonly bool _groundToGround;

            public StockNetwork(double? range, bool groundToGround = false)
            {
                _range = range;
                _groundToGround = groundToGround;
            }

            public CommsStockModel? StockModel() =>
                new CommsStockModel
                {
                    Nodes = new List<CommsStockNode>
                    {
                        new CommsStockNode { Id = "ground:KSC", RelayCurve = new[] { new CommsStockCurveKey { Time = 0, Value = 0 }, new CommsStockCurveKey { Time = 1, Value = 1 } } },
                        new CommsStockNode { Id = "ground:Station", RelayCurve = null },
                        new CommsStockNode { Id = "vessel:a", RelayCurve = null },
                    },
                    Pairs = new List<CommsStockPair>
                    {
                        _groundToGround
                            ? new CommsStockPair { First = "ground:KSC", Second = "ground:Station", RelayRelayRange = 5e6 }
                            : new CommsStockPair { First = "ground:KSC", Second = "vessel:a", RelayRelayRange = _range },
                    },
                    Occluders = new List<CommsStockOccluder> { new CommsStockOccluder { BodyIndex = 1, RadiusX = 6e5, RadiusY = 6e5, RadiusZ = 6e5 } },
                };
        }

        [Fact]
        public void StockModelPassesForAHonestNetworkAndFailsForAnInventedRangeOrAGroundPair()
        {
            CommsStockModelConformance.AssertStockModelContract(new StockNetwork(5e6));
            CommsStockModelConformance.AssertStockModelContract(new StockNetwork(null));
            Assert.ThrowsAny<Exception>(() => CommsStockModelConformance.AssertStockModelContract(new StockNetwork(0.0)));
            Assert.ThrowsAny<Exception>(() => CommsStockModelConformance.AssertStockModelContract(new StockNetwork(double.NaN)));
            Assert.ThrowsAny<Exception>(() => CommsStockModelConformance.AssertStockModelContract(new StockNetwork(5e6, groundToGround: true)));
        }

        private sealed class Positions : IContactPositions
        {
            public Vector3d? NodeAt(string nodeId, double ut) => new Vector3d(700_000.0, 0.0, 0.0);

            public Vector3d BodyAt(int bodyIndex, double ut) => new Vector3d(0.0, 0.0, 0.0);
        }

        private sealed class Knowledge : IContactLinkKnowledge
        {
            private readonly bool _flips;
            private int _calls;

            public Knowledge(bool flips) => _flips = flips;

            public bool KnownAt(double ut, Vector3d from, Vector3d to, IContactPositions positions) =>
                _flips ? ++_calls % 2 == 0 : ut < 1000.0 || ut > 2000.0;
        }

        [Fact]
        public void LinkKnowledgePassesForAPureAnswerAndFailsForOneThatChangesWithCallOrder()
        {
            ContactLinkKnowledgeConformance.AssertContactLinkKnowledgeContract(new Knowledge(false), new Positions(), 0.0, 3600.0);
            Assert.ThrowsAny<Exception>(() =>
                ContactLinkKnowledgeConformance.AssertContactLinkKnowledgeContract(new Knowledge(true), new Positions(), 0.0, 3600.0));
        }

        private sealed class RetargetKnows : IRetargetKnowledge
        {
            private readonly bool _flips;
            private int _calls;

            public RetargetKnows(bool flips) => _flips = flips;

            public bool MarginIfAimedAtKnown(string dishId, string peerId, double ut, Vector3d dish, Vector3d peer, IContactPositions positions) =>
                _flips ? ++_calls % 2 == 0 : ut < 1000.0 || ut > 2000.0;

            public bool PeerReceiveKnown(string peerId, string nodeId, double ut, Vector3d peer, Vector3d node, IContactPositions positions) => true;
        }

        [Fact]
        public void RetargetKnowledgePassesForAPureAnswerAndFailsForOneThatChangesWithCallOrder()
        {
            RetargetKnowledgeConformance.AssertRetargetKnowledgeContract(new RetargetKnows(false), new Positions(), "dish", "peer", "node", 0.0, 3600.0);
            Assert.ThrowsAny<Exception>(() =>
                RetargetKnowledgeConformance.AssertRetargetKnowledgeContract(new RetargetKnows(true), new Positions(), "dish", "peer", "node", 0.0, 3600.0));
        }

        private sealed class Author : IManeuverPlanAuthor
        {
            private readonly bool _lenient;
            private readonly HashSet<string> _held = new HashSet<string>();
            private int _next;

            public Author(bool lenient) => _lenient = lenient;

            public CommandResult<string> AddBurn(double ut, double prograde, double normal, double radialOut)
            {
                var id = "burn-" + ++_next;
                _held.Add(id);
                return CommandResult<string>.Ok(id);
            }

            public CommandResult UpdateBurn(string burnId, double ut, double prograde, double normal, double radialOut) =>
                _lenient || _held.Contains(burnId) ? new CommandResult() : CommandResult.Fail(CommandErrorCode.NotFound);

            public CommandResult RemoveBurn(string burnId) =>
                _held.Remove(burnId) || _lenient ? new CommandResult() : CommandResult.Fail(CommandErrorCode.NotFound);
        }

        [Fact]
        public void PlanAuthorPassesForAHonestPlanAndFailsForOneThatAcceptsAnIdItNeverGave()
        {
            ManeuverPlanAuthorConformance.AssertManeuverPlanAuthorContract(new Author(false), 5000.0);
            Assert.ThrowsAny<Exception>(() =>
                ManeuverPlanAuthorConformance.AssertManeuverPlanAuthorContract(new Author(true), 5000.0));
        }

        private sealed class Orientation : IBodyOrientationProvider
        {
            private readonly double _length;

            public Orientation(double length) => _length = length;

            public Rotation? BodyOrientation(int bodyIndex, double ut)
            {
                var half = ut * 1e-4;
                return new Rotation(0.0, 0.0, Math.Sin(half) * _length, Math.Cos(half) * _length);
            }
        }

        [Fact]
        public void BodyOrientationPassesForUnitQuaternionsAndFailsForOneThatStretches()
        {
            BodyOrientationConformance.AssertBodyOrientationContract(new Orientation(1.0), 1, 0.0, 86_400.0);
            Assert.ThrowsAny<Exception>(() =>
                BodyOrientationConformance.AssertBodyOrientationContract(new Orientation(1.5), 1, 0.0, 86_400.0));
        }

        private sealed class Thrust : IPropagationUnderThrust
        {
            private readonly bool _backwards;

            public Thrust(bool backwards) => _backwards = backwards;

            public PropagatedPath PropagateUnderThrust(
                PropagationSeed seed, int centreBodyIndex, IReadOnlyList<ThrustWindow> burn, double toUt, int maxPoints)
            {
                if (toUt <= seed.Ut)
                {
                    return PropagatedPath.Refused("the span ends at the seed");
                }

                if (burn == null || burn.Count == 0)
                {
                    return PropagatedPath.Refused("there is no burn to fly");
                }

                var path = new PropagatedPath { Solved = true, Kind = TrajectoryKind.Integrated, CentreBodyIndex = centreBodyIndex };
                var step = (toUt - seed.Ut) / 2.0 * (_backwards ? -1.0 : 1.0);
                for (var i = 0; i < 3; i++)
                {
                    path.States.Add(new BodyState { Ut = seed.Ut + (i * step), X = 700_000.0 + i, Y = 0.0, Z = 0.0 });
                }

                path.ReachedUt = path.States[2].Ut;
                return path;
            }
        }

        [Fact]
        public void ThrustPathPassesForAnAscendingPathAndFailsForOneThatRunsBackwards()
        {
            var seed = new PropagationSeed(
                new StateVector(new Vector3d(700_000.0, 0.0, 0.0), new Vector3d(0.0, 2246.0, 0.0)), 1, 100.0, 3.5316e12);
            var burn = new List<ThrustWindow> { new ThrustWindow { Ut = 100.0, ForceY = 60.0, Mass = 4.0, MassFlow = 17.0 } };
            PropagationUnderThrustConformance.AssertPropagationUnderThrustContract(new Thrust(false), seed, 1, burn, 160.0);
            Assert.ThrowsAny<Exception>(() =>
                PropagationUnderThrustConformance.AssertPropagationUnderThrustContract(new Thrust(true), seed, 1, burn, 160.0));
        }
    }
}
