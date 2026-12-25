using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Propagation;
using Xunit;

namespace Sitrep.Propagation.Tests
{
    public class BodyHierarchyTests
    {
        private static SystemBody[] Table(params int[] parents)
        {
            var bodies = new SystemBody[parents.Length];
            for (var i = 0; i < parents.Length; i++)
            {
                bodies[i] = new SystemBody(parents[i], null);
            }
            return bodies;
        }

        // 0 is the star, 1 and 2 its planets, 3 and 4 moons of 1, 5 a moon of 4.
        private static readonly SystemBody[] System = Table(-1, 0, 0, 1, 1, 4);

        [Theory]
        [InlineData(3, 3, new int[0], new int[0])]
        [InlineData(0, 5, new int[0], new[] { 1, 4, 5 })]
        [InlineData(5, 0, new[] { 5, 4, 1 }, new int[0])]
        [InlineData(5, 3, new[] { 5, 4 }, new[] { 3 })]
        [InlineData(3, 5, new[] { 3 }, new[] { 4, 5 })]
        [InlineData(2, 5, new[] { 2 }, new[] { 1, 4, 5 })]
        public void ThePathClimbsToTheBodyBothHangFromAndGoesDownAgain(int from, int to, int[] climb, int[] descend)
        {
            Assert.True(BodyHierarchy.TryPathBetween(from, to, System, out var up, out var down));
            Assert.Equal(climb, up);
            Assert.Equal(descend, down);
        }

        public static TheoryData<int, int, SystemBody[]?> NoPath => new TheoryData<int, int, SystemBody[]?>
        {
            { 0, 1, null },
            { -1, 1, System },
            { 1, 6, System },
            { 1, 3, Table(-1, 0, -1, 2) },
            { 0, 2, Table(-1, 2, 1) },
            { 0, 1, Table(-1, 1) },
            { 0, 1, Table(-1, 7) },
        };

        [Theory]
        [MemberData(nameof(NoPath))]
        public void TwoSystemsALoopOrAParentOffTheTableHaveNoPathAndLeaveBothListsEmpty(int from, int to, SystemBody[]? bodies)
        {
            Assert.False(BodyHierarchy.TryPathBetween(from, to, bodies, out var up, out var down));
            Assert.Empty(up);
            Assert.Empty(down);
        }
    }
}
