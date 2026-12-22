using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class EngineThrustBuildUpWireTests
    {
        private static Dictionary<string, object?> Row() => new Dictionary<string, object?>
        {
            ["thrustShare"] = 0.75,
            ["responseRate"] = 0.7,
            ["igniteLevelMultiplier"] = 1.0,
            ["startupMultiplier"] = 1.0,
            ["startedMultiplier"] = 1.0,
            ["clamp"] = 0.005,
            ["pressureFedStartupMultiplier"] = 5.0,
            ["pressureFed"] = true,
            ["instant"] = false,
        };

        private static KspSnapshot Snapshot(object? buildUp)
        {
            var propulsion = new Dictionary<string, object?>
            {
                ["totalMass"] = 8.0,
                ["dryMass"] = 4.0,
                ["currentThrust"] = 0.0,
                ["availableThrust"] = 45.0,
            };
            var stage = new Dictionary<string, object?> { ["stage"] = 0, ["thrustVac"] = 45.0 };
            if (buildUp != null)
            {
                propulsion["thrustBuildUp"] = buildUp;
                stage["thrustBuildUp"] = buildUp;
            }

            return new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["vessel"] = new Dictionary<string, object?>
                    {
                        ["identity"] = new Dictionary<string, object?> { ["id"] = "b5a7a3a0-0000-0000-0000-000000000001" },
                        ["propulsion"] = propulsion,
                        ["deltaV"] = new Dictionary<string, object?>
                        {
                            ["stages"] = new List<object?> { stage },
                            ["summary"] = new Dictionary<string, object?>(),
                        },
                    },
                },
            };
        }

        private static IEnumerable<object?> OnBothTopics(KspSnapshot snapshot)
        {
            yield return ((Dictionary<string, object?>)VesselViewProvider.BuildPropulsionWire(snapshot)!)["thrustBuildUp"];
            var stages = Assert.IsType<List<object?>>(StageDeltaVViewProvider.BuildStages(snapshot));
            yield return ((Dictionary<string, object?>)stages[0]!)["thrustBuildUp"];
        }

        [Fact]
        public void EveryFigureReachesBothTopics()
        {
            foreach (var sent in OnBothTopics(Snapshot(new List<object?> { Row() })))
            {
                var entry = Assert.IsType<Dictionary<string, object?>>(Assert.Single(Assert.IsType<List<object?>>(sent)));
                Assert.Equal(0.75, entry["thrustShare"]);
                var response = Assert.IsType<Dictionary<string, object?>>(entry["response"]);
                foreach (var figure in Row())
                {
                    if (figure.Key != "thrustShare")
                    {
                        Assert.Equal(figure.Value, response[figure.Key]);
                    }
                }
            }
        }

        [Fact]
        public void NoStatedBuildUpIsNullAndNeverAnEmptyList()
        {
            foreach (var raw in new object?[] { null, new List<object?>() })
            {
                Assert.All(OnBothTopics(Snapshot(raw)), Assert.Null);
            }
        }

        [Fact]
        public void AnEntryMissingAFigureIsLeftOutRatherThanSentWithAZero()
        {
            var partial = Row();
            partial["responseRate"] = double.NaN;

            Assert.All(OnBothTopics(Snapshot(new List<object?> { partial })), Assert.Null);
        }
    }
}
