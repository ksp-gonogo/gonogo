using System.Linq;
using Sitrep.Host.CommandCentres;
using Xunit;

namespace Sitrep.Host.Tests.CommandCentres
{
    public class HomeCentreIdsTests
    {
        /// <summary>
        /// Who is home is the home-command claimant's answer, never the mint's, so a
        /// station's id is the same whether or not it carries the flag.
        /// </summary>
        [Fact]
        public void TheIsKscFlag_ChangesNoId()
        {
            var flagged = HomeCentreIds.Mint(new[]
            {
                new HomeNodeFacts(false, "Woomerang Station"),
                new HomeNodeFacts(true, "Kerbal Space Center"),
                new HomeNodeFacts(false, null),
            });
            var unflagged = HomeCentreIds.Mint(new[]
            {
                new HomeNodeFacts(false, "Woomerang Station"),
                new HomeNodeFacts(false, "Kerbal Space Center"),
                new HomeNodeFacts(false, null),
            });

            Assert.Equal(
                new[] { "ground:Woomerang Station", "ground:Kerbal Space Center", "ground:unknown" },
                flagged);
            Assert.Equal(unflagged, flagged);
        }

        /// <summary>
        /// The comms-mod shape: every configured station is flagged. Each still mints
        /// its own id, where a flag-driven mint once gave them all one and all but the
        /// first vanished at the registry.
        /// </summary>
        [Fact]
        public void EveryHomeFlagged_AllAreDistinct()
        {
            var homes = new[]
            {
                new HomeNodeFacts(true, "DSS 14 - Goldstone"),
                new HomeNodeFacts(true, "DSS 43 - Canberra"),
                new HomeNodeFacts(true, "DSS 63 - Madrid"),
                new HomeNodeFacts(true, "Cape Canaveral"),
            };

            var ids = HomeCentreIds.Mint(homes);

            Assert.Equal(
                new[] { "ground:DSS 14 - Goldstone", "ground:DSS 43 - Canberra", "ground:DSS 63 - Madrid", "ground:Cape Canaveral" },
                ids);
        }

        [Fact]
        public void EveryHomeFlagged_NoneDropsAtTheRegistry()
        {
            var homes = new[]
            {
                new HomeNodeFacts(true, "DSS 14 - Goldstone"),
                new HomeNodeFacts(true, "DSS 43 - Canberra"),
                new HomeNodeFacts(true, "DSS 63 - Madrid"),
            };
            var ids = HomeCentreIds.Mint(homes);
            var registry = new CommandCentreRegistry();
            registry.RegisterSource(new FakeCommandCentreSource(
                "stock-home", ids.Select(id => (Sitrep.Contract.ICommandCentre)new FakeCommandCentre(id)).ToArray()));

            Assert.Equal(3, registry.EnumerateActive().Count);
            Assert.Empty(registry.Collisions);
        }

        [Fact]
        public void SharedNames_AreSuffixedByPosition_WhateverOrderTheyArriveIn()
        {
            var west = new HomeNodeFacts(false, "Relay", latitude: 0.0, longitude: -10.0);
            var east = new HomeNodeFacts(false, "Relay", latitude: 0.0, longitude: 10.0);
            var north = new HomeNodeFacts(false, "Relay", latitude: 40.0, longitude: 0.0);

            var forward = HomeCentreIds.Mint(new[] { west, east, north });
            var reversed = HomeCentreIds.Mint(new[] { north, east, west });

            Assert.Equal(new[] { "ground:Relay", "ground:Relay#2", "ground:Relay#3" }, forward);
            Assert.Equal(new[] { "ground:Relay#3", "ground:Relay#2", "ground:Relay" }, reversed);
        }

        [Fact]
        public void ASuffix_NeverTakesAnIdAnotherHomeMintsOnItsOwnName()
        {
            var ids = HomeCentreIds.Mint(new[]
            {
                new HomeNodeFacts(false, "Relay", latitude: 0.0),
                new HomeNodeFacts(false, "Relay", latitude: 1.0),
                new HomeNodeFacts(false, "Relay#2"),
            });

            Assert.Equal(new[] { "ground:Relay", "ground:Relay#3", "ground:Relay#2" }, ids);
            Assert.Equal(ids.Length, ids.Distinct().Count());
        }

        /// <summary>A centre shown under a name that is not its id, as a launch site is under its localised one.</summary>
        private sealed class ShownAs : Sitrep.Contract.ICommandCentre
        {
            public ShownAs(string id, string shown, Sitrep.Contract.CommandCentreKind kind = Sitrep.Contract.CommandCentreKind.GroundStation)
            {
                Id = id;
                DisplayName = shown;
                Kind = kind;
            }

            public string Id { get; }
            public string DisplayName { get; }
            public Sitrep.Contract.CommandCentreKind Kind { get; }
            public int? BodyIndex => null;
            public double? Latitude => null;
            public double? Longitude => null;
            public bool IsActiveNow() => true;
        }

        [Fact]
        public void ARoutesHopNamesAStationByItsCentresIdAndNeverByTheNameItIsShownUnder()
        {
            var ids = HomeCentreIds.HopIds(new[]
            {
                new System.Collections.Generic.KeyValuePair<string, Sitrep.Contract.ICommandCentre>(
                    "desert", new ShownAs("ground:Kerbin: Desert Launch Facility", "Dessert Launch Facility")),
                new System.Collections.Generic.KeyValuePair<string, Sitrep.Contract.ICommandCentre>(
                    "ksc", new ShownAs("ground:Kerbin: KSC", "Kerbin: KSC")),
                new System.Collections.Generic.KeyValuePair<string, Sitrep.Contract.ICommandCentre>(
                    "crew", new ShownAs("vessel:abc", "Station One", Sitrep.Contract.CommandCentreKind.CrewedVessel)),
            });

            Assert.Equal("Kerbin: Desert Launch Facility", ids["desert"]);
            Assert.Equal("Kerbin: KSC", ids["ksc"]);
            Assert.False(ids.ContainsKey("crew"));
        }

        [Fact]
        public void ABareIdJoinsBackOntoItsCentreWithThePrefix()
        {
            Assert.Equal("Kerbin: KSC", HomeCentreIds.Bare("ground:Kerbin: KSC"));
            Assert.Equal("Kerbin: KSC", HomeCentreIds.Bare("Kerbin: KSC"));
            Assert.Equal("ground:Kerbin: KSC", HomeCentreIds.GroundPrefix + HomeCentreIds.Bare("ground:Kerbin: KSC"));
        }

        [Fact]
        public void AHomeNamedFromItsNodeAloneGoesByTheSameIdItsCentreIsMintedWith()
        {
            var minted = HomeCentreIds.Mint(new[] { new HomeNodeFacts(true, "Kerbin: KSC"), new HomeNodeFacts(false, "Kerbin: Desert Launch Facility") });

            Assert.Equal(HomeCentreIds.Bare(minted[0]), HomeCentreIds.HomeNodeId("Kerbin: KSC", "#autoLOC_6002159"));
            Assert.Equal(HomeCentreIds.Bare(minted[1]), HomeCentreIds.HomeNodeId("Kerbin: Desert Launch Facility", "Dessert Launch Facility"));
        }

        [Fact]
        public void AHomeWithNoNodeNameFallsBackToItsDisplayNameAndThenToHome()
        {
            Assert.Equal("Shown", HomeCentreIds.HomeNodeId("", "Shown"));
            Assert.Equal("home", HomeCentreIds.HomeNodeId(null, null));
        }
    }
}
