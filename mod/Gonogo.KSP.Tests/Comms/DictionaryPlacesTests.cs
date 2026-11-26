using System.Collections.Generic;
using System.Linq;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// A dictionary's places as <see cref="DictionaryPlaces"/> reads them, checked
    /// against what the dictionary then does: the order it enumerates in, and the
    /// place each entry added next lands in. The runtime these run on has the
    /// underscore layout; <see cref="GameRuntimeLayout"/> stands in for the one the
    /// game's runtime ships, whose field names and plain chain were read off its
    /// own <c>mscorlib</c>.
    /// </summary>
    public class DictionaryPlacesTests
    {
        /// <summary>A dictionary subclass, as the game's network node is one.</summary>
        private sealed class Node : Dictionary<string, int>
        {
        }

        private static string?[] Keys(object dictionary) =>
            DictionaryPlaces.Read(dictionary)!.Keys.Select(k => (string?)k).ToArray();

        [Fact]
        public void AnUntouchedDictionaryHoldsItsKeysInTheOrderAddedWithNoEmptyPlace()
        {
            var d = new Node { ["a"] = 1, ["b"] = 2, ["c"] = 3 };
            var places = DictionaryPlaces.Read(d)!;
            Assert.Equal(new[] { "a", "b", "c" }, places.Keys);
            Assert.Empty(places.Free);
        }

        [Fact]
        public void AnEmptyDictionaryHasNoPlaces()
        {
            var places = DictionaryPlaces.Read(new Node())!;
            Assert.Empty(places.Keys);
            Assert.Empty(places.Free);
        }

        [Fact]
        public void RemovedEntriesLeaveEmptyPlacesGivenOutMostRecentlyFreedFirst()
        {
            var d = new Node { ["a"] = 1, ["b"] = 2, ["c"] = 3, ["d"] = 4 };
            d.Remove("b");
            d.Remove("d");
            d.Remove("a");
            var places = DictionaryPlaces.Read(d)!;
            Assert.Equal(new string?[] { null, null, "c", null }, places.Keys);
            Assert.Equal(new[] { 0, 3, 1 }, places.Free);
        }

        [Fact]
        public void TheDictionaryPutsEachEntryAddedNextInThePlaceTheReadNamed()
        {
            var d = new Node { ["a"] = 1, ["b"] = 2, ["c"] = 3, ["d"] = 4, ["e"] = 5 };
            d.Remove("d");
            d.Remove("a");
            d.Remove("c");
            var before = DictionaryPlaces.Read(d)!;
            var expected = before.Keys.Select(k => (string?)k).ToList();
            var added = new[] { "p", "q", "r", "s" };
            for (var i = 0; i < added.Length; i++)
            {
                if (i < before.Free.Count)
                {
                    expected[before.Free[i]] = added[i];
                }
                else
                {
                    expected.Add(added[i]);
                }

                d[added[i]] = 0;
            }

            Assert.Equal(expected, Keys(d));
            Assert.Equal(expected.Where(k => k != null), d.Keys);
            Assert.Empty(DictionaryPlaces.Read(d)!.Free);
        }

        [Fact]
        public void EnumerationFollowsThePlacesThroughAnyRunOfRemovalsAndAdditions()
        {
            var d = new Node();
            var random = new System.Random(2098);
            for (var step = 0; step < 400; step++)
            {
                var key = "k" + random.Next(12);
                if (!d.Remove(key))
                {
                    d[key] = step;
                }

                var places = DictionaryPlaces.Read(d);
                Assert.NotNull(places);
                Assert.Equal(d.Keys, places!.Keys.Where(k => k != null).Select(k => (string)k!));
                Assert.Equal(places.Keys.Count(k => k == null), places.Free.Count);
            }
        }

        [Fact]
        public void AClearedDictionaryStartsItsPlacesAgain()
        {
            var d = new Node { ["a"] = 1, ["b"] = 2 };
            d.Remove("a");
            d.Clear();
            d["z"] = 1;
            Assert.Equal(new[] { "z" }, Keys(d));
        }

        /// <summary>The fields of the dictionary the game's runtime ships, with its plain chain of empty places.</summary>
        private sealed class GameRuntimeLayout
        {
            private struct Entry
            {
                public int hashCode;
                public int next;
                public string key;
                public int value;
            }

#pragma warning disable CS0414, IDE0052
            private Entry[]? entries;
            private int count;
            private int freeList = -1;
            private int freeCount;
#pragma warning restore CS0414, IDE0052

            public static GameRuntimeLayout Of(params string?[] keys)
            {
                var d = new GameRuntimeLayout { entries = new Entry[keys.Length + 2], count = keys.Length };
                for (var i = 0; i < keys.Length; i++)
                {
                    d.entries[i] = new Entry { hashCode = keys[i] == null ? -1 : 7, next = -1, key = keys[i]!, value = i };
                }

                return d;
            }

            /// <summary>Chains the empty places in the order given, the first the next to be filled.</summary>
            public GameRuntimeLayout Freed(params int[] order)
            {
                freeCount = order.Length;
                freeList = order.Length == 0 ? -1 : order[0];
                for (var i = 0; i < order.Length; i++)
                {
                    entries![order[i]].next = i + 1 < order.Length ? order[i + 1] : -1;
                }

                return this;
            }

            public GameRuntimeLayout WithFreeCount(int value)
            {
                freeCount = value;
                return this;
            }
        }

        [Fact]
        public void TheGameRuntimesLayoutIsReadWithItsPlainChain()
        {
            var places = DictionaryPlaces.Read(GameRuntimeLayout.Of(null, "b", null, "d", null).Freed(2, 4, 0))!;
            Assert.Equal(new string?[] { null, "b", null, "d", null }, places.Keys);
            Assert.Equal(new[] { 2, 4, 0 }, places.Free);
        }

        [Fact]
        public void PlacesThatDoNotAgreeWithTheChainAreNotRead()
        {
            Assert.Null(DictionaryPlaces.Read(GameRuntimeLayout.Of(null, "b", null).Freed(0)));
            Assert.Null(DictionaryPlaces.Read(GameRuntimeLayout.Of(null, "b", null).Freed(0, 1)));
            Assert.Null(DictionaryPlaces.Read(GameRuntimeLayout.Of("a", "b").WithFreeCount(1)));
        }

        [Fact]
        public void AnObjectWithNoSuchFieldsIsNotRead()
        {
            Assert.Null(DictionaryPlaces.Read(new List<string> { "a" }));
            Assert.Null(DictionaryPlaces.Read(null));
        }
    }
}
