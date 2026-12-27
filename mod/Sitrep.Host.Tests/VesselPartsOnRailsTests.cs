using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The part tree of a craft on rails, which the game holds only as it was saved: what a
    /// save has no value for stays as last read while the craft was loaded.
    /// </summary>
    public class VesselPartsOnRailsTests
    {
        private const string CraftA = "11111111-2222-3333-4444-555555555555";
        private const string CraftB = "66666666-7777-8888-9999-000000000000";

        private static Dictionary<string, object?> Row(double amount, double max, double? flow = null, double? nominal = null, bool unrated = false)
        {
            var row = new Dictionary<string, object?> { ["amount"] = amount, ["maxAmount"] = max };
            if (flow != null) row["flow"] = flow;
            if (nominal != null) row["nominalFlow"] = nominal;
            if (unrated) row["unratedProcess"] = true;
            return row;
        }

        private static Dictionary<string, object?> State(string type, string state) =>
            new Dictionary<string, object?> { ["type"] = type, ["state"] = state };

        private static Dictionary<string, object?> Part(string id, Dictionary<string, object?> resources, params Dictionary<string, object?>[] states) =>
            new Dictionary<string, object?>
            {
                ["id"] = id,
                ["resources"] = resources,
                ["moduleStates"] = states.Cast<object?>().ToList(),
            };

        private static KspSnapshot Craft(double ut, bool saved, string id, params Dictionary<string, object?>[] parts)
        {
            var vessel = new Dictionary<string, object?>
            {
                ["identity"] = new Dictionary<string, object?> { ["id"] = id },
                ["topology"] = parts.Cast<object?>().ToList(),
            };
            if (saved)
            {
                vessel[VesselPartsHold.FromSaveKey] = true;
            }
            return new KspSnapshot { Ut = ut, Values = new Dictionary<string, object?> { ["vessel"] = vessel } };
        }

        private static Dictionary<string, object?> Res(string name, Dictionary<string, object?> row) =>
            new Dictionary<string, object?> { [name] = row };

        /* A probe core that stores and draws charge, a wheel that draws and stores none, and a folded panel. */
        private static KspSnapshot Flown(double ut, double draw = -0.03, string id = CraftA) => Craft(
            ut, false, id,
            Part("1", Res("ElectricCharge", Row(150, 200, draw))),
            Part("2", Res("ElectricCharge", Row(0, 0, -0.01))),
            Part("3", Res("ElectricCharge", Row(0, 0, 0.0, 1.6)), State("solarPanel", "retracted")));

        private static KspSnapshot Saved(double ut, double charge = 150, string id = CraftA) => Craft(
            ut, true, id,
            Part("1", Res("ElectricCharge", Row(charge, 200))),
            Part("2", new Dictionary<string, object?>()),
            Part("3", new Dictionary<string, object?>(), State("solarPanel", "retracted")));

        private static IDictionary<string, object?>? PartOf(object? wire, string id) =>
            ((IList<object?>)((IDictionary<string, object?>)wire!)["parts"]!)
            .Cast<IDictionary<string, object?>>().FirstOrDefault(p => Equals(p["id"], id));

        private static IDictionary<string, object?>? Resource(object? wire, string id, string name = "ElectricCharge") =>
            ((IDictionary<string, object?>)PartOf(wire, id)!["resources"]!).TryGetValue(name, out var row)
                ? (IDictionary<string, object?>)row!
                : null;

        private static List<string> States(object? wire, string id) =>
            ((IList<object?>)PartOf(wire, id)!["moduleStates"]!)
            .Cast<IDictionary<string, object?>>().Select(s => s["type"] + ":" + s["state"]).ToList();

        [Fact]
        public void EachPartsFlowStaysAsLastReadOnceTheCraftIsOnRails()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Flown(100));
            var onRails = hold.BuildWire(Saved(130, charge: 140));

            Assert.Equal(-0.03, Resource(onRails, "1")!["flow"]);
            Assert.Equal(140.0, Resource(onRails, "1")!["amount"]);
            Assert.Equal(-0.01, Resource(onRails, "2")?["flow"]);
            Assert.Equal(0.0, Resource(onRails, "3")?["flow"]);
            Assert.Equal(1.6, Resource(onRails, "3")?["nominalFlow"]);
        }

        [Fact]
        public void AWheelThatWasTurningTheCraftDrawsNothingOnRails()
        {
            /* A pod whose wheel drew alone, and a probe core whose wheel drew beside its computer. */
            var hold = new VesselPartsHold();
            var pod = Row(50, 50, -0.12);
            pod[VesselPartsHold.TurningDrawKey] = 0.12;
            var core = Row(10, 10, -0.15);
            core[VesselPartsHold.TurningDrawKey] = 0.12;

            var flown = hold.BuildWire(Craft(100, false, CraftA, Part("1", Res("ElectricCharge", pod)), Part("2", Res("ElectricCharge", core))));
            Assert.Equal(-0.12, Resource(flown, "1")!["flow"]);
            Assert.False(Resource(flown, "1")!.ContainsKey(VesselPartsHold.TurningDrawKey));

            var onRails = hold.BuildWire(Craft(200, true, CraftA, Part("1", Res("ElectricCharge", Row(50, 50))), Part("2", Res("ElectricCharge", Row(10, 10)))));
            Assert.Equal(0.0, Resource(onRails, "1")!["flow"]);
            Assert.Equal(-0.03, (double)Resource(onRails, "2")!["flow"]!, 9);
        }

        [Fact]
        public void ASampleWithNoPartTreeKeepsWhatTheWheelWasLastReadToDraw()
        {
            var hold = new VesselPartsHold();
            var pod = Row(50, 50, -0.12);
            pod[VesselPartsHold.TurningDrawKey] = 0.12;
            hold.BuildWire(Craft(100, false, CraftA, Part("1", Res("ElectricCharge", pod))));

            var without = Craft(101, false, CraftA);
            ((IDictionary<string, object?>)without.Values["vessel"]!).Remove(SnapshotGroups.Topology);
            Assert.Null(hold.BuildWire(without));

            var onRails = hold.BuildWire(Craft(200, true, CraftA, Part("1", Res("ElectricCharge", Row(50, 50)))));
            Assert.Equal(0.0, Resource(onRails, "1")!["flow"]);
        }

        [Fact]
        public void AProcessWithNoRateIsStillSaidToRun()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Craft(100, false, CraftA, Part("1", Res("LiquidFuel", Row(50, 90, unrated: true)))));

            Assert.Equal(true, Resource(hold.BuildWire(Craft(130, true, CraftA, Part("1", Res("LiquidFuel", Row(50, 90))))), "1", "LiquidFuel")!["unratedProcess"]);
        }

        [Fact]
        public void ACraftNeverLoadedHasNoFlow()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Flown(100, id: CraftB));
            var onRails = hold.BuildWire(Saved(130));

            Assert.Null(Resource(onRails, "1")!["flow"]);
            Assert.Null(Resource(onRails, "2"));
        }

        [Fact]
        public void APartNoLongerThereIsNotPutBack()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Flown(100));
            var onRails = hold.BuildWire(Craft(130, true, CraftA, Part("1", Res("ElectricCharge", Row(150, 200)))));

            Assert.Null(PartOf(onRails, "2"));
            Assert.Equal(-0.03, Resource(onRails, "1")!["flow"]);
        }

        [Fact]
        public void AValueTheSaveGivesIsTheOneShown()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Craft(100, false, CraftA, Part("1", Res("ElectricCharge", Row(150, 200, -0.03)), State("antenna", "extended"))));
            var onRails = hold.BuildWire(Craft(130, true, CraftA, Part("1", Res("ElectricCharge", Row(150, 200, -0.5)), State("antenna", "retracted"))));

            Assert.Equal(-0.5, Resource(onRails, "1")!["flow"]);
            Assert.Equal(new[] { "antenna:retracted" }, States(onRails, "1"));
        }

        [Fact]
        public void AModuleStateTheSaveCannotGiveStaysAsLastRead()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Craft(100, false, CraftA, Part("1", new Dictionary<string, object?>(), State("antenna", "extended"), State("cargoBay", "open"))));
            var onRails = hold.BuildWire(Craft(130, true, CraftA, Part("1", new Dictionary<string, object?>(), State("antenna", "retracted"))));

            Assert.Equal(new[] { "antenna:retracted", "cargoBay:open" }, States(onRails, "1"));
        }

        /// <summary>
        /// A craft on rails has no thrust, so an engine that was burning when last read draws no
        /// propellant. Its charge row can also hold what the rest of the part draws, so it is not stated.
        /// </summary>
        [Fact]
        public void AnEngineThatWasBurningDrawsNoPropellantOnRails()
        {
            var hold = new VesselPartsHold();
            var burning = new Dictionary<string, object?> { ["LiquidFuel"] = Row(50, 90, -4.0), ["Oxidizer"] = Row(0, 0, -5.0), ["ElectricCharge"] = Row(0, 0, 6.0) };
            hold.BuildWire(Craft(100, false, CraftA, Part("1", burning, State("engine", "active"))));
            var onRails = hold.BuildWire(Craft(130, true, CraftA, Part("1", Res("LiquidFuel", Row(50, 90)), State("engine", "active"))));

            Assert.Equal(0.0, Resource(onRails, "1", "LiquidFuel")!["flow"]);
            Assert.Equal(0.0, Resource(onRails, "1", "Oxidizer")?["flow"]);
            Assert.Null(Resource(onRails, "1"));
        }

        private static Dictionary<string, object?> Posed(Dictionary<string, object?> part, string mesh)
        {
            part["shapePoses"] = new List<object?> { new Dictionary<string, object?> { ["mesh"] = mesh, ["shown"] = true, ["transform"] = null } };
            return part;
        }

        private static string? Pose(object? wire, string id) =>
            PartOf(wire, id)!["shapePoses"] is IList<object?> poses ? (string?)((IDictionary<string, object?>)poses[0]!)["mesh"] : null;

        [Fact]
        public void AnExtendedPanelIsStillDrawnExtendedOnRails()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Craft(100, false, CraftA, Posed(Part("1", new Dictionary<string, object?>(), State("solarPanel", "extended")), "wing")));

            Assert.Equal("wing", Pose(hold.BuildWire(Craft(130, true, CraftA, Part("1", new Dictionary<string, object?>(), State("solarPanel", "extended")))), "1"));
        }

        /// <summary>
        /// The saved tree is written to while the loaded one is walked, and the loaded one may be
        /// on its way to a screen, so neither may hold a dictionary or list of the other's. KSP's
        /// Mono refuses a write to a dictionary that is being walked and .NET does not, so sharing
        /// one stops a craft's part list in the game alone.
        /// </summary>
        [Fact]
        public void WhatIsKeptFromTheLoadedReadingIsACopy()
        {
            var extended = State("solarPanel", "extended");
            var resources = new Dictionary<string, object?> { ["ElectricCharge"] = Row(150, 200, -0.03), ["Ore"] = Row(0, 0, -0.01) };
            var loaded = VesselPartsViewProvider.BuildPartsWire(Craft(100, false, CraftA, Posed(Part("1", resources, extended, State("light", "on")), "wing")))!;
            var saved = VesselPartsViewProvider.BuildPartsWire(Craft(130, true, CraftA, Part("1", Res("ElectricCharge", Row(150, 200)), extended)))!;

            VesselPartsHold.KeepWhatTheSaveLacks(loaded, saved);

            Assert.Equal("wing", Pose(saved, "1"));
            Assert.Equal(-0.01, Resource(saved, "1", "Ore")!["flow"]);
            Assert.Equal(2, ((IList<object?>)PartOf(saved, "1")!["moduleStates"]!).Count);
            Assert.Empty(ContainersOf(saved).Intersect(ContainersOf(loaded), ReferenceEqualityComparer.Instance));
        }

        private static IEnumerable<object> ContainersOf(object? tree)
        {
            var inside = tree switch
            {
                IDictionary<string, object?> fields => fields.Values,
                IList<object?> items => items,
                _ => null,
            };
            return inside == null ? Enumerable.Empty<object>() : inside.SelectMany(ContainersOf).Prepend(tree!);
        }

        [Fact]
        public void APanelTheSaveHasFoldedIsNotDrawnAsItWasLastRead()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Craft(100, false, CraftA, Posed(Part("1", new Dictionary<string, object?>(), State("solarPanel", "extended")), "wing")));

            Assert.Null(Pose(hold.BuildWire(Craft(130, true, CraftA, Part("1", new Dictionary<string, object?>(), State("solarPanel", "retracted")))), "1"));
        }

        [Fact]
        public void ATemperatureTheSaveDoesNotHoldStaysAsLastRead()
        {
            var hold = new VesselPartsHold();
            var loaded = Part("1", new Dictionary<string, object?>());
            loaded["currentTemp"] = 290.0;
            loaded["skinTemp"] = 300.0;
            hold.BuildWire(Craft(100, false, CraftA, loaded));
            var saved = Part("1", new Dictionary<string, object?>());
            saved["currentTemp"] = 280.0;
            var onRails = PartOf(hold.BuildWire(Craft(130, true, CraftA, saved)), "1")!;

            Assert.Equal(280.0, onRails["currentTemp"]);
            Assert.Equal(300.0, onRails["skinTemp"]);
        }

        [Fact]
        public void AReadingOfALoadedCraftIsNeverFilledIn()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Flown(100));

            Assert.Null(Resource(hold.BuildWire(Craft(101, false, CraftA, Part("1", Res("ElectricCharge", Row(150, 200))))), "1")!["flow"]);
        }

        [Fact]
        public void TheFlowsOutlastAnyTimeOnRails()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Flown(100));
            hold.BuildWire(Flown(50_000, id: CraftB));
            hold.BuildWire(Saved(60_000));

            Assert.Equal(-0.03, Resource(hold.BuildWire(Saved(900_000)), "1")!["flow"]);
        }

        [Fact]
        public void ALoadOfAnotherGameLeavesNoFlow()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Flown(100));
            hold.DropReadAfter(double.NegativeInfinity);

            Assert.Null(Resource(hold.BuildWire(Saved(130)), "1")!["flow"]);
        }

        /// <summary>A far switch can put the clock back a few seconds, and what the craft was read as before that instant still happened.</summary>
        [Fact]
        public void AClockPutBackALittleLeavesWhatWasReadBeforeIt()
        {
            var hold = new VesselPartsHold();
            for (var ut = 0.0; ut <= 105.0; ut += 1.0)
            {
                hold.BuildWire(Flown(ut, draw: ut <= 100.0 ? -0.03 : -0.9));
            }
            hold.DropReadAfter(100.0);

            Assert.Equal(-0.03, Resource(hold.BuildWire(Saved(101)), "1")!["flow"]);
        }

        [Fact]
        public void ACraftReadOnlyAfterTheInstantALoadPutsBackHasNoFlow()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Flown(500));
            hold.DropReadAfter(100.0);

            Assert.Null(Resource(hold.BuildWire(Saved(130)), "1")!["flow"]);
        }

        [Fact]
        public void ACraftThatHasLeftTheGameIsForgotten()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Flown(100));
            hold.Forget(CraftA);

            Assert.Null(Resource(hold.BuildWire(Saved(130)), "1")!["flow"]);
        }

        [Fact]
        public void ATreeAlreadyGivenIsNotWrittenTo()
        {
            var hold = new VesselPartsHold();
            var flown = hold.BuildWire(Flown(100));
            hold.BuildWire(Saved(130, charge: 10));

            Assert.Equal(150.0, Resource(flown, "1")!["amount"]);
            Assert.Equal(-0.03, Resource(flown, "1")!["flow"]);
        }

        [Fact]
        public void ACraftOnRailsWithNothingNewIsSentOnce()
        {
            var hold = new VesselPartsHold();
            hold.BuildWire(Flown(100));
            var first = hold.BuildWire(Saved(130));

            Assert.Same(first, hold.BuildWire(Saved(160)));
        }
    }
}
