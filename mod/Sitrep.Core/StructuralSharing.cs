using System;
using System.Collections.Generic;

namespace Sitrep.Core
{
    /// <summary>
    /// Copies a payload so that it holds the parts of an earlier copy that did not
    /// move, for a channel whose readings are kept in numbers: a career whose funds
    /// moved then costs a balance and the containers above it, not a second career.
    /// </summary>
    internal static class StructuralSharing
    {
        private const int MaxDepth = 64;

        /// <summary>
        /// <paramref name="earlier"/> itself when <paramref name="offered"/> describes
        /// the same value, else a copy of <paramref name="offered"/> built from the
        /// parts of <paramref name="earlier"/> that are equal. Neither argument is
        /// written to. Dictionaries, lists and arrays are copied, so an edit the
        /// producer makes to them afterwards does not reach the copy; any other object
        /// is held as it was offered. List entries are matched by position.
        /// </summary>
        public static object? Keep(object? earlier, object? offered) => Keep(earlier, offered, 0);

        private static object? Keep(object? earlier, object? offered, int depth)
        {
            if (depth <= MaxDepth && offered is Dictionary<string, object?> map && map.GetType() == typeof(Dictionary<string, object?>))
            {
                return KeepMap(earlier as Dictionary<string, object?>, map, depth);
            }
            if (depth <= MaxDepth && offered is List<object?> list)
            {
                return KeepList(earlier as List<object?>, list, depth);
            }
            if (StructuralEquality.Equal(earlier, offered))
            {
                return earlier;
            }
            return offered switch
            {
                Array array => array.Clone(),
                List<string> names => new List<string>(names),
                _ => offered,
            };
        }

        private static object KeepMap(Dictionary<string, object?>? earlier, Dictionary<string, object?> offered, int depth)
        {
            // Null for as long as every entry so far is the earlier map's own.
            var copy = earlier == null || earlier.Count != offered.Count ? NewMap(offered) : null;
            foreach (var entry in offered)
            {
                object? before = null;
                var had = earlier != null && earlier.TryGetValue(entry.Key, out before);
                var kept = Keep(before, entry.Value, depth + 1);
                if (copy == null && (!had || !ReferenceEquals(kept, before)))
                {
                    copy = NewMap(offered);
                    foreach (var same in offered)
                    {
                        if (same.Key == entry.Key)
                        {
                            break;
                        }
                        copy[same.Key] = earlier![same.Key];
                    }
                }
                if (copy != null)
                {
                    copy[entry.Key] = kept;
                }
            }
            return copy ?? earlier!;
        }

        private static Dictionary<string, object?> NewMap(Dictionary<string, object?> like) =>
            new Dictionary<string, object?>(like.Count, like.Comparer);

        private static object KeepList(List<object?>? earlier, List<object?> offered, int depth)
        {
            var copy = earlier == null || earlier.Count != offered.Count ? new List<object?>(offered.Count) : null;
            for (var i = 0; i < offered.Count; i++)
            {
                var before = earlier != null && i < earlier.Count ? earlier[i] : null;
                var kept = Keep(before, offered[i], depth + 1);
                if (copy == null && !ReferenceEquals(kept, before))
                {
                    copy = new List<object?>(offered.Count);
                    copy.AddRange(earlier!.GetRange(0, i));
                }
                copy?.Add(kept);
            }
            return copy ?? earlier!;
        }
    }
}
