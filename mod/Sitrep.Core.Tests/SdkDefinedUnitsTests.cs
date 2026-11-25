using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using Sitrep.Contract;
using Xunit;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// The units a wire field may declare that the catalog does not enumerate, which the
    /// unit table of the TypeScript SDK defines instead.
    /// </summary>
    public class SdkDefinedUnitsTests
    {
        private static string RepoRoot()
        {
            for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            {
                if (File.Exists(Path.Combine(dir.FullName, "pnpm-workspace.yaml"))) return dir.FullName;
            }
            throw new InvalidOperationException("no repo root above " + AppContext.BaseDirectory);
        }

        private static IReadOnlyList<string> SdkDefinedUnits() =>
            (string[])typeof(UnitDescriptor)
                .GetField("SdkDefinedUnits", BindingFlags.Static | BindingFlags.NonPublic)!
                .GetValue(null)!;

        private static HashSet<string> SdkUnitTableKeys()
        {
            var table = File.ReadAllText(Path.Combine(RepoRoot(), "mod", "sitrep-sdk", "src", "unit-system", "definitions.ts"));
            return new HashSet<string>(
                Regex.Matches(table, @"^  ""?([^"":\s]+)""?: \{", RegexOptions.Multiline)
                    .Select(m => m.Groups[1].Value));
        }

        [Fact]
        public void EveryUnitTheValidatorAcceptsOutsideTheCatalogIsDefinedByTheSdkTable()
        {
            var keys = SdkUnitTableKeys();
            Assert.True(keys.Count > 40, "reading the SDK unit table found only " + keys.Count + " units, so the parse has stopped matching");
            Assert.NotEmpty(SdkDefinedUnits());
            foreach (var unit in SdkDefinedUnits())
            {
                Assert.True(
                    keys.Contains(unit),
                    unit + " is accepted as a wire unit but is not a key of the SDK unit table (definitions.ts), so a client cannot resolve it.");
            }
        }

        [Fact]
        public void NoUnitOutsideTheCatalogIsAddedToTheVocabulary()
        {
            var vocabulary = UnitDescriptor.Collect(validateVocabulary: true).Vocabulary;
            foreach (var unit in SdkDefinedUnits())
            {
                Assert.DoesNotContain(unit, vocabulary);
            }
        }
    }
}
