using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class StageResourcesTests
    {
        private const int Burning = 4;

        // The game's own objects, built without their constructors, which need a running engine
        private static T Blank<T>() => (T)RuntimeHelpers.GetUninitializedObject(typeof(T));

        private static PartResourceList Holding(Part part, PartResource resource)
        {
            var list = new PartResourceList(part);
            list.dict.Add(resource.resourceName.GetHashCode(), resource);
            return list;
        }

        private static PartResource Fuel(double amount, double maxAmount)
        {
            var resource = Blank<PartResource>();
            resource.resourceName = "LiquidFuel";
            resource.amount = amount;
            resource.maxAmount = maxAmount;
            return resource;
        }

        private static DeltaVPartInfo Tank(PartResource live, PartResource simulationCopy)
        {
            var part = Blank<Part>();
            typeof(Part).GetField("_resources", BindingFlags.Instance | BindingFlags.NonPublic)!
                .SetValue(part, Holding(part, live));

            var held = Blank<DeltaVPartInfo.PartStageFuelMass>();
            held.resources = Holding(part, simulationCopy);

            var info = Blank<DeltaVPartInfo>();
            info.part = part;
            info.stageFuelMass = new DictionaryValueList<int, DeltaVPartInfo.PartStageFuelMass>();
            info.stageFuelMass.Add(Burning, held);
            return info;
        }

        private static object? Current(DeltaVStageInfo stage) =>
            Assert.IsType<Dictionary<string, object?>>(StageResources.Build(stage)["LiquidFuel"])["current"];

        [Fact]
        public void ATankDrainingBetweenTwoSamplesIsPublishedDrained()
        {
            var live = Fuel(1517.0, 5040.0);
            var stage = Blank<DeltaVStageInfo>();
            stage.stage = Burning;
            stage.parts = new List<DeltaVPartInfo> { Tank(live, Fuel(1517.0, 5040.0)) };

            Assert.Equal(1517.0, Current(stage));
            live.amount = 720.0;

            Assert.Equal(720.0, Current(stage));
        }

        [Fact]
        public void APartOutsideTheStageIsNotCounted()
        {
            var stage = Blank<DeltaVStageInfo>();
            stage.stage = Burning - 1;
            stage.parts = new List<DeltaVPartInfo> { Tank(Fuel(10.0, 20.0), Fuel(10.0, 20.0)) };

            Assert.Empty(StageResources.Build(stage));
        }

        [Fact]
        public void APartTheGameKeepsNoStageMassesForCountsInEveryStageThatListsIt()
        {
            var tank = Tank(Fuel(10.0, 20.0), Fuel(10.0, 20.0));
            tank.stageFuelMass = new DictionaryValueList<int, DeltaVPartInfo.PartStageFuelMass>();
            var stage = Blank<DeltaVStageInfo>();
            stage.stage = Burning;
            stage.parts = new List<DeltaVPartInfo> { tank };

            Assert.Equal(10.0, Current(stage));
        }
    }
}
