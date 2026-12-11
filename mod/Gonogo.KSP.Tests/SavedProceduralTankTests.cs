using System.Collections.Generic;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class SavedProceduralTankTests
    {
        private static double[]? Size(Dictionary<string, string> fields) =>
            SavedProceduralTank.Size(k => fields.TryGetValue(k, out var v) ? v : null);

        [Fact]
        public void EachSavedShapeIsAsWideAsItsWidestDiameterAndAsLongAsItsLength()
        {
            var shapes = SavedProceduralWingTests.Modules("PPShapes.shapes.cfg");

            Assert.Equal(new[] { "ProceduralShapeCone", "ProceduralShapePill", "ProceduralShapeBezierCone", "ProceduralShapePolygon" }, shapes.ConvertAll(m => m["name"]));
            Assert.Equal(new[] { 1.25, 1.5, 1.25 }, Size(shapes[0]));
            Assert.Equal(new[] { 1.25, 2.0, 1.25 }, Size(shapes[1]));
            Assert.Equal(new[] { 2.0, 1.5, 2.0 }, Size(shapes[2]));
            Assert.Equal(new[] { 2.0, 1.5, 2.0 }, Size(shapes[3]));
        }

        [Fact]
        public void AShapeThatSavedNoSizeLeavesThePrefabBoxToStand()
        {
            Assert.Null(Size(new Dictionary<string, string>()));
            Assert.Null(Size(new Dictionary<string, string> { ["length"] = "1.5" }));
        }
    }
}
