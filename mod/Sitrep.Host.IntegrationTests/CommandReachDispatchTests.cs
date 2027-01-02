using System.Collections.Generic;
using System.Threading;
using Sitrep.Contract;
using Sitrep.Host;
using Sitrep.Host.CommandCentres;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A command from a centre that has no route to the craft it addresses is
    /// held for a route rather than run, even while that craft still reaches
    /// home, and the delay the centre was quoted while it had a route is gone
    /// with the route.
    /// </summary>
    public class CommandReachDispatchTests
    {
        private const string Forward = "vessel:F";
        private const string Ground = "ground:Cape";
        private const string Craft = "G";
        private const double ForwardSeconds = 4.0;

        [Fact]
        public void ACentreThatLostItsRouteToACraftIsHeldNotQuotedItsLastDelay()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new CraftCommandTestUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                engine.SetAuthorityDelays(new[] { (Forward, Craft, ForwardSeconds) });
                engine.SetUnroutable(new Dictionary<string, IReadOnlyCollection<string>>());
                Tick(engine, 0.0);

                double? routed = null;
                engine.DispatchCommandAndWait(CraftCommandTestUplink.Command, "x", Forward, _ => { }, TestBudgets.Op, onAccepted: s => routed = s);
                Tick(engine, ForwardSeconds + 1.0);
                Assert.Equal(ForwardSeconds, routed);
                Assert.Equal(1, uplink.HandledCount);

                engine.SetAuthorityDelays(System.Array.Empty<(string, string, double)>());
                engine.SetUnroutable(new Dictionary<string, IReadOnlyCollection<string>>
                {
                    [Forward] = new[] { AuthorityMatrixPass.FleetNode(Craft) },
                });
                Tick(engine, 10.0);

                double? quoted = null;
                engine.DispatchCommandAndWait(CraftCommandTestUplink.Command, "y", Forward, _ => { }, TestBudgets.Op, onAccepted: s => quoted = s);
                Tick(engine, 100.0);

                Assert.NotEqual(ForwardSeconds, quoted);
                Assert.Equal(1, uplink.HandledCount);
                Assert.NotEqual(ForwardSeconds, engine.LedgerDelayFor(Forward, AuthorityMatrixPass.FleetNode(Craft)));

                // The craft still reaches home: its own link home is measured.
                engine.SetVesselDelay(Craft, 0.0);
                engine.DispatchCommandAndWait(CraftCommandTestUplink.Command, "z", Ground, _ => { }, TestBudgets.Op);
                Tick(engine, 200.0);
                Assert.Equal(2, uplink.HandledCount);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// A craft that can be sent to and not heard: the throttle reaches it at the
        /// delay it was quoted, and nothing it answers comes back.
        /// </summary>
        [Fact]
        public void AThrottleToACraftThatCannotBeHeardRunsAtTheDelayItWasQuotedAndIsNotAnswered()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new ThrottleTestUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                Hear(CommsDirection.Both);
                Tick(engine, 0.0);
                Hear(CommsDirection.Forward);

                double? quoted = null;
                var answers = 0;
                engine.DispatchCommandAndWait(
                    ThrottleTestUplink.Command, new Dictionary<string, object?> { ["value"] = 0.5 }, Ground, _ => answers++, TestBudgets.Op, onAccepted: s => quoted = s);
                Assert.Equal(ForwardSeconds, quoted);

                Tick(engine, ForwardSeconds - 0.5);
                Assert.Equal(0, uplink.HandledCount);
                Tick(engine, ForwardSeconds + 0.5);
                Assert.Equal(1, uplink.HandledCount);

                Tick(engine, (2 * ForwardSeconds) + 10.0);
                Assert.Equal(0, answers);

                Hear(CommsDirection.Both);
                engine.DispatchCommandAndWait(
                    ThrottleTestUplink.Command, new Dictionary<string, object?> { ["value"] = 0.6 }, Ground, _ => answers++, TestBudgets.Op);
                Tick(engine, 40.0);
                Assert.Equal(2, uplink.HandledCount);
                Assert.Equal(1, answers);
            }
            finally
            {
                engine.Stop();
            }

            void Hear(CommsDirection carried)
            {
                engine.SetActiveVesselDelays(new Dictionary<string, double> { [Ground] = ForwardSeconds });
                engine.SetCarried(new Dictionary<string, IReadOnlyDictionary<string, CommsDirection>>
                {
                    [Ground] = carried == CommsDirection.Both
                        ? new Dictionary<string, CommsDirection>()
                        : new Dictionary<string, CommsDirection> { [ChannelEngine.NodeId] = carried },
                });
            }
        }

        [Fact]
        public void ACentrePairThatLostItsRouteLosesItsDelayRow()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.Start();
            try
            {
                engine.SetCentreDelay(Forward, Ground, 7.0);
                engine.SetCentreRoutes(new Dictionary<string, IReadOnlyCollection<string>> { [Forward] = new[] { Ground } });
                Assert.Equal(7.0, engine.LedgerDelayFor(Forward, AuthorityMatrixPass.CentreNode(Ground)));

                engine.SetCentreRoutes(new Dictionary<string, IReadOnlyCollection<string>>());

                Assert.NotEqual(7.0, engine.LedgerDelayFor(Forward, AuthorityMatrixPass.CentreNode(Ground)));
            }
            finally
            {
                engine.Stop();
            }
        }

        private static void Tick(ChannelEngine engine, double ut) =>
            engine.TickAndWait(ut, new KspSnapshot { Ut = ut, Values = new Dictionary<string, object?>() }, TestBudgets.Op);

        /// <summary>The active craft's throttle, a continuous input, which goes on the live path and is never held.</summary>
        private sealed class ThrottleTestUplink : ISitrepUplink
        {
            public const string Command = "vessel.control.setThrottle";

            private int _handled;

            public int HandledCount => Volatile.Read(ref _handled);

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "throttle-reach-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Topic = VesselViewProvider.ControlTopic,
                        Kind = SampleKind.Continuous,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    },
                },
                Commands = new List<CommandDeclaration>
                {
                    new CommandDeclaration { Command = Command, Delay = DelayRole.Delayed, Subject = VesselViewProvider.ControlTopic },
                },
            };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void Register(IUplinkHost host) =>
                host.AddCommandHandler<object, string>(Command, _ =>
                {
                    Interlocked.Increment(ref _handled);
                    return "done";
                });
        }

        /// <summary>One delayed command whose subject is a named craft's own node.</summary>
        private sealed class CraftCommandTestUplink : ISitrepUplink
        {
            public const string Command = "reach.craft";
            private const string Topic = "fleet." + Craft + ".state";

            private int _handled;

            public int HandledCount => Volatile.Read(ref _handled);

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "command-reach-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    { Kind = SampleKind.Continuous,
                        Topic = Topic,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.Delayed,
                    },
                },
                Commands = new List<CommandDeclaration>
                {
                    new CommandDeclaration { Command = Command, Delay = DelayRole.Delayed, Subject = Topic },
                },
            };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(Topic, _ => null);
                host.AddCommandHandler<string, string>(Command, args =>
                {
                    Interlocked.Increment(ref _handled);
                    return "done:" + args;
                });
            }
        }
    }
}
