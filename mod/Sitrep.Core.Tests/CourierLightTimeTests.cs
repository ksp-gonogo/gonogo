using System;
using System.Collections.Generic;
using Xunit;

using CommandResponse = Sitrep.Contract.CommandResponse<object?>;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// A command on the live path runs no earlier than its light can reach where
    /// the craft really is, and its answer leaves from there.
    /// </summary>
    public class CourierLightTimeTests
    {
        private sealed class Rig
        {
            public readonly ManualClock Clock = new ManualClock();
            public readonly List<double> Ran = new List<double>();
            public readonly List<CommandResponse> Answers = new List<CommandResponse>();
            public readonly Courier Courier;
            public Func<double, double?> Delay = ut => 10.0 + (0.5 * ut);
            public double Factor = 1.0;

            public Rig()
            {
                Courier = New();
            }

            public Courier New()
            {
                var network = new StubNetwork();
                network.SetDelay("KSC", "vessel", 10);
                var courier = new Courier(Clock, network);
                courier.SetCommandHandler((_, _, _, _, _) => { Ran.Add(Clock.Now()); return null; });
                courier.SetLightTime((_, _, _) => Delay(Clock.Now()), () => Factor);
                return courier;
            }

            public void RunTo(double end)
            {
                for (var ut = Clock.Now() + 0.1; ut <= end + 1e-9; ut += 0.1)
                {
                    Clock.AdvanceTo(ut);
                }
            }
        }

        [Fact]
        public void ACommandToARecedingCraftRunsWhenItsLightCatchesItUpAndIsAnsweredFromThere()
        {
            var rig = new Rig();
            rig.Courier.DispatchCommand("vessel", "r1", "throttle", null, "KSC", rig.Answers.Add);

            rig.RunTo(19.0);
            Assert.Empty(rig.Ran);
            rig.RunTo(39.9);
            Assert.InRange(Assert.Single(rig.Ran), 20.0 - 1e-3, 20.2);
            Assert.Empty(rig.Answers);
            rig.RunTo(41.0);
            Assert.Single(rig.Answers);
        }

        [Fact]
        public void CommandsToARecedingCraftRunInTheOrderTheyWereSent()
        {
            var rig = new Rig();
            var order = new List<string>();
            rig.Courier.SetCommandHandler((command, _, _, _, _) => { order.Add(command); return null; });
            for (var i = 0; i < 5; i++)
            {
                rig.Courier.DispatchCommand("vessel", "r" + i, "c" + i, null, "KSC", rig.Answers.Add, uplinkDelaySeconds: rig.Delay(rig.Clock.Now()));
                rig.RunTo(rig.Clock.Now() + 0.3);
            }
            rig.RunTo(60.0);

            Assert.Equal(new[] { "c0", "c1", "c2", "c3", "c4" }, order);
        }

        [Fact]
        public void ALightSlowedInTheSettingsLeavesACommandAlreadySentAsItWas()
        {
            var rig = new Rig();
            rig.Delay = _ => 10.0 * rig.Factor;
            rig.Courier.DispatchCommand("vessel", "r1", "throttle", null, "KSC", rig.Answers.Add);
            rig.RunTo(4.0);
            rig.Factor = 3.0;
            rig.RunTo(60.0);

            Assert.InRange(Assert.Single(rig.Ran), 10.0, 10.1);
        }

        [Fact]
        public void ACommandALoadPutBackStillRunsWhenItsLightCatchesTheCraftUp()
        {
            var rig = new Rig { Factor = 0.25 };
            rig.Courier.DispatchCommand("vessel", "r1", "throttle", null, "KSC", rig.Answers.Add);
            rig.RunTo(3.0);
            var saved = rig.Courier.SnapshotCommands();
            rig.Clock.Reset(rig.Clock.Now());
            rig.Factor = 1.0;
            rig.New().RestoreCommands(saved, _ => rig.Answers.Add);
            rig.Factor = 0.25;

            rig.RunTo(60.0);

            Assert.InRange(Assert.Single(rig.Ran), 20.0 - 1e-3, 20.2);
        }

        [Fact]
        public void ACommandWhoseDelayIsNotKnownAsItArrivesRunsAtTheTimeItWasSentFor()
        {
            var rig = new Rig { Delay = _ => null };
            rig.Courier.DispatchCommand("vessel", "r1", "throttle", null, "KSC", rig.Answers.Add);
            rig.RunTo(15.0);

            Assert.InRange(Assert.Single(rig.Ran), 10.0, 10.1);
        }
    }
}
