using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class ReceivedRoutesKeptSavesTests
    {
        [Fact]
        public void OnlyTheNewestSavesKeepTheirRoutes()
        {
            var routes = new ReceivedRoutes();
            for (var save = 0; save <= ReceivedRoutes.MostSavesKept; save++)
            {
                routes.KeepFor("save-" + save);
            }

            Assert.False(routes.HasKept("save-0"));
            Assert.True(routes.HasKept("save-1"));
            Assert.True(routes.HasKept("save-" + ReceivedRoutes.MostSavesKept));
        }
    }
}
