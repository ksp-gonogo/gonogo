using System.Collections.Generic;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The weighted drag cube of a part, made from its cube list the way the game
    /// makes it in flight, because the game's own weighted fields are all zero while
    /// the part sits in the editor.
    /// </summary>
    public class DragCubeBlendTests
    {
        private static float[] Faces(float value) => new[] { value, value, value, value, value, value };

        private static WeightedCube Cube(float weight, float area, float drag, float depth) =>
            new WeightedCube(weight, Faces(area), Faces(drag), Faces(depth));

        [Fact]
        public void AOneCubePartReadsAsThatCube()
        {
            var blend = DragCubeBlend.Blend(new[] { Cube(1f, 2.5f, 0.4f, 1.2f) })!.Value;

            Assert.Equal(Faces(2.5f), blend.Area);
            Assert.Equal(Faces(0.4f), blend.Drag);
            Assert.Equal(Faces(1.2f), blend.Depth);
        }

        [Fact]
        public void CubesAreAveragedByTheirWeights()
        {
            var blend = DragCubeBlend.Blend(new[] { Cube(3f, 4f, 1f, 2f), Cube(1f, 8f, 0f, 6f) })!.Value;

            Assert.Equal(Faces(5f), blend.Area);
            Assert.Equal(Faces(0.75f), blend.Drag);
            Assert.Equal(Faces(3f), blend.Depth);
        }

        [Fact]
        public void ACubeOfWeightZeroTakesNoShare()
        {
            var cubes = new[] { Cube(1f, 2f, 0.5f, 1f), Cube(0f, 72.78f, 9f, 9f) };

            Assert.Equal(Faces(2f), DragCubeBlend.Blend(cubes)!.Value.Area);
        }

        [Fact]
        public void FacesKeepTheirOwnValues()
        {
            var area = new[] { 1f, 2f, 3f, 4f, 5f, 6f };
            var cube = new WeightedCube(2f, area, Faces(0f), Faces(0f));

            Assert.Equal(area, DragCubeBlend.Blend(new[] { cube })!.Value.Area);
        }

        [Fact]
        public void APartWhoseWeightsSumToZeroHasNoBlend()
        {
            Assert.Null(DragCubeBlend.Blend(new[] { Cube(0f, 1f, 1f, 1f) }));
            Assert.Null(DragCubeBlend.Blend(new List<WeightedCube>()));
        }

        [Fact]
        public void ACubeWithoutSixFacesIsLeftOut()
        {
            var torn = new WeightedCube(1f, new[] { 1f }, Faces(1f), Faces(1f));

            Assert.Equal(Faces(2f), DragCubeBlend.Blend(new[] { torn, Cube(1f, 2f, 1f, 1f) })!.Value.Area);
        }

        private static readonly WeightedCube[] One = { new WeightedCube(1f, Faces(1f), Faces(1f), Faces(1f)) };

        [Fact]
        public void APartTheGameGivesNoDragSaysNone()
        {
            Assert.Equal("none", DragCubeBlend.Resolve("cube", true, false, One, null).Model);
            Assert.Equal("none", DragCubeBlend.Resolve("none", false, false, One, null).Model);
            Assert.Null(DragCubeBlend.Resolve("none", false, false, One, null).Cube);
        }

        [Fact]
        public void AProceduralPartIsGivenTheCubeTheGameRendersOrSaysProcedural()
        {
            var drawn = new BlendedCube(Faces(3f), new float[6], new float[6]);

            var got = DragCubeBlend.Resolve("cube", false, true, new List<WeightedCube>(), () => drawn);
            var missing = DragCubeBlend.Resolve("cube", false, true, new List<WeightedCube>(), () => null);

            Assert.Equal("cube", got.Model);
            Assert.Equal(3f, got.Cube!.Value.Area[0]);
            Assert.Equal("procedural", missing.Model);
            Assert.Null(missing.Cube);
        }

        [Fact]
        public void AnAnalyticShapeIsNamedAndHasNoCube()
        {
            Assert.Equal("conic", DragCubeBlend.Resolve("conic", false, false, One, null).Model);
            Assert.Null(DragCubeBlend.Resolve("spherical", false, false, One, null).Cube);
        }

        [Theory]
        [InlineData("cube", false, false)]
        [InlineData("default", false, false)]
        [InlineData("cube", false, true)]
        public void AFigureReadFromTheCubesFollowsTheirWeights(string model, bool none, bool procedural)
        {
            Assert.True(DragCubeBlend.FollowsWeights(model, none, procedural));
        }

        [Theory]
        [InlineData("none", false, false)]
        [InlineData("cube", true, false)]
        [InlineData("cube", true, true)]
        [InlineData("conic", false, false)]
        [InlineData("cylindrical", false, false)]
        [InlineData("spherical", false, false)]
        public void AFigureWithNoCubeReadsTheSameAtAnyWeights(string model, bool none, bool procedural)
        {
            var light = DragCubeBlend.Resolve(model, none, procedural, new[] { Cube(0.2f, 1f, 1f, 1f) }, null);
            var heavy = DragCubeBlend.Resolve(model, none, procedural, new[] { Cube(0.9f, 1f, 1f, 1f) }, null);

            Assert.False(DragCubeBlend.FollowsWeights(model, none, procedural));
            Assert.Equal(light.Model, heavy.Model);
            Assert.Null(light.Cube);
            Assert.Null(heavy.Cube);
        }

        [Fact]
        public void CubesWithNoWeightSayUnweightedAndACubePartSaysCube()
        {
            Assert.Equal("unweighted", DragCubeBlend.Resolve("cube", false, false, new List<WeightedCube>(), null).Model);
            var figure = DragCubeBlend.Resolve("default", false, false, One, null);

            Assert.Equal("cube", figure.Model);
            Assert.NotNull(figure.Cube);
        }

        [Fact]
        public void AParachuteOnThePadTakesItsPackedCubeAlone()
        {
            var cubes = new List<WeightedCube>();
            foreach (var (name, area) in new[] { ("PACKED", 1f), ("SEMIDEPLOYED", 8f), ("DEPLOYED", 70f) })
            {
                var weight = DragCubeBlend.RestingWeight(name, true, false, null) ?? 1f;
                cubes.Add(Cube(weight, area, 1f, 1f));
            }

            Assert.Equal(Faces(1f), DragCubeBlend.Blend(cubes)!.Value.Area);
        }

        [Fact]
        public void PanelsAndFairingsRestAtRetractedAndFairing()
        {
            Assert.Equal(1f, DragCubeBlend.RestingWeight("RETRACTED", false, true, null));
            Assert.Equal(0f, DragCubeBlend.RestingWeight("EXTENDED_A", false, true, null));
            Assert.Equal(1f, DragCubeBlend.RestingWeight("Fairing", false, false, true));
            Assert.Equal(0f, DragCubeBlend.RestingWeight("Clean", false, false, true));
        }

        [Fact]
        public void AnEngineWithNoShroudOnRestsAtItsBareCube()
        {
            Assert.Equal(0f, DragCubeBlend.RestingWeight("Fairing", false, false, false));
            Assert.Equal(1f, DragCubeBlend.RestingWeight("Clean", false, false, false));
        }

        [Fact]
        public void APartWithNoShroudModuleKeepsTheStoredWeights()
        {
            Assert.Null(DragCubeBlend.RestingWeight("Fairing", false, false, null));
            Assert.Null(DragCubeBlend.RestingWeight("Clean", false, false, null));
        }

        [Fact]
        public void ANameNoPresentModuleOwnsKeepsItsStoredWeight()
        {
            Assert.Null(DragCubeBlend.RestingWeight("PACKED", false, true, true));
            Assert.Null(DragCubeBlend.RestingWeight("Default", true, true, true));
        }

        [Fact]
        public void AFlightRowKeepsTheWeightTheGameHolds()
        {
            Assert.Equal(0f, DragCubeBlend.WeightOf("DEPLOYED", 0f, false, true, true, true));
            Assert.Equal(1f, DragCubeBlend.WeightOf("DEPLOYED", 1f, false, true, true, true));
            Assert.Equal(0.4f, DragCubeBlend.WeightOf("EXTENDED_A", 0.4f, false, true, true, true));
            Assert.Equal(0f, DragCubeBlend.WeightOf("Fairing", 0f, false, true, true, true));
        }

        [Fact]
        public void AnEditorRowTakesTheRestingWeight()
        {
            Assert.Equal(0f, DragCubeBlend.WeightOf("DEPLOYED", 1f, true, true, false, null));
            Assert.Equal(1f, DragCubeBlend.WeightOf("Default", 1f, true, true, true, true));
        }
    }
}
