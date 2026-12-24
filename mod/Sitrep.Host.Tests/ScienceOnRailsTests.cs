using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Science;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The stored results of a craft on rails, which the game holds only as they were saved: what
    /// a laboratory would make of one stays as last read while the craft was loaded.
    /// </summary>
    public class ScienceOnRailsTests
    {
        private const string CraftA = "11111111-2222-3333-4444-555555555555";
        private const string CraftB = "66666666-7777-8888-9999-000000000000";

        private static Dictionary<string, object?> Result(string partId, string subject, double? lab = null, string location = "experiment", double data = 10) =>
            new Dictionary<string, object?>
            {
                ["partId"] = partId,
                ["location"] = location,
                ["subjectId"] = subject,
                ["dataAmount"] = data,
                ["labValue"] = lab,
            };

        private static KspSnapshot Craft(double ut, bool saved, string id, params Dictionary<string, object?>[] results)
        {
            var science = new Dictionary<string, object?> { ["experiments"] = results.Cast<object?>().ToList() };
            if (saved)
            {
                science[LoadedRowsHold.FromSaveKey] = true;
            }
            return new KspSnapshot
            {
                Ut = ut,
                Values = new Dictionary<string, object?>
                {
                    ["vessel"] = new Dictionary<string, object?> { ["identity"] = new Dictionary<string, object?> { ["id"] = id } },
                    ["science"] = science,
                },
            };
        }

        private static List<ExperimentEntry> Rows(LoadedRowsHold hold, KspSnapshot snapshot) => ScienceViewProvider.BuildExperiments(hold.Fill(snapshot))!;

        private static LoadedRowsHold Hold() => ScienceSources.LabValueHold();

        [Fact]
        public void AStoredResultKeepsItsLabValueAndTakesTheRestFromTheSave()
        {
            var hold = Hold();
            hold.Fill(Craft(100, false, CraftA, Result("1", "goo@orbit", lab: 25)));
            var row = Rows(hold, Craft(130, true, CraftA, Result("1", "goo@orbit", data: 9))).Single();

            Assert.Equal(25.0, row.LabValue);
            Assert.Equal(9.0, row.DataAmount);
        }

        [Fact]
        public void ACraftNeverLoadedHasNone()
        {
            var hold = Hold();
            hold.Fill(Craft(100, false, CraftB, Result("1", "goo@orbit", lab: 25)));

            Assert.Null(Rows(hold, Craft(130, true, CraftA, Result("1", "goo@orbit"))).Single().LabValue);
        }

        [Fact]
        public void AResultNoLongerThereTakesItsLabValueWithIt()
        {
            var hold = Hold();
            hold.Fill(Craft(100, false, CraftA, Result("1", "goo@orbit", lab: 25), Result("2", "temp@orbit", lab: 8)));
            var row = Rows(hold, Craft(130, true, CraftA, Result("2", "temp@orbit"))).Single();

            Assert.Equal("temp@orbit", row.SubjectId);
            Assert.Equal(8.0, row.LabValue);
        }

        [Fact]
        public void AnotherResultInTheSamePartHasNone()
        {
            var hold = Hold();
            hold.Fill(Craft(100, false, CraftA, Result("1", "goo@orbit", lab: 25)));
            var rows = Rows(hold, Craft(130, true, CraftA, Result("1", "goo@surface"), Result("1", "goo@orbit"), Result("2", "goo@orbit")));

            Assert.Equal(new double?[] { null, 25.0, null }, rows.Select(r => r.LabValue));
        }

        [Fact]
        public void ALoadOfAnotherGameLeavesNone()
        {
            var hold = Hold();
            hold.Fill(Craft(100, false, CraftA, Result("1", "goo@orbit", lab: 25)));
            hold.DropReadAfter(double.NegativeInfinity);

            Assert.Null(Rows(hold, Craft(130, true, CraftA, Result("1", "goo@orbit"))).Single().LabValue);
        }
    }
}
