using Sitrep.Contract;
using Xunit;

namespace Sitrep.Contract.Tests
{
    public class CommsRouteHopPositionsTests
    {
        [Fact]
        public void A_hop_built_without_positions_has_none_and_one_built_with_them_keeps_them()
        {
            var without = new CommsRouteHop(10.0, false);
            var with = new CommsRouteHop(
                10.0, false, null, null, CommsDirection.Both, CommsDirection.None, new Vector3d(1, 2, 3), null);

            Assert.Null(without.FromWorldPosition);
            Assert.Null(without.ToWorldPosition);
            Assert.Equal(new Vector3d(1, 2, 3), with.FromWorldPosition);
            Assert.Null(with.ToWorldPosition);
        }
    }
}
