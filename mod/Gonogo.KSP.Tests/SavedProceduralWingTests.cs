using System;
using System.Collections.Generic;
using System.IO;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The module nodes under CraftNodes are copied unchanged from craft files
    /// saved by the game: a WAC-Corporal fin and the wings of a Jet Trainer
    /// (B9 Procedural Wing), and the shape modules of a ProceduralParts tank set.
    /// </summary>
    public class SavedProceduralWingTests
    {
        internal static List<Dictionary<string, string>> Modules(string file)
        {
            var modules = new List<Dictionary<string, string>>();
            Dictionary<string, string>? current = null;
            foreach (var raw in File.ReadAllLines(Path.Combine(AppContext.BaseDirectory, "CraftNodes", file)))
            {
                var line = raw.Trim();
                if (line == "MODULE")
                {
                    current = new Dictionary<string, string>();
                    modules.Add(current);
                    continue;
                }

                var at = line.IndexOf(" = ", StringComparison.Ordinal);
                if (current != null && at >= 0)
                {
                    current[line.Substring(0, at)] = line.Substring(at + 3);
                }
            }
            return modules;
        }

        private static SavedProceduralWing.Box? Measure(Dictionary<string, string> fields) =>
            SavedProceduralWing.Measure(k => fields.TryGetValue(k, out var v) ? v : null);

        [Fact]
        public void ASavedWacCorporalFinIsItsSavedSizeNotTheDefaultWing()
        {
            var fin = Modules("WAC-Corporal.fin.cfg")[0];
            Assert.Equal("WingProcedural", fin["name"]);

            var box = Measure(fin)!.Value;

            Assert.Equal(0.454546064, box.Size[0], 6);
            Assert.Equal(0.0149999997, box.Size[2], 6);
            /* The chord outline spans the root chord, which is the wider and covers the swept tip. */
            Assert.Equal(0.454586506, box.Size[1], 6);
            Assert.All(box.Size, size => Assert.True(size < 0.5));
        }

        [Fact]
        public void EveryJetTrainerWingIsMeasuredFromItsSavedFieldsOnTheSpanChordThicknessAxes()
        {
            foreach (var wing in Modules("JetTrainer.wings.cfg"))
            {
                var box = Measure(wing)!.Value;
                var length = double.Parse(wing["sharedBaseLength"], System.Globalization.CultureInfo.InvariantCulture);
                var root = double.Parse(wing["sharedBaseWidthRoot"], System.Globalization.CultureInfo.InvariantCulture);
                var tip = double.Parse(wing["sharedBaseWidthTip"], System.Globalization.CultureInfo.InvariantCulture);

                Assert.Equal(length, box.Size[0], 6);
                Assert.Equal(length / 2, box.Center[0], 6);
                Assert.True(box.Size[1] >= Math.Max(root, tip) - 1e-9, "the outline covers the wider chord");
                Assert.Equal(Math.Max(double.Parse(wing["sharedBaseThicknessRoot"], System.Globalization.CultureInfo.InvariantCulture), double.Parse(wing["sharedBaseThicknessTip"], System.Globalization.CultureInfo.InvariantCulture)), box.Size[2], 6);
            }
        }

        [Fact]
        public void ASweptTipWidensTheOutlineAndMovesItsCentreTowardMinusY()
        {
            var swept = Modules("JetTrainer.wings.cfg")[1];
            Assert.Equal("2.21532726", swept["sharedBaseOffsetTip"]);

            var box = Measure(swept)!.Value;

            /* Root chord 2.05 about +0.49, tip chord 0.617 about -2.22: outline from -2.52 to 1.52. */
            Assert.Equal(4.04, box.Size[1], 2);
            Assert.True(box.Center[1] < 0);
        }

        [Fact]
        public void AModuleThatSavedNoSizeLeavesThePrefabBoxToStand()
        {
            Assert.Null(Measure(new Dictionary<string, string>()));
            Assert.Null(Measure(new Dictionary<string, string> { ["sharedBaseLength"] = "0", ["sharedBaseWidthRoot"] = "1", ["sharedBaseWidthTip"] = "1" }));
        }
    }
}
