using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class FlownStageFiguresTests
    {
        private const uint Tank = 11;
        private const uint Engine = 12;
        private const uint Pod = 13;

        private readonly FlownStageFigures _figures = new FlownStageFigures();

        private static StagingFacts Craft(Action<StagingFacts>? change = null)
        {
            var facts = new StagingFacts { CurrentStage = 1, InAir = false, Body = "Kerbin" };
            facts.Parts[Tank] = 1;
            facts.Parts[Engine] = 1;
            facts.Parts[Pod] = 0;
            facts.Engines.Add(new StagingEngine(Engine, true, 100, true));
            facts.Tanks.Add(new StagingTank(Tank, "LiquidFuel", 90, 180, true));
            facts.Tanks.Add(new StagingTank(Tank, "Oxidizer", 110, 220, true));
            facts.Tanks.Add(new StagingTank(Pod, "ElectricCharge", 50, 50, true));
            change?.Invoke(facts);
            return facts;
        }

        private static StagingTank With(StagingTank tank, double amount) => new StagingTank(tank.Part, tank.Resource, amount, tank.Max, tank.Flows);

        private static StageSimulation Simulated()
        {
            var stage = new Dictionary<string, object?>
            {
                ["stage"] = 1,
                ["dvVac"] = 1500.0,
                ["twrVac"] = 1.8,
                ["twrAsl"] = 1.4,
                ["twrActual"] = 1.8,
                ["dvAsl"] = 1200.0,
                ["thrustVac"] = 60.0,
                ["thrustAsl"] = 48.0,
                ["resources"] = new Dictionary<string, object?>(),
            };
            return new StageSimulation(
                new Dictionary<string, object?> { ["stages"] = new List<object?> { stage }, ["summary"] = new Dictionary<string, object?> { ["totalDvVac"] = 1500.0, ["totalDvAsl"] = 1200.0 } },
                new[] { "LiquidFuel", "Oxidizer" },
                new Dictionary<int, IReadOnlyList<uint>> { [1] = new[] { Tank, Engine, Pod } });
        }

        private static StageSimulation? NotAsked() => throw new InvalidOperationException("the simulation answers for the flown craft alone");

        private void Fly(double ut = 100) => _figures.Read("ship", true, ut, () => Craft(), Simulated);

        private IDictionary<string, object?>? Later(Action<StagingFacts>? change = null, double ut = 130) =>
            _figures.Read("ship", false, ut, () => Craft(change), NotAsked);

        private static IDictionary<string, object?> StageOf(IDictionary<string, object?>? figures)
        {
            Assert.NotNull(figures);
            return Assert.IsAssignableFrom<IDictionary<string, object?>>(Assert.Single((IEnumerable<object?>)figures!["stages"]!));
        }

        [Fact]
        public void AFlownCraftReadsItsSimulation()
        {
            var figures = _figures.Read("ship", true, 100, () => Craft(), Simulated);

            Assert.Equal(1500.0, StageOf(figures)["dvVac"]);
        }

        [Fact]
        public void ACraftLeftAsItWasFlownKeepsItsFigures()
        {
            Fly();

            Assert.Equal(1500.0, StageOf(Later())["dvVac"]);
            Assert.Equal(1.8, StageOf(Later())["twrVac"]);
        }

        [Fact]
        public void ACraftNeverFlownHasNoFigures()
        {
            _figures.Read("other", true, 100, () => Craft(), Simulated);

            Assert.Null(Later());
        }

        public static TheoryData<string> Changes => new TheoryData<string>
        {
            "propellant used", "a part gone", "a part added", "a part moved to another stage", "a stage fired",
            "an engine shut down", "a thrust limiter moved", "an engine left out of the sum", "a tank locked", "in the air",
        };

        private static readonly Dictionary<string, Action<StagingFacts>> Change = new Dictionary<string, Action<StagingFacts>>
        {
            ["propellant used"] = f => f.Tanks[0] = With(f.Tanks[0], 89.9),
            ["a part gone"] = f => f.Parts.Remove(Pod),
            ["a part added"] = f => f.Parts[99] = 0,
            ["a part moved to another stage"] = f => f.Parts[Tank] = 0,
            ["a stage fired"] = f => f.CurrentStage = 0,
            ["an engine shut down"] = f => f.Engines[0] = new StagingEngine(Engine, false, 100, true),
            ["a thrust limiter moved"] = f => f.Engines[0] = new StagingEngine(Engine, true, 60, true),
            ["an engine left out of the sum"] = f => f.Engines[0] = new StagingEngine(Engine, true, 100, false),
            ["a tank locked"] = f => f.Tanks[1] = new StagingTank(Tank, "Oxidizer", 110, 220, false),
            ["in the air"] = f => f.InAir = true,
        };

        [Theory]
        [MemberData(nameof(Changes))]
        public void AChangeToWhatTheFiguresFollowFromDropsThem(string change)
        {
            Fly();

            Assert.Null(Later(Change[change]));
        }

        [Fact]
        public void FiguresOnceDroppedDoNotComeBack()
        {
            Fly();
            Later(Change["propellant used"]);

            Assert.Null(Later(ut: 160));
        }

        [Fact]
        public void AResourceNoEngineBurnsIsReadAsItIsNow()
        {
            Fly();

            var resources = (IDictionary<string, object?>)StageOf(Later(f => f.Tanks[2] = With(f.Tanks[2], 12)))["resources"]!;

            Assert.Equal(12.0, ((IDictionary<string, object?>)resources["ElectricCharge"]!)["current"]);
            Assert.Equal(90.0, ((IDictionary<string, object?>)resources["LiquidFuel"]!)["current"]);
            Assert.Equal(180.0, ((IDictionary<string, object?>)resources["LiquidFuel"]!)["max"]);
        }

        /// <summary>Thrust to weight is counted against the gravity of the body the craft is at, and a sea-level figure against its air.</summary>
        [Fact]
        public void AtAnotherBodyTheThrustToWeightAndSeaLevelFiguresAreUnknown()
        {
            Fly();

            var figures = Later(f => f.Body = "Mun");
            var stage = StageOf(figures);
            var summary = Assert.IsAssignableFrom<IDictionary<string, object?>>(figures!["summary"]);

            Assert.Equal(1500.0, stage["dvVac"]);
            Assert.Equal(60.0, stage["thrustVac"]);
            Assert.Equal(1500.0, summary["totalDvVac"]);
            Assert.Null(stage["dvAsl"]);
            Assert.Null(stage["thrustAsl"]);
            Assert.Null(summary["totalDvAsl"]);
            Assert.Null(stage["twrVac"]);
            Assert.Null(stage["twrAsl"]);
            Assert.Null(stage["twrActual"]);
        }

        /// <summary>The game has no figures in the first frames after a switch, and the craft is the one it was.</summary>
        [Fact]
        public void AnUnfinishedSimulationOfAnUnchangedCraftReadsItsLastFigures()
        {
            Fly();

            Assert.Equal(1500.0, StageOf(_figures.Read("ship", true, 101, () => Craft(), () => null))["dvVac"]);
        }

        [Fact]
        public void AnUnfinishedSimulationAfterAStageFiredReadsNothing()
        {
            Fly();

            Assert.Null(_figures.Read("ship", true, 101, () => Craft(Change["a stage fired"]), () => null));
        }

        [Fact]
        public void ACraftWhosePartsCannotBeReadHasNoFiguresUntilTheyCan()
        {
            Fly();

            Assert.Null(_figures.Read("ship", false, 130, () => null, NotAsked));
            Assert.NotNull(Later(ut: 160));
        }

        /// <summary>A quickload to before the figures were read: they describe a flight that has not happened.</summary>
        [Fact]
        public void FiguresReadAfterTheInstantALoadWentBackToAreDropped()
        {
            Fly();
            _figures.DropReadAfter(90);

            Assert.Null(Later(ut: 90));
            Assert.Null(Later(ut: 200));
        }

        [Fact]
        public void AnotherGameLoadedDropsEveryFigure()
        {
            Fly();
            _figures.DropReadAfter(double.NegativeInfinity);

            Assert.Null(Later());
        }

        /// <summary>A switch to a distant craft can put the clock back a few seconds.</summary>
        [Fact]
        public void AClockPutBackAFewSecondsLeavesTheFiguresReadBefore()
        {
            for (var ut = 0.0; ut <= 100.0; ut += 1.0)
            {
                Fly(ut);
            }
            _figures.DropReadAfter(97);

            Assert.Equal(1500.0, StageOf(Later(ut: 97))["dvVac"]);
        }

        [Fact]
        public void AReadingFromBeforeTheClockWentBackIsHeldToWhatTheCraftIsNow()
        {
            for (var ut = 0.0; ut <= 100.0; ut += 1.0)
            {
                Fly(ut);
            }
            _figures.DropReadAfter(97);

            Assert.Null(Later(Change["propellant used"], 97));
        }

        [Fact]
        public void FiguresAreNotGivenForAnInstantBeforeTheyWereRead()
        {
            Fly();

            Assert.Null(Later(ut: 90));
        }

        [Fact]
        public void TheFiguresHandedOutAreNotTheOnesHeld()
        {
            Fly();
            StageOf(Later(f => f.Body = "Mun"));

            Assert.Equal(1.8, StageOf(Later())["twrVac"]);
        }
    }
}
