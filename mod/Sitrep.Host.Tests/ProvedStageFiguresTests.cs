using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The first figures of a craft never flown were also true at each earlier reading of it,
    /// back to the last change in anything they follow from.
    /// </summary>
    public class ProvedStageFiguresTests
    {
        private const uint Tank = 11;
        private const uint Engine = 12;
        private const uint Pod = 13;

        private readonly FlownStageFigures _figures = new FlownStageFigures();

        private sealed class Reading
        {
            public StagingFacts Facts { get; } = new StagingFacts { CurrentStage = 1, InAir = false, Body = "Kerbin" };
            public StagingProof Proof { get; } = new StagingProof();
        }

        private static Reading Craft(Action<Reading>? change = null)
        {
            var craft = new Reading();
            craft.Facts.Parts[Tank] = 1;
            craft.Facts.Parts[Engine] = 1;
            craft.Facts.Parts[Pod] = 0;
            craft.Facts.Engines.Add(new StagingEngine(Engine, true, 100, true));
            craft.Facts.Tanks.Add(new StagingTank(Tank, "LiquidFuel", 90, 180, true));
            craft.Facts.Tanks.Add(new StagingTank(Tank, "Oxidizer", 110, 220, true));
            craft.Facts.Tanks.Add(new StagingTank(Pod, "ElectricCharge", 50, 50, true));
            craft.Proof.Masses[Tank] = 1.5;
            craft.Proof.Masses[Engine] = 0.5;
            craft.Proof.Masses[Pod] = 0.8;
            craft.Proof.Settings["11 priority"] = "0";
            change?.Invoke(craft);
            return craft;
        }

        private static StageSimulation Simulated() => new StageSimulation(
            new Dictionary<string, object?>
            {
                ["stages"] = new List<object?>
                {
                    new Dictionary<string, object?>
                    {
                        ["stage"] = 1,
                        ["dvVac"] = 1500.0,
                        ["dvActual"] = 1400.0,
                        ["thrustActual"] = 55.0,
                        ["twrActual"] = 1.7,
                        ["burnTime"] = 40.0,
                        ["resources"] = new Dictionary<string, object?>(),
                    },
                },
                ["summary"] = new Dictionary<string, object?> { ["totalDvVac"] = 1500.0, ["totalDvActual"] = 1400.0, ["totalBurnTime"] = 40.0 },
            },
            new[] { "LiquidFuel", "Oxidizer" },
            new Dictionary<int, IReadOnlyList<uint>> { [1] = new[] { Tank, Engine, Pod } });

        private static StageSimulation? NotAsked() => throw new InvalidOperationException("the simulation answers for the flown craft alone");

        private void OnRails(double ut, Action<Reading>? change = null)
        {
            var craft = Craft(change);
            _figures.Read("ship", false, ut, () => craft.Facts, NotAsked, () => craft.Proof);
        }

        private void Flown(double ut, Action<Reading>? change = null, bool finished = true)
        {
            var craft = Craft(change);
            _figures.Read("ship", true, ut, () => craft.Facts, () => finished ? Simulated() : null, () => craft.Proof);
        }

        private double[] ProvedAt() => _figures.TakeProved().Select(p => p.Ut).ToArray();

        private static IDictionary<string, object?> StageOf(ProvedFigures proved) =>
            Assert.IsAssignableFrom<IDictionary<string, object?>>(Assert.Single((IEnumerable<object?>)proved.Figures["stages"]!));

        [Fact]
        public void TheFirstFiguresHoldAtEveryReadingOfAnUnchangedCraft()
        {
            OnRails(100);
            OnRails(130);
            OnRails(160);
            Flown(170);

            var proved = _figures.TakeProved();

            Assert.Equal(new[] { 100.0, 130.0, 160.0 }, proved.Select(p => p.Ut));
            Assert.All(proved, p => Assert.Equal("ship", p.VesselId));
            Assert.All(proved, p => Assert.Equal(1500.0, StageOf(p)["dvVac"]));
        }

        [Fact]
        public void TheyAreHandedOverOnce()
        {
            OnRails(100);
            Flown(110);
            _figures.TakeProved();
            Flown(111);

            Assert.Empty(_figures.TakeProved());
        }

        [Fact]
        public void WithNoEarlierReadingNothingIsProved()
        {
            Flown(170);

            Assert.Empty(_figures.TakeProved());
        }

        private static readonly Dictionary<string, Action<Reading>> Change = new Dictionary<string, Action<Reading>>
        {
            ["propellant used"] = c => c.Facts.Tanks[0] = new StagingTank(Tank, "LiquidFuel", 90.1, 180, true),
            ["a tank locked"] = c => c.Facts.Tanks[1] = new StagingTank(Tank, "Oxidizer", 110, 220, false),
            ["a part gone"] = c => c.Facts.Parts[99] = 0,
            ["a part moved to another stage"] = c => c.Facts.Parts[Tank] = 0,
            ["a stage fired"] = c => c.Facts.CurrentStage = 2,
            ["an engine shut down"] = c => c.Facts.Engines[0] = new StagingEngine(Engine, false, 100, true),
            ["a thrust limiter moved"] = c => c.Facts.Engines[0] = new StagingEngine(Engine, true, 60, true),
            ["an engine left out of the sum"] = c => c.Facts.Engines[0] = new StagingEngine(Engine, true, 100, false),
            ["in the air"] = c => c.Facts.InAir = true,
            ["at another body"] = c => c.Facts.Body = "Mun",
            ["a part of another mass"] = c => c.Proof.Masses[Pod] = 0.9,
            ["a part's setting changed"] = c => c.Proof.Settings["11 priority"] = "5",
            ["a part's setting not saved"] = c => c.Proof.Settings.Clear(),
        };

        public static TheoryData<string> Changes => new TheoryData<string>(Change.Keys);

        [Theory]
        [MemberData(nameof(Changes))]
        public void NothingIsProvedBeforeAChange(string change)
        {
            OnRails(100);
            OnRails(130, Change[change]);
            OnRails(160);
            OnRails(190);
            Flown(200);

            Assert.Equal(new[] { 160.0, 190.0 }, ProvedAt());
        }

        [Theory]
        [MemberData(nameof(Changes))]
        public void NothingIsProvedOfACraftChangedByTheLoad(string change)
        {
            OnRails(100);
            OnRails(130);
            Flown(140, Change[change]);

            Assert.Empty(ProvedAt());
        }

        [Fact]
        public void AReadingThatCouldNotBeMadeEndsTheRun()
        {
            OnRails(100);
            _figures.Read("ship", false, 130, () => null, NotAsked, () => new StagingProof());
            OnRails(160);
            Flown(170);

            Assert.Equal(new[] { 160.0 }, ProvedAt());
        }

        /// <summary>How long a stage lasts follows the throttle while its engines run.</summary>
        [Fact]
        public void ACraftThatIsBurningProvesNothing()
        {
            OnRails(100);
            Flown(110, c => c.Proof.Burning = true);

            Assert.Empty(ProvedAt());
        }

        /// <summary>What an engine gives and burns in the air follows the pressure around it, which no earlier reading holds.</summary>
        [Fact]
        public void InTheAirTheFiguresForThePressureThereAreUnknown()
        {
            OnRails(100, c => c.Facts.InAir = true);
            Flown(110, c => c.Facts.InAir = true);

            var proved = Assert.Single(_figures.TakeProved());

            Assert.Equal(1500.0, StageOf(proved)["dvVac"]);
            Assert.Null(StageOf(proved)["dvActual"]);
            Assert.Null(StageOf(proved)["thrustActual"]);
            Assert.Null(StageOf(proved)["twrActual"]);
            Assert.Null(StageOf(proved)["burnTime"]);
            Assert.Null(((IDictionary<string, object?>)proved.Figures["summary"]!)["totalDvActual"]);
            Assert.Null(((IDictionary<string, object?>)proved.Figures["summary"]!)["totalBurnTime"]);
        }

        [Fact]
        public void AStagesResourcesAreThoseOfEachReading()
        {
            OnRails(100, c => c.Facts.Tanks[2] = new StagingTank(Pod, "ElectricCharge", 12, 50, true));
            OnRails(130, c => c.Facts.Tanks[2] = new StagingTank(Pod, "ElectricCharge", 20, 50, true));
            Flown(140);

            var charge = _figures.TakeProved()
                .Select(p => (IDictionary<string, object?>)((IDictionary<string, object?>)StageOf(p)["resources"]!)["ElectricCharge"]!)
                .Select(row => row["current"]);

            Assert.Equal(new object?[] { 12.0, 20.0 }, charge);
        }

        /// <summary>The game takes a second or two over the first figures after a switch.</summary>
        [Fact]
        public void TheyHoldWhileTheGameWasStillWorkingThemOut()
        {
            OnRails(100);
            Flown(110, finished: false);
            Flown(111, finished: false);
            Flown(112);

            Assert.Equal(new[] { 100.0, 110.0, 111.0 }, ProvedAt());
        }

        [Fact]
        public void ALoadDropsTheReadingsAfterTheInstantItWentBackTo()
        {
            OnRails(100);
            OnRails(130);
            _figures.DropReadAfter(110);
            Flown(115);

            Assert.Equal(new[] { 100.0 }, ProvedAt());
        }

        [Fact]
        public void AnotherGameLoadedDropsEveryReading()
        {
            OnRails(100);
            _figures.DropReadAfter(double.NegativeInfinity);
            Flown(110);

            Assert.Empty(ProvedAt());
        }

        [Fact]
        public void ALoadDropsWhatWasProvedAndNotYetHandedOver()
        {
            OnRails(100);
            Flown(110);
            _figures.DropReadAfter(double.NegativeInfinity);

            Assert.Empty(ProvedAt());
        }

        /// <summary>A craft flown nearby is read every two seconds, and an hour of that would be a thousand copies of one craft.</summary>
        [Fact]
        public void ReadingsCloseTogetherAreThinnedAndTheRunKeepsItsStart()
        {
            OnRails(98, Change["a tank locked"]);
            for (var ut = 100.0; ut <= 200.0; ut += 2.0)
            {
                OnRails(ut);
            }
            Flown(202);

            var at = ProvedAt();

            Assert.Equal(100.0, at.First());
            Assert.Equal(200.0, at.Last());
            Assert.InRange(at.Length, 4, 6);
        }

        /// <summary>A long signal delay reaches back over more readings than are kept, so they are spread over all of it.</summary>
        [Fact]
        public void MoreReadingsThanAreKeptStillReachBackToTheFirst()
        {
            for (var i = 0; i < 1000; i++)
            {
                OnRails(100 + 30.0 * i);
            }
            Flown(100 + 30.0 * 1000);

            var at = ProvedAt();

            Assert.Equal(100.0, at.First());
            Assert.Equal(100 + 30.0 * 999, at.Last());
            Assert.InRange(at.Length, 100, 200);
        }

        [Fact]
        public void ACraftThatStillHasTheFiguresItWasFlownWithNeedsNoProof()
        {
            Flown(100);
            OnRails(130);
            Flown(140);

            Assert.Empty(ProvedAt());
        }
    }
}
