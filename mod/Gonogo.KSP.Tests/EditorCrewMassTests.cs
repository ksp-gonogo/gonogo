using System.Collections.Generic;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class EditorCrewMassTests
    {
        private static Dictionary<string, object?> Row(string id, double dryMass) =>
            new Dictionary<string, object?> { ["id"] = id, ["dryMass"] = dryMass };

        [Fact]
        public void ACrewedCraftIsHeavierByItsCrewAndTheirPodCarriesIt()
        {
            var craft = new Dictionary<string, object?> { ["mass"] = 10.0, ["dryMass"] = 4.0 };
            var pod = Row("1", 2.0);
            var tank = Row("2", 2.0);

            EditorCrewMass.Add(craft, new List<object?> { pod, tank }, new Dictionary<string, double> { ["1"] = 0.2544 });

            Assert.Equal(10.2544, (double)craft["mass"]!, 9);
            Assert.Equal(4.2544, (double)craft["dryMass"]!, 9);
            Assert.Equal(2.2544, (double)pod["dryMass"]!, 9);
            Assert.Equal(2.0, (double)tank["dryMass"]!, 9);
        }

        [Fact]
        public void AnUncrewedCraftIsLeftAsItWas()
        {
            var craft = new Dictionary<string, object?> { ["mass"] = 10.0, ["dryMass"] = 4.0 };
            var pod = Row("1", 2.0);

            EditorCrewMass.Add(craft, new List<object?> { pod }, new Dictionary<string, double>());

            Assert.Equal(10.0, (double)craft["mass"]!, 9);
            Assert.Equal(2.0, (double)pod["dryMass"]!, 9);
        }
    }
}
