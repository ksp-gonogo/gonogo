using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class VesselPartsHoldTests
    {
        private const string OneCraft = "11111111-2222-3333-4444-555555555555";
        private const string AnotherCraft = "66666666-7777-8888-9999-000000000000";

        private static KspSnapshot Craft(double temp, double charge, double flow = -0.05, string state = "off", string id = OneCraft, double ut = 0.0) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?>
            {
                ["vessel"] = new Dictionary<string, object?>
                {
                    ["identity"] = new Dictionary<string, object?> { ["id"] = id },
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

        private static KspSnapshot Posed(double shift, double ring = 1.25, double pivot = 0.5)
        {
            var craft = Craft(290, 150);
            var vessel = (Dictionary<string, object?>)craft.Values["vessel"]!;
            var part = (Dictionary<string, object?>)((List<object?>)vessel["topology"]!)[0]!;
            part["shape"] = "launchClamp1";
            part["shapePoses"] = new List<object?>
            {
                new Dictionary<string, object?>
                {
                    ["mesh"] = "tower",
                    ["shown"] = true,
                    ["transform"] = new double[] { 1, 0, 0, 0, 0, 1, 0, -3.2 + shift, 0, 0, 1, 0 },
                },
            };
            part["fairing"] = new Dictionary<string, object?>
            {
                ["pivot"] = new double[] { 0, pivot, 0 },
                ["axis"] = new double[] { 0, 1, 0 },
                ["rings"] = new double[] { 0, ring, 2, 0.4 },
            };
            return craft;
        }

        [Fact]
        public void ACraftAtRestWithAMovedMeshAndAFairingIsSentOnce()
        {
            var ticks = new List<KspSnapshot>();
            for (var i = 0; i < 60; i++)
            {
                ticks.Add(Posed(i % 2 == 0 ? 0 : 1e-4, 1.25, 0.5 + 1e-6 * (i % 3)));
            }

            Assert.Equal(1, Sends(ticks));
        }

        [Theory]
        [InlineData(0.01, 1.25, 0.5)]
        [InlineData(0.0, 1.3, 0.5)]
        [InlineData(0.0, 1.25, 0.51)]
        public void AMeshThatMovesOrAFairingThatChangesIsSentAtOnce(double shift, double ring, double pivot)
        {
            Assert.Equal(2, Sends(new[] { Posed(0), Posed(shift, ring, pivot) }));
        }

        [Fact]
        public void AMeshGoingBackToItsRestPlaceIsSent()
        {
            var back = Posed(0);
            var vessel = (Dictionary<string, object?>)back.Values["vessel"]!;
            ((Dictionary<string, object?>)((List<object?>)vessel["topology"]!)[0]!)["shapePoses"] = null;

            Assert.Equal(2, Sends(new[] { Posed(0), back }));
        }

        [Fact]
        public void ACraftGoneIsSentAndNotHeld()
        {
            var hold = new VesselPartsHold();
            Assert.NotNull(hold.BuildWire(Craft(290, 150)));
            Assert.Null(hold.BuildWire(null));
        }

        [Fact]
        public void TwoCraftReadInTurnEachKeepTheirOwnPayload()
        {
            var hold = new VesselPartsHold();
            var one = hold.BuildWire(Craft(290, 150));
            var another = hold.BuildWire(Craft(400, 20, id: AnotherCraft));

            Assert.NotSame(one, another);
            for (var i = 0; i < 5; i++)
            {
                Assert.Same(one, hold.BuildWire(Craft(290.1, 150, ut: i)));
                Assert.Same(another, hold.BuildWire(Craft(400.1, 20, id: AnotherCraft, ut: i)));
            }
        }

        [Fact]
        public void ATurnThatDidNotReadThePartsLeavesTheLastPayloadHeld()
        {
            var hold = new VesselPartsHold();
            var before = FirstPart(hold.BuildWire(Craft(290, 150)));

            var unread = Craft(290, 150, ut: 2);
            ((Dictionary<string, object?>)unread.Values["vessel"]!).Remove("topology");
            Assert.Null(hold.BuildWire(unread));

            Assert.Same(before["resources"], FirstPart(hold.BuildWire(Craft(300, 150, ut: 30)))["resources"]);
        }

        [Fact]
        public void ACraftNotReadForLongerThanTheHoldKeepsIsLetGo()
        {
            var hold = new VesselPartsHold();
            var one = hold.BuildWire(Craft(290, 150));
            hold.BuildWire(Craft(400, 20, id: AnotherCraft, ut: VesselPartsHold.ForgetAfterUt + 1));

            Assert.NotSame(one, hold.BuildWire(Craft(290, 150, ut: VesselPartsHold.ForgetAfterUt + 2)));
        }

        [Fact]
        public void ANewPayloadSharesWhatDidNotChangeWithTheOneBefore()
        {
            var hold = new VesselPartsHold();
            var before = FirstPart(hold.BuildWire(Craft(290, 150)));
            var after = FirstPart(hold.BuildWire(Craft(300, 150)));

            Assert.NotSame(before, after);
            Assert.Equal(290.0, before["currentTemp"]);
            Assert.Equal(300.0, after["currentTemp"]);
            Assert.Same(before["position"], after["position"]);
            Assert.Same(before["resources"], after["resources"]);
        }

        [Fact]
        public void AChangeTooSmallToSendAloneIsStillGivenExactlyWithOneThatIsSent()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Craft(290, 150));
            var after = FirstPart(hold.BuildWire(Craft(300, 150.001)));

            var resources = (IDictionary<string, object?>)after["resources"]!;
            Assert.Contains(resources.Values, r => Equals(((IDictionary<string, object?>)r!)["amount"], 150.001));
        }

        private static IDictionary<string, object?> FirstPart(object? wire) =>
            (IDictionary<string, object?>)((IList<object?>)((IDictionary<string, object?>)wire!)["parts"]!)[0]!;
    }
}
