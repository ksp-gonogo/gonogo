using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Maneuver;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class FlownBurnResultsTests
    {
        private readonly FlownBurnResults _results = new FlownBurnResults();

        private static readonly double[] Position = { 700000, 0, 1000 };
        private static readonly double[] Velocity = { 0, 2200, 0 };

        private static CoastState On(string body = "Kerbin", double x = 0, double vy = 0) =>
            new CoastState(body, new[] { Position[0] + x, Position[1], Position[2] }, new[] { Velocity[0], Velocity[1] + vy, Velocity[2] });

        private static ManeuverNode Burn(string id, double ut, double prograde, double? remaining = null, params OrbitPatch[] after) => new ManeuverNode
        {
            Id = id, Ut = ut, DvPrograde = prograde, DvTotal = prograde, DvRemaining = remaining, Patches = after.ToList(),
        };

        private static readonly OrbitPatch AfterFirst = new OrbitPatch { ReferenceBody = "Kerbin", Sma = 900000 };
        private static readonly OrbitPatch AfterSecond = new OrbitPatch { ReferenceBody = "Kerbin", Sma = 1200000 };

        private void Fly(double ut = 100) =>
            _results.Note("ship", ut, _ => On(), new[] { Burn("a", 500, 80, 79.5, AfterFirst), Burn("b", 900, 60, null, AfterSecond) });

        private static List<ManeuverNode> Saved(double secondDv = 60) => new List<ManeuverNode> { Burn("a", 500, 80), Burn("b", 900, secondDv) };

        [Fact]
        public void APlanOnTheOrbitItWasFlownOnKeepsTheOrbitAfterEachBurn()
        {
            Fly();
            var plan = Saved();

            _results.Restore("ship", 200, _ => On(), plan);

            Assert.Equal(AfterFirst.Sma, Assert.Single(plan[0].Patches!).Sma);
            Assert.Equal(AfterSecond.Sma, Assert.Single(plan[1].Patches!).Sma);
            Assert.Equal(79.5, plan[0].DvRemaining);
            Assert.Null(plan[1].DvRemaining);
        }

        [Fact]
        public void TheOrbitIsComparedAtTheFirstBurn()
        {
            Fly();
            var asked = new List<double>();

            _results.Restore("ship", 200, ut => { asked.Add(ut); return On(); }, Saved());

            Assert.Equal(new[] { 500.0 }, asked);
        }

        public static TheoryData<string, double, double> OtherOrbits => new TheoryData<string, double, double>
        {
            { "Mun", 0, 0 }, { "Kerbin", 50, 0 }, { "Kerbin", 0, 0.1 },
        };

        [Theory]
        [MemberData(nameof(OtherOrbits))]
        public void OnAnotherOrbitNoBurnHasOne(string body, double x, double vy)
        {
            Fly();
            var plan = Saved();

            _results.Restore("ship", 200, _ => On(body, x, vy), plan);

            Assert.All(plan, burn => Assert.Empty(burn.Patches!));
            Assert.All(plan, burn => Assert.Null(burn.DvRemaining));
        }

        [Fact]
        public void ABurnThatChangedTakesItsOrbitAndEveryLaterOneWithIt()
        {
            Fly();
            var changedSecond = Saved(secondDv: 61);
            _results.Restore("ship", 200, _ => On(), changedSecond);
            Assert.Single(changedSecond[0].Patches!);
            Assert.Empty(changedSecond[1].Patches!);

            var withoutFirst = new List<ManeuverNode> { Burn("b", 900, 60) };
            _results.Restore("ship", 200, _ => On(), withoutFirst);
            Assert.Empty(withoutFirst[0].Patches!);
        }

        [Fact]
        public void ACraftNeverFlownHasNone()
        {
            Fly();
            var plan = Saved();

            _results.Restore("other", 200, _ => On(), plan);

            Assert.All(plan, burn => Assert.Empty(burn.Patches!));
        }

        [Fact]
        public void ResultsFromLaterThanNowAreDropped()
        {
            Fly();
            var plan = Saved();

            _results.Restore("ship", 90, _ => On(), plan);
            _results.Restore("ship", 200, _ => On(), plan);

            Assert.All(plan, burn => Assert.Empty(burn.Patches!));
        }

        [Fact]
        public void AnOrbitThatCannotBeReadRestoresNothing()
        {
            Fly();
            var plan = Saved();

            _results.Restore("ship", 200, _ => null, plan);

            Assert.All(plan, burn => Assert.Empty(burn.Patches!));
        }
    }
}
