using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The fly-by-wire lease under signal delay, with the arm and its renewals
    /// sent through the engine's delayed command path. A renewal takes as long as
    /// the arm to reach the craft, so the console has to send the first one
    /// without waiting for the arm's answer.
    /// </summary>
    public class FlyByWireLeaseDelayTests
    {
        private const string Commander = "ground";
        private const string Craft = "CRAFT-F";
        private const double OneWaySeconds = 38.0;
        private const double StepSeconds = 0.5;
        private const double RenewEverySeconds = 1.5;
        private const double StopRenewingAt = 100.0;

        [Theory]
        // From the press on.
        [InlineData(RenewEverySeconds, false)]
        // Only once the arm has been answered, a round trip after the press.
        [InlineData(2 * OneWaySeconds + RenewEverySeconds, true)]
        public void TheOverrideHoldsOnlyWhenRenewalsAreSentFromThePress(double firstRenewalAt, bool lapses)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var craft = new LeaseUplink();
            engine.RegisterUplink(craft);
            engine.Start();
            try
            {
                engine.SetAuthorityDelays(new[] { (Commander, Craft, OneWaySeconds) });
                Tick(engine, craft, 0.0);
                Send(engine, LeaseUplink.Arm);

                var lapsed = false;
                var nextRenewal = firstRenewalAt;
                // Stops short of the lapse that follows the last renewal, which is meant to happen.
                for (var ut = StepSeconds; ut < StopRenewingAt + OneWaySeconds; ut += StepSeconds)
                {
                    Tick(engine, craft, ut);
                    lapsed |= craft.LapseIfDue();
                    if (ut >= nextRenewal && ut <= StopRenewingAt)
                    {
                        Send(engine, LeaseUplink.Hold);
                        nextRenewal += RenewEverySeconds;
                    }
                }

                Assert.Equal(1, craft.ArmCount);
                Assert.Equal(lapses, lapsed);
                Assert.Equal(!lapses, craft.Armed);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static void Send(ChannelEngine engine, string command) =>
            engine.DispatchCommandAndWait(command, "x", Commander, _ => { }, TestBudgets.Op);

        private static void Tick(ChannelEngine engine, LeaseUplink craft, double ut)
        {
            craft.Ut = ut;
            engine.TickAndWait(ut, new KspSnapshot { Ut = ut, Values = new Dictionary<string, object?>() }, TestBudgets.Op);
        }

        /// <summary>A craft holding a <see cref="FlyByWireLease"/>, renewed only while armed as the game's actuator does it.</summary>
        private sealed class LeaseUplink : ISitrepUplink
        {
            public const string Arm = "lease.probe.arm";
            public const string Hold = "lease.probe.hold";

            private readonly FlyByWireLease _lease = new FlyByWireLease();

            public double Ut { get; set; }
            public bool Armed { get; private set; }
            public int ArmCount { get; private set; }

            public bool LapseIfDue()
            {
                if (!_lease.HasLapsed(Ut))
                {
                    return false;
                }
                _lease.Release();
                Armed = false;
                return true;
            }

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "fly-by-wire-lease-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>(),
                Commands = new List<CommandDeclaration>
                {
                    new CommandDeclaration { Command = Arm, Delay = DelayRole.Delayed, Subject = "lease.probe.state" },
                    new CommandDeclaration { Command = Hold, Delay = DelayRole.Delayed, Subject = "lease.probe.state" },
                },
            };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void Register(IUplinkHost host)
            {
                host.RegisterDynamicNamespace("lease.", new ChannelDeclaration
                {
                    Kind = SampleKind.Continuous,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    PerLensNode = true,
                    LensSiteForKey = key => key == "probe" ? "vessel:" + Craft : null,
                });
                host.AddCommandHandler<string, string>(Arm, _ =>
                {
                    ArmCount++;
                    Armed = true;
                    _lease.Renew(Ut);
                    return "armed";
                });
                host.AddCommandHandler<string, string>(Hold, _ =>
                {
                    if (Armed)
                    {
                        _lease.Renew(Ut);
                    }
                    return "held";
                });
            }
        }
    }
}
