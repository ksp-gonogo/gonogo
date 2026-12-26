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
    /// needed) and the real stock backend. A test links the nodes it wants
    /// joined, so "these two are unroutable" or "the route is this chain of
    /// nodes" needs no antennas, occlusion or range model. What is under test
    /// is the reader's own decisions (which absences stay absent, and whether
    /// the whole walked route is measured), not the route search.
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

        /// <summary>The real vanilla backend, which searches the nodes' own links.</summary>
        private static CommNetBackend Stock() => new CommNetBackend();

        /// <summary>A CommNetwork that counts its rebuilds, which a search of a dirty one runs first.</summary>
        private sealed class ScriptedNetwork : CommNetwork
        {
            internal int Rebuilds { get; private set; }

            internal void MarkDirty() => isDirty = true;

            internal bool TornDown { get; set; }

            public override void Rebuild()
            {
                if (TornDown)
                {
                    throw new InvalidOperationException("torn down");
                }
                isDirty = false;
                Rebuilds++;
            }
        }

        /// <summary>Links each node to the next, so the chain is the only route there is.</summary>
        private static void Chain(params CommNode[] nodes)
        {
            for (var i = 0; i + 1 < nodes.Length; i++)
            {
                var link = new CommLink { a = nodes[i], b = nodes[i + 1], strengthAR = 1.0, strengthBR = 1.0, strengthRR = 1.0 };
                nodes[i].Add(nodes[i + 1], link);
                nodes[i + 1].Add(nodes[i], link);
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
            var net = new ScriptedNetwork();
            var from = NodeAt(net, 0);
            var to = NodeAt(net, C);

            Assert.Null(FleetCommsReader.ReadNodePath(Stock(), from, to, Enabled()));
        }

        [Fact]
        public void SameNodeAtBothEnds_IsNotARoute_AndNeverAsksTheSolver()
        {
            var net = new ScriptedNetwork();
            var node = NodeAt(net, 0);
            net.MarkDirty();

            Assert.Null(FleetCommsReader.ReadNodePath(Stock(), node, node, Enabled()));
            Assert.Equal(0, net.Rebuilds);
        }

        [Fact]
        public void MissingNode_IsNull()
        {
            var net = new ScriptedNetwork();
            var node = NodeAt(net, 0);
            net.MarkDirty();

            Assert.Null(FleetCommsReader.ReadNodePath(Stock(), null, node, Enabled()));
            Assert.Null(FleetCommsReader.ReadNodePath(Stock(), node, null, Enabled()));
            Assert.Equal(0, net.Rebuilds);
        }

        [Fact]
        public void SingleHop_IsTheDistanceBetweenTheTwoNodes()
        {
            var net = new ScriptedNetwork();
            var from = NodeAt(net, 0);
            var to = NodeAt(net, C);
            Chain(from, to);

            var seconds = FleetCommsReader.ReadNodePath(Stock(), from, to, Enabled());

            Assert.NotNull(seconds);
            Assert.Equal(1.0, seconds!.Value, 9);
        }

        [Fact]
        public void MultiHopRoute_SumsEveryLeg_NotTheEndToEndChord()
        {
            var net = new ScriptedNetwork();
            var a = NodeAt(net, 0);
            // The relay sits off to one side, so the route walked (2c + 2c) is
            // four times the 1c chord between the endpoints: measuring the chord
            // would understate the delay by a factor of four.
            var relay = new CommNode { precisePosition = new Vector3d(0.5 * C, 2 * C, 0.0) };
            relay.SetNet(net);
            var b = NodeAt(net, C, isHome: true);
            Chain(a, relay, b);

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
            var net = new ScriptedNetwork();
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
            var net = new ScriptedNetwork { TornDown = true };
            var from = NodeAt(net, 0);
            var to = NodeAt(net, C);
            net.MarkDirty();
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
            var net = new ScriptedNetwork();
            var from = NodeAt(net, 0);
            var to = NodeAt(net, C);
            Chain(from, to);

            var home = NodeAt(net, 2 * C, isHome: true);
            Chain(to, home);

            var (_, hops) = FleetCommsReader.ReadNodeRoute(Stock(), from, to, Enabled());

            var hop = Assert.Single(hops!);
            Assert.True(ReferenceEquals(from, hop.FromHandle?.As<CommNode>()), "the route does not start at the given node");
            Assert.True(ReferenceEquals(to, hop.ToHandle?.As<CommNode>()), "the route does not end at the given node");
        }

        [Fact]
        public void NoElectedBackend_IsNull_AndNeverSolvesItself()
        {
            var net = new ScriptedNetwork();
            var from = NodeAt(net, 0);
            var to = NodeAt(net, C);
            Chain(from, to);
            net.MarkDirty();

            Assert.Null(FleetCommsReader.ReadNodePath(null, from, to, Enabled()));
            Assert.Equal(0, net.Rebuilds);
        }

        [Fact]
        public void DelayDisabled_OverARoutedPath_IsAppliedZero()
        {
            var net = new ScriptedNetwork();
            var from = NodeAt(net, 0);
            var to = NodeAt(net, C);
            Chain(from, to);

            Assert.Equal(0.0, FleetCommsReader.ReadNodePath(Stock(), from, to, SignalDelayConfig.Off()));
        }
    }
}
