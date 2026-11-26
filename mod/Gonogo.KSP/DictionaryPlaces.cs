using System;
using System.Collections.Generic;
using System.Reflection;

namespace Gonogo.KSP
{
    /// <summary>
    /// The places of a <see cref="Dictionary{TKey,TValue}"/>: its keys in the
    /// order it enumerates them, with the places no entry holds, and those empty
    /// places in the order it gives them to the entries added next.
    /// </summary>
    public sealed class DictionaryPlaceOrder
    {
        /// <summary>The key at each place, null for a place holding no entry.</summary>
        public IReadOnlyList<object?> Keys = new List<object?>();

        /// <summary>The empty places, the one the next added entry takes first. An entry added when none is left takes a new place after the last.</summary>
        public IReadOnlyList<int> Free = new List<int>();
    }

    /// <summary>
    /// Reads a dictionary's places off its private fields. A dictionary keeps a
    /// removed entry's place on a chain and hands the most recently freed one to
    /// the next entry added, so the order it enumerates in after removals and
    /// additions cannot be told from its keys alone.
    ///
    /// <para>Two layouts are read. The one the game's runtime ships names its
    /// fields <c>entries</c>, <c>count</c>, <c>freeList</c> and <c>freeCount</c>,
    /// marks an empty place with a hash code of -1 and chains the empty places
    /// through <c>next</c> as plain indices. Current .NET prefixes the names with
    /// an underscore and stores an empty place's <c>next</c> as -3 less the index
    /// it points to. A plain index is never below -1 and an encoded one is never
    /// above -2, so each entry says which it is.</para>
    /// </summary>
    public static class DictionaryPlaces
    {
        private sealed class Layout
        {
            public FieldInfo Entries = null!;
            public FieldInfo Count = null!;
            public FieldInfo FreeList = null!;
            public FieldInfo FreeCount = null!;
            public FieldInfo Next = null!;
            public FieldInfo HashCode = null!;
            public FieldInfo Key = null!;
        }

        private static readonly Dictionary<Type, Layout?> Layouts = new Dictionary<Type, Layout?>();

        private const BindingFlags Declared = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public | BindingFlags.DeclaredOnly;

        /// <summary>The dictionary's places, or null where its fields are not the ones either layout names or do not agree with each other.</summary>
        public static DictionaryPlaceOrder? Read(object? dictionary)
        {
            if (dictionary == null)
            {
                return null;
            }

            var layout = LayoutOf(dictionary.GetType());
            if (layout == null)
            {
                return null;
            }

            try
            {
                return ReadWith(layout, dictionary);
            }
            catch (Exception)
            {
                return null;
            }
        }

        private static DictionaryPlaceOrder? ReadWith(Layout layout, object dictionary)
        {
            var entries = layout.Entries.GetValue(dictionary) as Array;
            var count = (int)layout.Count.GetValue(dictionary)!;
            var freeList = (int)layout.FreeList.GetValue(dictionary)!;
            var freeCount = (int)layout.FreeCount.GetValue(dictionary)!;
            if (entries == null)
            {
                return count == 0 ? new DictionaryPlaceOrder() : null;
            }

            if (count < 0 || count > entries.Length || freeCount < 0 || freeCount > count)
            {
                return null;
            }

            var keys = new List<object?>(count);
            var next = new int[count];
            var empty = new bool[count];
            var empties = 0;
            for (var i = 0; i < count; i++)
            {
                var entry = entries.GetValue(i)!;
                next[i] = (int)layout.Next.GetValue(entry)!;
                empty[i] = next[i] < -1 || (layout.HashCode.GetValue(entry) is int hash && hash < 0);
                keys.Add(empty[i] ? null : layout.Key.GetValue(entry));
                if (empty[i])
                {
                    empties++;
                }
            }

            if (empties != freeCount)
            {
                return null;
            }

            var free = new List<int>(freeCount);
            var at = freeCount == 0 ? -1 : freeList;
            for (var step = 0; step < freeCount; step++)
            {
                if (at < 0 || at >= count || !empty[at])
                {
                    return null;
                }

                /* A place met twice would be a chain that loops, so it is spent as it is walked. */
                empty[at] = false;
                free.Add(at);
                at = next[at] < -1 ? -3 - next[at] : next[at];
            }

            return at == -1 ? new DictionaryPlaceOrder { Keys = keys, Free = free } : null;
        }

        private static Layout? LayoutOf(Type type)
        {
            lock (Layouts)
            {
                if (!Layouts.TryGetValue(type, out var layout))
                {
                    layout = FindLayout(type);
                    Layouts[type] = layout;
                }

                return layout;
            }
        }

        private static Layout? FindLayout(Type type)
        {
            for (var t = type; t != null; t = t.BaseType)
            {
                foreach (var prefix in new[] { "", "_" })
                {
                    var entries = t.GetField(prefix + "entries", Declared);
                    var count = t.GetField(prefix + "count", Declared);
                    var freeList = t.GetField(prefix + "freeList", Declared);
                    var freeCount = t.GetField(prefix + "freeCount", Declared);
                    var entry = entries?.FieldType.GetElementType();
                    var next = entry?.GetField("next", Declared);
                    var hashCode = entry?.GetField("hashCode", Declared);
                    var key = entry?.GetField("key", Declared);
                    if (entries == null || count == null || freeList == null || freeCount == null || next == null || hashCode == null || key == null)
                    {
                        continue;
                    }

                    if (count.FieldType != typeof(int) || freeList.FieldType != typeof(int) || freeCount.FieldType != typeof(int) || next.FieldType != typeof(int))
                    {
                        continue;
                    }

                    return new Layout { Entries = entries, Count = count, FreeList = freeList, FreeCount = freeCount, Next = next, HashCode = hashCode, Key = key };
                }
            }

            return null;
        }
    }
}
