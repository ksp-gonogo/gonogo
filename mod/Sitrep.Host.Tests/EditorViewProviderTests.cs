using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The payloads of the craft open in the editor: that the wire dictionaries
    /// carry exactly the keys the contract types declare, that a craft whose ΔV
    /// simulation has not finished says so rather than reporting no ΔV, and that
    /// the action groups are the part bindings seen from the group.
    /// </summary>
    public class EditorViewProviderTests
    {
        private static Dictionary<string, object?> Part(string id, string? parentId, params (string Action, string[] Groups)[] bindings) => new Dictionary<string, object?>
        {
            ["id"] = id,
            ["parentId"] = parentId,
            ["name"] = "fuelTank",
            ["title"] = "FL-T400",
            ["position"] = new double[] { 0, 1, 0 },
            ["up"] = new double[] { 0, 1, 0 },
            ["forward"] = new double[] { 0, 0, 1 },
            ["bounds"] = new Dictionary<string, object?> { ["size"] = new double[] { 1.25, 2, 1.25 }, ["center"] = null },
            ["dryMass"] = 0.25,
            ["inverseStage"] = 1,
            ["category"] = "Propulsion",
            ["modules"] = new List<object?> { "ModuleEngines" },
            ["resources"] = new Dictionary<string, object?>
            {
                ["LiquidFuel"] = new Dictionary<string, object?> { ["amount"] = 360.0, ["maxAmount"] = 360.0 },
            },
            ["actionBindings"] = bindings.Select(b => (object?)new Dictionary<string, object?>
            {
                ["action"] = b.Action,
                ["groups"] = b.Groups.Select(g => (object?)g).ToList(),
                ["groupsMask"] = 0,
            }).ToList(),
        };

        private static Dictionary<string, object?> Parts(int revision, params Dictionary<string, object?>[] rows) => new Dictionary<string, object?>
        {
            ["revision"] = revision,
            ["parts"] = rows.Select(r => (object?)r).ToList(),
        };

        private static Dictionary<string, object?> Craft(int revision, bool dvReady = true) => new Dictionary<string, object?>
        {
            ["revision"] = revision,
            ["facility"] = (int)KspEditorFacility.VAB,
            ["name"] = "Splashdown",
            ["mass"] = 12.5,
            ["dryMass"] = 4.0,
            ["centreOfMass"] = new double[] { 0, 1.5, 0 },
            ["dvReady"] = dvReady,
            ["dvBody"] = "Kerbin",
            ["dvAltitude"] = 0.0,
            ["deltaV"] = dvReady
                ? new Dictionary<string, object?>
                {
                    ["stages"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["stage"] = 1, ["dvVac"] = 3200.0, ["dvAsl"] = 2900.0, ["dvActual"] = 2900.0 },
                    },
                    ["summary"] = new Dictionary<string, object?> { ["stageCount"] = 1, ["totalDvVac"] = 3200.0, ["totalDvAsl"] = 2900.0, ["totalDvActual"] = 2900.0, ["totalBurnTime"] = 90.0 },
                }
                : null,
        };

        [Fact]
        public void CraftWireCarriesExactlyTheContractKeys()
        {
            var wire = EditorViewProvider.BuildCraftWire(Craft(3), Parts(3, Part("11", null, ("Toggle", new[] { "Custom01" }))))!;

            AssertKeys(typeof(EditorCraft), wire);
            AssertKeys(typeof(StageDeltaVEntry), Assert.IsType<Dictionary<string, object?>>(Assert.Single(Assert.IsType<List<object?>>(wire["stages"]))));
            AssertKeys(typeof(StageDeltaVSummary), Assert.IsType<Dictionary<string, object?>>(wire["deltaV"]));
            var group = Assert.IsType<Dictionary<string, object?>>(Assert.Single(Assert.IsType<List<object?>>(wire["actionGroups"])));
            AssertKeys(typeof(EditorActionGroup), group);
            AssertKeys(typeof(EditorGroupAction), Assert.IsType<Dictionary<string, object?>>(Assert.Single(Assert.IsType<List<object?>>(group["actions"]))));
            Assert.Equal(new[] { "x", "y", "z" }, Assert.IsType<Dictionary<string, object?>>(wire["centreOfMass"]).Keys.OrderBy(k => k).ToArray());
        }

        [Fact]
        public void PartsWireCarriesExactlyTheContractKeysAndTheVesselPartRowShape()
        {
            var wire = EditorViewProvider.BuildPartsWire(Parts(3, Part("11", null), Part("12", "11")))!;

            AssertKeys(typeof(EditorParts), wire);
            var rows = Assert.IsType<List<object?>>(wire["parts"]);
            Assert.Equal(2, rows.Count);
            AssertKeys(typeof(VesselPart), Assert.IsType<Dictionary<string, object?>>(rows[0]));
            Assert.Equal(3, wire["revision"]);
            Assert.Equal("12", Assert.IsType<Dictionary<string, object?>>(rows[1])["id"]);
            Assert.Equal("11", Assert.IsType<Dictionary<string, object?>>(rows[1])["parentId"]);
        }

        [Fact]
        public void NoCraftIsNoPayload()
        {
            Assert.Null(EditorViewProvider.BuildCraftWire(null, null));
            Assert.Null(EditorViewProvider.BuildPartsWire(null));
        }

        [Fact]
        public void ADvSimulationStillRunningReadsAsNotReadyAndNotAsNoDeltaV()
        {
            var wire = EditorViewProvider.BuildCraftWire(Craft(1, dvReady: false), Parts(1, Part("11", null)))!;

            Assert.Equal(false, wire["dvReady"]);
            Assert.Empty(Assert.IsType<List<object?>>(wire["stages"]));
            Assert.Null(wire["deltaV"]);
        }

        [Fact]
        public void ACraftWithNoMassHasNoCentreOfMass()
        {
            var raw = Craft(1);
            raw["centreOfMass"] = null;

            Assert.Null(EditorViewProvider.BuildCraftWire(raw, Parts(1))!["centreOfMass"]);
        }

        [Fact]
        public void ActionGroupsAreThePartBindingsSeenFromTheGroupInMaskOrder()
        {
            var parts = Parts(2,
                Part("11", null, ("Toggle", new[] { "Custom01", "Light" })),
                Part("12", "11", ("Extend", new[] { "Gear" }), ("Toggle Light", new[] { "Light" })));

            var groups = (List<object?>)EditorViewProvider.BuildCraftWire(Craft(2), parts)!["actionGroups"]!;
            var named = groups.Cast<Dictionary<string, object?>>().ToList();

            Assert.Equal(new[] { "Gear", "Light", "Custom01" }, named.Select(g => (string)g["group"]!).ToArray());
            Assert.Equal(new[] { (int)KspActionGroup.Gear, (int)KspActionGroup.Light, (int)KspActionGroup.Custom01 }, named.Select(g => (int)g["mask"]!).ToArray());
            var light = ((List<object?>)named[1]["actions"]!).Cast<Dictionary<string, object?>>().Select(a => (string)a["partId"]! + ":" + (string)a["action"]!).ToArray();
            Assert.Equal(new[] { "11:Toggle", "12:Toggle Light" }, light);
        }

        [Fact]
        public void ACraftWithNoBoundActionHasNoGroups()
        {
            Assert.Empty((List<object?>)EditorViewProvider.BuildCraftWire(Craft(1), Parts(1, Part("11", null)))!["actionGroups"]!);
        }

        [Fact]
        public void AGroupThisBuildDoesNotNameStillAppearsWithMaskZero()
        {
            var groups = EditorViewProvider.ActionGroups(new[]
            {
                EditorViewProvider_PartOf(Part("11", null, ("Toggle", new[] { "Custom99" }))),
            });

            var group = Assert.Single(groups);
            Assert.Equal("Custom99", group.Group);
            Assert.Equal(0, group.Mask);
        }

        [Fact]
        public void EveryGroupTheBackendListsReachesTheCraftWithItsIndexAndName()
        {
            var raw = Craft(3);
            raw["customGroups"] = new List<object?>
            {
                new Dictionary<string, object?> { ["index"] = 1, ["name"] = "Landing" },
                new Dictionary<string, object?> { ["index"] = 37, ["name"] = "Solar" },
            };

            var groups = EditorViewProvider.BuildCraft(raw, Parts(3))!.CustomGroups!;

            Assert.Equal(new[] { 1, 37 }, groups.Select(g => g.Index).ToArray());
            Assert.Equal(new[] { "Landing", "Solar" }, groups.Select(g => g.Name).ToArray());
            Assert.All(groups, g => Assert.Null(g.State));
            var wire = (List<object?>)EditorViewProvider.BuildCraftWire(raw, Parts(3))!["customGroups"]!;
            Assert.Equal(37, ((Dictionary<string, object?>)wire[1]!)["index"]);
        }

        [Fact]
        public void ABackendThatListedNothingLeavesTheCustomGroupsAbsentRatherThanEmpty()
        {
            Assert.Null(EditorViewProvider.BuildCraft(Craft(3), Parts(3))!.CustomGroups);
            Assert.Null(EditorViewProvider.BuildCraftWire(Craft(3), Parts(3))!["customGroups"]);
        }

        private static VesselPart EditorViewProvider_PartOf(Dictionary<string, object?> row) => VesselPartsViewProvider.MapPart(row);

        private static void AssertKeys(Type type, Dictionary<string, object?> emitted)
        {
            var expected = type.GetProperties(BindingFlags.Public | BindingFlags.Instance)
                .Select(p => char.ToLower(p.Name[0], CultureInfo.InvariantCulture) + p.Name.Substring(1))
                .OrderBy(k => k, StringComparer.Ordinal)
                .ToArray();
            Assert.Equal(expected, emitted.Keys.OrderBy(k => k, StringComparer.Ordinal).ToArray());
        }
    }
}
