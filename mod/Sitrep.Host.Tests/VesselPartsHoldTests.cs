using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class VesselPartsHoldTests
    {
        private static KspSnapshot Craft(double temp, double charge, double flow = -0.05, string state = "off") => new KspSnapshot
        {
            Ut = 0.0,
            Values = new Dictionary<string, object?>
            {
                ["vessel"] = new Dictionary<string, object?>
                {
                    ["identity"] = new Dictionary<string, object?> { ["id"] = "11111111-2222-3333-4444-555555555555" },
                    ["topology"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["id"] = "1",
                            ["currentTemp"] = temp,
                            ["skinTemp"] = temp + 2,
                            ["resources"] = new Dictionary<string, object?>
                            {
                                ["ElectricCharge"] = new Dictionary<string, object?>
                                {
                                    ["amount"] = charge,
                                    ["maxAmount"] = 200.0,
                                    ["flow"] = flow,
                                },
                            },
                            ["moduleStates"] = new List<object?>
                            {
                                new Dictionary<string, object?> { ["type"] = "light", ["state"] = state },
                            },
                        },
                    },
                },
            },
        };

        private static int Sends(IEnumerable<KspSnapshot> ticks)
        {
            var hold = new VesselPartsHold();
            object? last = null;
            var sends = 0;
            foreach (var tick in ticks)
            {
                var wire = hold.BuildWire(tick);
                if (!ReferenceEquals(wire, last)) sends++;
                last = wire;
            }

            return sends;
        }

        [Fact]
        public void ACraftAtRestWhoseReadingsOnlyJitterIsSentOnce()
        {
            var ticks = new List<KspSnapshot>();
            for (var i = 0; i < 60; i++)
            {
                ticks.Add(Craft(290 + 0.2 * Math.Sin(i), 150 + 1e-5 * i, -0.05 - 1e-6 * i));
            }

            Assert.Equal(1, Sends(ticks));
        }

        [Fact]
        public void ASlowDriftIsSentEachTimeItAddsUpToTheResolution()
        {
            var ticks = new List<KspSnapshot>();
            for (var i = 0; i <= 100; i++)
            {
                ticks.Add(Craft(290 + 0.0301 * i, 150));
            }

            Assert.Equal(3, Sends(ticks));
        }

        [Theory]
        [InlineData(291.5, 150.0, -0.05, "off")]
        [InlineData(290.0, 150.03, -0.05, "off")]
        [InlineData(290.0, 150.0, -0.06, "off")]
        [InlineData(290.0, 150.0, 0.0, "off")]
        [InlineData(290.0, 150.0, -0.05, "on")]
        public void ARealChangeIsSentAtOnce(double temp, double charge, double flow, string state)
        {
            Assert.Equal(2, Sends(new[] { Craft(290, 150), Craft(temp, charge, flow, state) }));
        }

        [Theory]
        [InlineData(0.005, 0.0)]
        [InlineData(199.995, 200.0)]
        public void ATankReachingEmptyOrFullIsSent(double before, double after)
        {
            Assert.Equal(2, Sends(new[] { Craft(290, before), Craft(290, after) }));
        }

        [Fact]
        public void ACraftGoneIsSentAndNotHeld()
        {
            var hold = new VesselPartsHold();
            Assert.NotNull(hold.BuildWire(Craft(290, 150)));
            Assert.Null(hold.BuildWire(null));
        }
    }
}
