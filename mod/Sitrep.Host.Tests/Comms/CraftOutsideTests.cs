using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Sitrep.Propagation;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    public class CraftOutsideTests
    {
        private static readonly OrbitElements Orbit = new OrbitElements(700_000.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 3.5316e12);

        private static Dictionary<string, object?> Kerbal(string id, string? parent, bool? near = null)
        {
            var kerbal = new Dictionary<string, object?> { ["kerbalVesselId"] = id, ["name"] = id + " Kerman" };
            if (parent != null)
            {
                kerbal["parentVesselId"] = parent;
            }
            if (near != null)
            {
                kerbal[VesselViewProvider.EvaNearParentKey] = near;
            }
            return kerbal;
        }

        private static KspSnapshot Capture(object?[]? loaded, params object?[] onRails)
        {
            var values = new Dictionary<string, object?> { [VesselViewProvider.EvaUnloadedKey] = onRails.ToList() };
            if (loaded != null)
            {
                values["evaCrew"] = loaded.ToList();
            }
            return new KspSnapshot { Ut = 100.0, Values = values };
        }

        private static Dictionary<string, Dictionary<string, object?>> Listed(KspSnapshot capture, params string[] craft)
        {
            var roster = craft.ToDictionary(id => "vessel:" + id, _ => new Dictionary<string, object?>());
            CraftOutside.List(capture, roster);
            return roster;
        }

        private static CraftState Said(string id, double ut, IReadOnlyDictionary<string, object?> entry, bool exists = true) =>
            exists
                ? CraftState.Orbiting("vessel:" + id, ut, 1, Orbit, null, null, true, new Dictionary<string, CraftLink>()).Listed(entry)
                : CraftState.Gone("vessel:" + id, ut, roster: entry);

        private static string[] Outside(Dictionary<string, object?> entry) =>
            CraftOutside.Of(entry)!.Select(kerbal => kerbal.Member.KerbalVesselId!).ToArray();

        private static readonly CraftOutside.Loaded PodFlown = CraftOutside.LoadedNow("vessel:pod", new string[0], new string[0]);

        [Fact]
        public void EachKerbalIsListedOnTheCraftTheyLeftAndACraftNobodyLeftListsNobody()
        {
            var roster = Listed(Capture(new object?[] { Kerbal("jeb", "pod") }, Kerbal("val", "far")), "pod", "far", "probe", "jeb", "val");

            Assert.Equal(new[] { "jeb" }, Outside(roster["vessel:pod"]));
            Assert.Equal(new[] { "val" }, Outside(roster["vessel:far"]));
            Assert.Empty(Outside(roster["vessel:probe"]));
            Assert.Empty(Outside(roster["vessel:jeb"]));
        }

        [Fact]
        public void AKerbalWhoseCraftIsUnknownOrGoneSpeaksForThemself()
        {
            var roster = Listed(Capture(new object?[] { Kerbal("jeb", null), Kerbal("bob", "gone") }), "pod", "jeb", "bob");

            Assert.Equal(new[] { "jeb" }, Outside(roster["vessel:jeb"]));
            Assert.Equal(new[] { "bob" }, Outside(roster["vessel:bob"]));
            Assert.Empty(Outside(roster["vessel:pod"]));
        }

        [Fact]
        public void ACaptureThatCannotSayWhoIsOutsideSaysNothingOfAnyCraft()
        {
            Assert.Null(CraftOutside.Of(Listed(Capture(null), "pod")["vessel:pod"]));
        }

        [Fact]
        public void ACentreThatHasHeardNoCraftSayWhoIsOutsideKnowsNothingRatherThanNobody()
        {
            var silent = Said("pod", 1, new Dictionary<string, object?>());
            var nobody = Said("pod", 1, Listed(Capture(new object?[0]), "pod")["vessel:pod"]);

            Assert.Null(CraftOutside.KnownFrom(new CraftState[0], _ => false, PodFlown));
            Assert.Null(CraftOutside.KnownFrom(new[] { silent }, _ => false, PodFlown));
            Assert.Equal(0, CraftOutside.KnownFrom(new[] { nobody }, _ => false, PodFlown)!.Count);
        }

        [Fact]
        public void AKerbalTwoCraftListIsAsTheNewerNewsHasThem()
        {
            var older = Said("jeb", 10, Listed(Capture(new object?[] { Kerbal("jeb", null) }), "jeb")["vessel:jeb"]);
            var newer = Said("pod", 20, Listed(Capture(new object?[] { Kerbal("jeb", "pod") }), "pod")["vessel:pod"]);

            foreach (var said in new[] { new[] { older, newer }, new[] { newer, older } })
            {
                var member = Assert.Single(CraftOutside.KnownFrom(said, _ => false, PodFlown)!.Kerbals);
                Assert.Equal("pod", member.ParentVesselId);
            }
        }

        [Fact]
        public void ACraftKnownToBeGoneListsNobody()
        {
            var entry = Listed(Capture(new object?[] { Kerbal("jeb", "pod") }), "pod")["vessel:pod"];

            Assert.Equal(0, CraftOutside.KnownFrom(new[] { Said("pod", 1, entry, exists: false) }, _ => false, PodFlown)!.Count);
            Assert.Equal(0, CraftOutside.KnownFrom(new[] { Said("pod", 1, entry) }, id => id == "vessel:pod", PodFlown)!.Count);
        }

        [Theory]
        [InlineData("vessel:pod", "", true)]
        [InlineData("vessel:other", "pod", true)]
        [InlineData("vessel:other", "", false)]
        [InlineData("vessel:jeb", "", true)]
        public void AKerbalBesideTheirCraftIsLoadedWheneverThatCraftIs(string active, string inRange, bool loaded)
        {
            var said = Said("pod", 1, Listed(Capture(new object?[] { Kerbal("jeb", "pod", near: true) }), "pod")["vessel:pod"]);
            var now = CraftOutside.LoadedNow(active, inRange.Split(',', StringSplitOptions.RemoveEmptyEntries), new string[0]);

            Assert.Equal(loaded, Assert.Single(CraftOutside.KnownFrom(new[] { said }, _ => false, now)!.Kerbals).Loaded);
        }

        [Fact]
        public void AKerbalWhoDriftedAwayIsNotLoadedWithTheirCraft()
        {
            var said = Said("pod", 1, Listed(Capture(new object?[0], Kerbal("jeb", "pod", near: false)), "pod")["vessel:pod"]);

            Assert.False(Assert.Single(CraftOutside.KnownFrom(new[] { said }, _ => false, PodFlown)!.Kerbals).Loaded);
        }

        [Fact]
        public void AKerbalWhoSpeaksForThemselfIsLoadedUnlessTheGameListsThemAsNot()
        {
            var said = Said("jeb", 1, Listed(Capture(new object?[] { Kerbal("jeb", null) }), "jeb")["vessel:jeb"]);
            bool With(params string[] onRails) => Assert.Single(CraftOutside.KnownFrom(
                new[] { said }, _ => false, CraftOutside.LoadedNow("vessel:pod", new string[0], onRails))!.Kerbals).Loaded;

            Assert.True(With());
            Assert.False(With("jeb"));
        }

        [Fact]
        public void AStateThatDoesNotSayKeepsWhoWasOutsideBefore()
        {
            var before = Listed(Capture(new object?[] { Kerbal("jeb", "pod") }), "pod")["vessel:pod"];
            var unsaid = new Dictionary<string, object?> { ["name"] = "pod" };
            var nobody = Listed(Capture(new object?[0]), "pod")["vessel:pod"];

            Assert.Equal(new[] { "jeb" }, CraftOutside.Of(RosterFacts.KeptWhereUnsaid(unsaid, before, CraftOutside.Fact))!
                .Select(kerbal => kerbal.Member.KerbalVesselId));
            Assert.Same(nobody, RosterFacts.KeptWhereUnsaid(nobody, before, CraftOutside.Fact));
        }

        [Fact]
        public void TheRosterIsAddressedToEachCentreAndNotHeldAtHome()
        {
            var channel = Assert.Single(ContactPlanSource.Channels(), c => c.Topic == VesselViewProvider.EvaCrewTopic);

            Assert.True(channel.Addressed);
            Assert.False(channel.HeldAtHome);
            Assert.Equal(DelayRole.Delayed, channel.Delay);
        }
    }
}
