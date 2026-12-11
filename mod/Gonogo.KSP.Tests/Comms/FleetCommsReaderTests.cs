using System;
using System.Collections.Generic;
using CommNet;
using Sitrep.Host.Comms;
using Xunit;
using Sitrep.Contract;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// <see cref="FleetCommsReader.ReadNodePath"/> against the real CommNet
    /// types (CommNode / CommLink / CommPath are plain classes, no scene
    /// needed) and the real stock backend, with only the solver itself faked:
    /// the network subclass below overrides <c>FindPath</c>, which is the entry
    /// point <see cref="CommNetBackend.RouteBetween"/> routes through, so a test
    /// can say "these two are unroutable" or "the route is this chain of nodes"
    /// without standing up antennas, occlusion, or a range model. What is under
    /// test is the reader's own decisions -- which absences stay absent, and
    /// whether the whole walked route is measured -- not stock's Dijkstra.
    ///
    /// <para>Which router answers at all is a separate question, and it is
    /// <see cref="RouteBackendDispatchTests"/>'s.</para>
    /// </summary>
    [Collection(GonogoLogCapture.Name)]
    public class FleetCommsReaderTests
    {
        private const double C = SignalDelay.SpeedOfLightMetersPerSecond;

        private static SignalDelayConfig Enabled() =>
            new SignalDelayConfig { Enabled = true, LightSpeedScale = 1.0 };

        /// <summary>The real vanilla backend, whose router is stock's <c>FindPath</c>.</summary>
        private static CommNetBackend Stock() => new CommNetBackend();

        /// <summary>A CommNetwork whose pathfinding is scripted: null route = unroutable.</summary>
        private sealed class ScriptedNetwork : CommNetwork
        {
            private readonly Func<CommNode, CommNode, CommNode[]?> _route;

            internal ScriptedNetwork(Func<CommNode, CommNode, CommNode[]?> route) => _route = route;

            internal List<(CommNode Start, CommNode End)> Requests { get; } =
                new List<(CommNode, CommNode)>();

            public override bool FindPath(CommNode start, CommPath path, CommNode end)
            {
                Requests.Add((start, end));
                var chain = _route(start, end);
                if (chain == null)
                {
                    return false;
                }

                for (var i = 0; i + 1 < chain.Length; i++)
                {
                    path.Add(new CommLink { a = chain[i], b = chain[i + 1] });
                }
                return true;
            }
        }

        private static CommNode NodeAt(ScriptedNetwork net, double x, bool isHome = false)
        {
            var node = new CommNode
            {
                precisePosition = new Vector3d(x, 0.0, 0.0),
                isHome = isHome,
            };
            node.SetNet(net);
            return node;
        }

        [Fact]
        public void UnroutablePair_IsNull_NeverZero()
        {
            var net = new ScriptedNetwork((_, __) => null);
            var from = NodeAt(net, 0);
            var to = NodeAt(net, C);

            Assert.Null(FleetCommsReader.ReadNodePath(Stock(), from, to, Enabled()));
        }

        [Fact]
        public void SameNodeAtBothEnds_IsNotARoute_AndNeverAsksTheSolver()
        {
            var net = new ScriptedNetwork((_, __) => throw new InvalidOperationException("must not solve"));
            var node = NodeAt(net, 0);

            Assert.Null(FleetCommsReader.ReadNodePath(Stock(), node, node, Enabled()));
            Assert.Empty(net.Requests);
        }

        [Fact]
        public void MissingNode_IsNull()
        {
            var net = new ScriptedNetwork((_, __) => throw new InvalidOperationException("must not solve"));
            var node = NodeAt(net, 0);

            Assert.Null(FleetCommsReader.ReadNodePath(Stock(), null, node, Enabled()));
            Assert.Null(FleetCommsReader.ReadNodePath(Stock(), node, null, Enabled()));
            Assert.Empty(net.Requests);
        }

        [Fact]
        public void SingleHop_IsTheDistanceBetweenTheTwoNodes()
        {
            ScriptedNetwork? net = null;
            CommNode? from = null;
            CommNode? to = null;
            net = new ScriptedNetwork((_, __) => new[] { from!, to! });
            from = NodeAt(net, 0);
            to = NodeAt(net, C);

            var seconds = FleetCommsReader.ReadNodePath(Stock(), from, to, Enabled());

            Assert.NotNull(seconds);
            Assert.Equal(1.0, seconds!.Value, 9);
        }

        [Fact]
        public void MultiHopRoute_SumsEveryLeg_NotTheEndToEndChord()
        {
            ScriptedNetwork? net = null;
            CommNode? a = null;
            CommNode? relay = null;
            CommNode? b = null;
            net = new ScriptedNetwork((_, __) => new[] { a!, relay!, b! });
            a = NodeAt(net, 0);
            // The relay sits off to one side, so the route walked (2c + 2c) is
            // four times the 1c chord between the endpoints: measuring the chord
            // would understate the delay by a factor of four.
            relay = new CommNode { precisePosition = new Vector3d(0.5 * C, 2 * C, 0.0) };
            relay.SetNet(net);
            b = NodeAt(net, C, isHome: true);

            var seconds = FleetCommsReader.ReadNodePath(Stock(), a, b, Enabled());

            var legs = (relay.precisePosition - a.precisePosition).magnitude
                + (b.precisePosition - relay.precisePosition).magnitude;
            Assert.NotNull(seconds);
            Assert.Equal(legs / C, seconds!.Value, 9);
            Assert.True(seconds.Value > 1.0);
        }

        /// <summary>A backend compiled against an older contract: its route read calls a constructor that has since changed.</summary>
        private sealed class SkewedBackend : CommsBackendBase
        {
            public override string ProviderId => "skewed";

            public override IReadOnlyList<CommsRouteHop>? RouteBetween(CommsNodeHandle? from, CommsNodeHandle? to) =>
                throw new MissingMethodException("void Sitrep.Contract.CommsRouteHop..ctor(double,bool)");

            public override ICommsReachModel ReachModel(CommsNodeHandle? from, CommsNodeHandle? to) => throw new NotSupportedException();

            public override ICommsOcclusionModel OcclusionModel() => throw new NotSupportedException();

            public override ICommsDegradeModel DegradeModel() =>
                throw new MissingMethodException("void Sitrep.Contract.CommsDegradeModels..ctor()");

            protected override CommsSubject Subject() => throw new NotSupportedException();

            protected override CommsLinkState? LinkState() => throw new NotSupportedException();

            protected override IReadOnlyList<CommsLinkView>? ControlPath(object? vessel) => throw new NotSupportedException();
        }

        [Fact]
        public void ABackendBuiltForAnotherContract_IsReportedAsAFaultNotAsNoPath()
        {
            var net = new ScriptedNetwork((_, __) => null);
            var from = NodeAt(net, 0);
            var to = NodeAt(net, C);
            var backend = new SkewedBackend();
            var faults = new List<(object Provider, Exception Error)>();
            var previous = FleetCommsReader.ProviderFault;
            FleetCommsReader.ProviderFault = (provider, error) => faults.Add((provider, error));
            GonogoLog.Capture = (_, __) => { };
            try
            {
                var seconds = FleetCommsReader.ReadNodePath(backend, from, to, Enabled());

                Assert.Null(seconds);
                var fault = Assert.Single(faults);
                Assert.Same(backend, fault.Provider);
                Assert.IsType<MissingMethodException>(fault.Error);
            }
            finally
            {
                FleetCommsReader.ProviderFault = previous;
                GonogoLog.Capture = null;
            }
        }

        [Fact]
        public void ADegradeReadOnABackendBuiltForAnotherContract_IsReportedAsAFault()
        {
            var backend = new SkewedBackend();
            var faults = new List<object>();
            var previous = FleetCommsReader.ProviderFault;
            FleetCommsReader.ProviderFault = (provider, _) => faults.Add(provider);
            try
            {
                CommsCoreUplink.DegradeFor(backend);

                Assert.Same(backend, Assert.Single(faults));
            }
            finally
            {
                FleetCommsReader.ProviderFault = previous;
            }
        }

        [Fact]
        public void ReportIfSkew_RaisesAFaultOnlyForAMissingMemberOrType()
        {
            var faults = new List<Exception>();
            var previous = FleetCommsReader.ProviderFault;
            FleetCommsReader.ProviderFault = (_, error) => faults.Add(error);
            try
            {
                var provider = new object();
                FleetCommsReader.ReportIfSkew(provider, new InvalidOperationException("torn down"));
                FleetCommsReader.ReportIfSkew(null, new MissingMethodException("void X..ctor()"));
                Assert.Empty(faults);

                FleetCommsReader.ReportIfSkew(provider, new TypeLoadException("Sitrep.Contract.Gone"));
                Assert.IsType<TypeLoadException>(Assert.Single(faults));
            }
            finally
            {
                FleetCommsReader.ProviderFault = previous;
            }
        }

        [Fact]
        public void AnOrdinaryFailure_StaysNoPathAndIsNotAFault()
        {
            var net = new ScriptedNetwork((_, __) => throw new InvalidOperationException("torn down"));
            var from = NodeAt(net, 0);
            var to = NodeAt(net, C);
            var faults = new List<object>();
            var previous = FleetCommsReader.ProviderFault;
            FleetCommsReader.ProviderFault = (provider, _) => faults.Add(provider);
            GonogoLog.Capture = (_, __) => { };
            try
            {
                Assert.Null(FleetCommsReader.ReadNodePath(Stock(), from, to, Enabled()));
                Assert.Empty(faults);
            }
            finally
            {
                FleetCommsReader.ProviderFault = previous;
                GonogoLog.Capture = null;
            }
        }

        [Fact]
        public void SolvesFromTheGivenStartNode_NotFromWhateverIsHome()
        {
            ScriptedNetwork? net = null;
            CommNode? from = null;
            CommNode? to = null;
            net = new ScriptedNetwork((_, __) => new[] { from!, to! });
            from = NodeAt(net, 0);
            to = NodeAt(net, C);

            FleetCommsReader.ReadNodePath(Stock(), from, to, Enabled());

            var request = Assert.Single(net.Requests);
            Assert.Same(from, request.Start);
            Assert.Same(to, request.End);
        }

        [Fact]
        public void NoElectedBackend_IsNull_AndNeverSolvesItself()
        {
            var net = new ScriptedNetwork((_, __) => throw new InvalidOperationException("must not solve"));
            var from = NodeAt(net, 0);
            var to = NodeAt(net, C);

            Assert.Null(FleetCommsReader.ReadNodePath(null, from, to, Enabled()));
            Assert.Empty(net.Requests);
        }

        [Fact]
        public void DelayDisabled_OverARoutedPath_IsAppliedZero()
        {
            ScriptedNetwork? net = null;
            CommNode? from = null;
            CommNode? to = null;
            net = new ScriptedNetwork((_, __) => new[] { from!, to! });
            from = NodeAt(net, 0);
            to = NodeAt(net, C);

            Assert.Equal(0.0, FleetCommsReader.ReadNodePath(Stock(), from, to, SignalDelayConfig.Off()));
        }
    }
}
