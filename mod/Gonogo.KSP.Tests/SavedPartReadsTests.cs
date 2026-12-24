using System.Collections.Generic;
using System.Linq;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>What a saved part says of its action groups, its fuel line and its stored parts, in the shapes the game writes them.</summary>
    public class SavedPartReadsTests
    {
        private static ConfigNode Actions(string name, string? group)
        {
            var actions = new ConfigNode("ACTIONS");
            var action = actions.AddNode(name);
            if (group != null)
            {
                action.AddValue("actionGroup", group);
            }
            return actions;
        }

        [Fact]
        public void AnActionHasTheGroupsItWasSavedWith()
        {
            var saved = Actions("ExtendAction", "Light, Custom03");

            Assert.Equal(
                KSPActionGroup.Light | KSPActionGroup.Custom03,
                SavedPartReads.ActionGroups(saved, "ExtendAction", KSPActionGroup.None, KSPActionGroup.None));
        }

        [Fact]
        public void AnActionTheSaveDoesNotNameKeepsThePrefabsGroups()
        {
            Assert.Equal(KSPActionGroup.Gear, SavedPartReads.ActionGroups(Actions("Other", "Light"), "GearAction", KSPActionGroup.Gear, KSPActionGroup.None));
            Assert.Equal(KSPActionGroup.Gear, SavedPartReads.ActionGroups(null, "GearAction", KSPActionGroup.Gear, KSPActionGroup.None));
        }

        [Theory]
        [InlineData(null)]
        [InlineData("NotAGroup")]
        public void AnActionSavedWithNoReadableGroupHasItsDefault(string? group)
        {
            Assert.Equal(KSPActionGroup.Brakes, SavedPartReads.ActionGroups(Actions("BrakeAction", group), "BrakeAction", KSPActionGroup.None, KSPActionGroup.Brakes));
        }

        [Fact]
        public void ABindingNamesEveryGroupItIsIn()
        {
            var row = SavedPartReads.BindingRow("Extend", "ModuleDeployableSolarPanel", KSPActionGroup.Light | KSPActionGroup.Custom03);

            Assert.NotNull(row);
            Assert.Equal("Extend", row!["action"]);
            Assert.Equal("ModuleDeployableSolarPanel", row["module"]);
            Assert.Equal(new object?[] { "Light", "Custom03" }, (List<object?>)row["groups"]!);
            Assert.Equal((int)(KSPActionGroup.Light | KSPActionGroup.Custom03), row["groupsMask"]);
        }

        [Fact]
        public void AnActionInNoGroupHasNoBinding()
        {
            Assert.Null(SavedPartReads.BindingRow("Extend", null, KSPActionGroup.None));
        }

        [Fact]
        public void AFuelLineFeedsThePartWithTheCraftIdItWasSavedWith()
        {
            var parts = new[] { new KeyValuePair<uint, uint>(4294000001, 11), new KeyValuePair<uint, uint>(4294000002, 22) };
            var data = new ConfigNode("PARTDATA");
            data.AddValue("tgt", "4294000002");

            Assert.Equal("22", SavedPartReads.FuelLineTarget(data, parts));
        }

        [Theory]
        [InlineData("0")]
        [InlineData("7")]
        [InlineData("text")]
        [InlineData(null)]
        public void AFuelLineAttachedToNothingAboardFeedsNothing(string? target)
        {
            var data = new ConfigNode("PARTDATA");
            if (target != null)
            {
                data.AddValue("tgt", target);
            }

            Assert.Null(SavedPartReads.FuelLineTarget(data, new[] { new KeyValuePair<uint, uint>(0, 11), new KeyValuePair<uint, uint>(5, 22) }));
            Assert.Null(SavedPartReads.FuelLineTarget(null, new KeyValuePair<uint, uint>[0]));
        }

        [Fact]
        public void AHoldListsWhatItWasSavedWith()
        {
            var module = new ConfigNode("MODULE");
            var stored = module.AddNode("STOREDPARTS");
            var one = stored.AddNode("STOREDPART");
            one.AddValue("partName", "evaRepairKit");
            one.AddValue("quantity", "3");
            stored.AddNode("STOREDPART").AddValue("partName", "evaChute");

            var items = SavedPartReads.StoredParts(module);

            Assert.Equal(new[] { ("evaRepairKit", 3), ("evaChute", 1) }, items!.Select(i => (i.Key, i.Value)));
        }

        [Fact]
        public void AnEmptyHoldIsEmptyAndOneNotSavedIsUnknown()
        {
            var module = new ConfigNode("MODULE");
            Assert.Null(SavedPartReads.StoredParts(module));
            Assert.Null(SavedPartReads.StoredParts(null));

            module.AddNode("STOREDPARTS");
            Assert.Empty(SavedPartReads.StoredParts(module)!);
        }

        [Theory]
        [InlineData("Out", PartResource.FlowMode.Out)]
        [InlineData("None", PartResource.FlowMode.None)]
        [InlineData(null, PartResource.FlowMode.Both)]
        [InlineData("Sideways", PartResource.FlowMode.Both)]
        public void ATankFlowsAsItWasSavedToAndBothWaysWhenTheSaveDoesNotSay(string? saved, PartResource.FlowMode expected)
        {
            var node = new ConfigNode("RESOURCE");
            if (saved != null)
            {
                node.AddValue("flowMode", saved);
            }

            Assert.Equal(expected, SavedPartReads.TankFlowMode(node));
        }

        [Theory]
        [InlineData("False", true, false)]
        [InlineData("True", false, true)]
        [InlineData(null, true, true)]
        [InlineData(null, false, false)]
        public void ATankIsShownAsItWasSavedAndAsItsResourceIsWhenTheSaveDoesNotSay(string? saved, bool resource, bool expected)
        {
            var node = new ConfigNode("RESOURCE");
            if (saved != null)
            {
                node.AddValue("isVisible", saved);
            }

            Assert.Equal(expected, SavedPartReads.TankVisible(node, resource));
        }

        private static ConfigNode EngineModule(params (string Name, string Value)[] values)
        {
            var module = new ConfigNode("MODULE");
            foreach (var (name, value) in values)
            {
                module.AddValue(name, value);
            }
            return module;
        }

        [Fact]
        public void AnEngineIsReadAsItWasSaved()
        {
            var engine = SavedPartReads.Engine(7, EngineModule(("EngineIgnited", "True"), ("thrustPercentage", "62.5"), ("includeinDVCalcs", "False")));

            Assert.NotNull(engine);
            Assert.Equal(7u, engine!.Value.Part);
            Assert.True(engine.Value.Ignited);
            Assert.Equal(62.5, engine.Value.ThrustLimit);
            Assert.False(engine.Value.Counted);
        }

        [Fact]
        public void AnEngineSavedBeforeItCouldBeLeftOutOfTheDeltaVIsCounted()
        {
            Assert.True(SavedPartReads.Engine(7, EngineModule(("EngineIgnited", "False"), ("thrustPercentage", "100")))!.Value.Counted);
        }

        [Fact]
        public void AModuleThatIsNoEngineIsNotReadAsOne()
        {
            Assert.Null(SavedPartReads.Engine(7, EngineModule(("isEnabled", "True"))));
            Assert.Null(SavedPartReads.Engine(7, null));
        }

        [Fact]
        public void AModulesStagingSettingsAreReadAsItWasSavedWithThem()
        {
            var module = new ConfigNode("MODULE");
            module.AddValue("name", "ModuleEnginesFX");
            module.AddValue("stagingEnabled", "True");
            module.AddValue("independentThrottle", "false");
            module.AddValue("independentThrottlePercentage", "33.3333321");
            module.AddValue("currentThrottle", "0.5");

            var settings = new Dictionary<string, string>();
            SavedPartReads.AddStagingSettings(settings, 11, 2, module);

            Assert.Equal(
                new Dictionary<string, string>
                {
                    ["11 2 stagingEnabled"] = "True",
                    ["11 2 independentThrottle"] = "False",
                    ["11 2 independentThrottlePercentage"] = SavedPartReads.StagingSetting(33.33333f),
                },
                settings);
        }

        [Fact]
        public void AModuleThatWasNotSavedHasNoStagingSettings()
        {
            var settings = new Dictionary<string, string>();
            SavedPartReads.AddStagingSettings(settings, 11, 0, null);

            Assert.Empty(settings);
        }
    }
}
