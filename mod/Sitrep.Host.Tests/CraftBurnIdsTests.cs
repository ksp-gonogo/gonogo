using System.Collections.Generic;
using System.Linq;
using Sitrep.Host.Maneuver;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class CraftBurnIdsTests
    {
        private const string Craft = "aaaa";

        private static PlannedBurn Burn(double ut, double prograde, string? id = null) => new PlannedBurn(id, ut, 0, 0, prograde);

        [Fact]
        public void ABurnKeepsItsIdThroughBeingSavedAndLoadedAgain()
        {
            var ids = new CraftBurnIds();
            ids.For(Craft, new[] { Burn(500, 10, "one"), Burn(900, 20, "two") });

            // The save writes fewer digits than the flown plan holds.
            var saved = ids.For(Craft, new[] { Burn(500.0000000001, 10), Burn(900, 20.0000000001) });
            var reloaded = ids.For(Craft, new[] { Burn(500, 10), Burn(900, 20) });

            Assert.Equal(new[] { "one", "two" }, saved);
            Assert.Equal(saved, reloaded);
        }

        [Fact]
        public void ABurnFirstSeenInASaveKeepsTheIdItWasGivenThere()
        {
            var ids = new CraftBurnIds();

            var first = ids.For(Craft, new[] { Burn(500, 10), Burn(900, 20) });

            Assert.Equal(2, first.Distinct().Count());
            Assert.DoesNotContain("", first);
            Assert.Equal(first, ids.For(Craft, new[] { Burn(500, 10), Burn(900, 20) }));
        }

        [Theory]
        [InlineData(501, 10)]
        [InlineData(500, 10.1)]
        public void AnEditedBurnThatCarriesNoIdIsAnotherBurn(double ut, double prograde)
        {
            var ids = new CraftBurnIds();
            ids.For(Craft, new[] { Burn(500, 10, "one") });

            Assert.NotEqual("one", ids.For(Craft, new[] { Burn(ut, prograde) }).Single());
        }

        [Fact]
        public void AnEditedBurnThatCarriesItsIdIsRememberedAsEdited()
        {
            var ids = new CraftBurnIds();
            ids.For(Craft, new[] { Burn(500, 10, "one") });
            ids.For(Craft, new[] { Burn(700, 30, "one") });

            Assert.Equal("one", ids.For(Craft, new[] { Burn(700, 30) }).Single());
            Assert.NotEqual("one", ids.For(Craft, new[] { Burn(500, 10) }).Single());
        }

        [Fact]
        public void TwoEqualBurnsNeverShareAnId()
        {
            var ids = new CraftBurnIds();
            ids.For(Craft, new[] { Burn(500, 10, "one") });

            var both = ids.For(Craft, new[] { Burn(500, 10), Burn(500, 10, "one") });

            Assert.Equal("one", both[1]);
            Assert.NotEqual("one", both[0]);
        }

        [Fact]
        public void AnotherCraftsEqualBurnHasItsOwnId()
        {
            var ids = new CraftBurnIds();
            ids.For(Craft, new[] { Burn(500, 10, "one") });

            Assert.NotEqual("one", ids.For("bbbb", new[] { Burn(500, 10) }).Single());
        }

        [Fact]
        public void APlanReadAsEmptyWhileItLoadsLosesNoId()
        {
            var ids = new CraftBurnIds();
            ids.For(Craft, new[] { Burn(500, 10, "one") });
            ids.For(Craft, new List<PlannedBurn>());

            Assert.Equal("one", ids.For(Craft, new[] { Burn(500, 10) }).Single());
        }

        [Theory]
        [InlineData(0, 2, 0, true)]
        [InlineData(1, 2, 1, true)]
        [InlineData(2, 2, 2, false)]
        [InlineData(0, 0, 0, false)]
        // The game adds one burn a frame, so a plan still short after that is one with a burn taken out.
        [InlineData(1, 2, 4, false)]
        public void APlanIsStillLoadingWhileItIsShortAndTheGameHasHadTooFewFramesToFillIt(int live, int saved, int frames, bool loading)
        {
            Assert.Equal(loading, SavedPlanLoad.StillLoading(live, saved, frames));
        }
    }
}
