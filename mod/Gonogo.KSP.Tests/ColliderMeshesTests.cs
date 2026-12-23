using System;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class ColliderMeshesTests
    {
        [Fact]
        public void A_box_is_its_eight_corners_about_its_centre()
        {
            var (positions, triangles) = ColliderMeshes.Box(new[] { 1f, 2f, 3f }, new[] { 2f, 4f, 6f });

            Assert.Equal(24, positions.Length);
            Assert.Equal(36, triangles.Length);
            for (var i = 0; i < 8; i++)
            {
                Assert.Equal(1f, Math.Abs(positions[i * 3] - 1f), 5);
                Assert.Equal(2f, Math.Abs(positions[i * 3 + 1] - 2f), 5);
                Assert.Equal(3f, Math.Abs(positions[i * 3 + 2] - 3f), 5);
            }
        }

        [Theory]
        [InlineData(0)]
        [InlineData(1)]
        [InlineData(2)]
        public void A_capsule_reaches_its_height_along_its_axis_and_its_radius_across(int direction)
        {
            var (positions, triangles) = ColliderMeshes.Capsule(new[] { 0f, 0f, 0f }, 0.5f, 3f, direction);

            var reach = new float[3];
            for (var i = 0; i < positions.Length; i++)
            {
                reach[i % 3] = Math.Max(reach[i % 3], Math.Abs(positions[i]));
            }
            for (var axis = 0; axis < 3; axis++)
            {
                Assert.Equal(axis == direction ? 1.5f : 0.5f, reach[axis], 5);
            }
            Assert.All(triangles, index => Assert.InRange(index, 0, positions.Length / 3 - 1));
        }

        [Fact]
        public void A_capsule_no_taller_than_it_is_wide_is_a_sphere()
        {
            var (positions, _) = ColliderMeshes.Capsule(new[] { 0f, 0f, 0f }, 2f, 4f, 1);

            for (var i = 0; i < positions.Length; i += 3)
            {
                var r = Math.Sqrt(positions[i] * positions[i] + positions[i + 1] * positions[i + 1] + positions[i + 2] * positions[i + 2]);
                Assert.Equal(2.0, r, 4);
            }
        }

        [Theory]
        [InlineData(false, false, false, true)]
        [InlineData(false, true, true, true)]
        [InlineData(true, false, true, false)]
        [InlineData(true, false, false, false)]
        [InlineData(true, true, true, true)]
        [InlineData(true, true, false, false)]
        public void A_trigger_is_solid_only_as_a_parts_main_collider_in_the_editor(bool trigger, bool mainCollider, bool inEditor, bool solid)
        {
            Assert.Equal(solid, ColliderMeshes.IsSolid(trigger, mainCollider, inEditor));
        }
    }
}
