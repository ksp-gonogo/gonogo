using Xunit;

namespace Sitrep.Host.Tests
{
    public class AerodynamicsReportTests
    {
        [Fact]
        public void TheGamesOwnAerodynamicsAreStockWhileItsDragActs()
        {
            Assert.Equal("stock", AerodynamicsReport.IdFor("stock", true));
        }

        [Fact]
        public void ADragTheGameNoLongerAppliesWithNoModelIsUnmodelledAndNeverStock()
        {
            Assert.Equal("unmodelled", AerodynamicsReport.IdFor("stock", false));
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public void AModelAModRegisteredIsPublishedUnderItsOwnId(bool stockDragApplies)
        {
            Assert.Equal("far", AerodynamicsReport.IdFor("far", stockDragApplies));
        }
    }
}
