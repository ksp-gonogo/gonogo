using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Host.Comms;

namespace Sitrep.Host
{
    /// <summary>
    /// Fills a list read from the save of a craft on rails with what the save has no value for,
    /// as each row was last read while the craft was loaded. A value the save gives is never
    /// replaced, a row the save no longer has takes its values with it, and a craft not loaded
    /// since the game was has none to give.
    /// </summary>
    public sealed class LoadedRowsHold
    {
        /// <summary>The key of a snapshot group read from a craft's saved parts, true when it was.</summary>
        public const string FromSaveKey = "fromSave";

        private readonly string _group;
        private readonly string _list;
        private readonly string[] _sameRow;
        private readonly string[] _held;
        private readonly LoadedReadings<Dictionary<string, object?[]>> _loaded = new LoadedReadings<Dictionary<string, object?[]>>();

        /// <param name="group">The snapshot group the list is in.</param>
        /// <param name="list">The key of the list in that group.</param>
        /// <param name="sameRow">The text fields that tell one row from another. Rows alike in all of them are told apart by their order, and a row without its first field is never matched.</param>
        /// <param name="held">The fields a save has no value for.</param>
        public LoadedRowsHold(string group, string list, string[] sameRow, string[] held)
        {
            _group = group;
            _list = list;
            _sameRow = sameRow;
            _held = held;
        }

        /// <summary>Lets <paramref name="host"/> say when a load or a craft leaving the game drops what is held.</summary>
        public void AttachTo(IUplinkHost host)
        {
            (host as ICraftLaneHost)?.OnReadingsDropped(DropReadAfter);
            (host as ICraftStateHost)?.OnCraftReleased(Forget);
        }

        /// <summary>Drops every loaded reading later than <paramref name="ut"/>, all of them for negative infinity.</summary>
        public void DropReadAfter(double ut) => _loaded.DropReadAfter(ut);

        /// <summary>Drops what is held for the craft <paramref name="vesselId"/>, which has left the game.</summary>
        public void Forget(string vesselId) => _loaded.Forget(vesselId);

        /// <summary>
        /// <paramref name="snapshot"/> as it is for a loaded craft, whose list is remembered, and
        /// for a saved one a copy with the list filled in.
        /// </summary>
        public KspSnapshot? Fill(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null
                || !snapshot.Values.TryGetValue(_group, out var rawGroup) || rawGroup is not IDictionary<string, object?> group
                || !group.TryGetValue(_list, out var rawList)
                || CraftOf(snapshot) is not { } craft)
            {
                return snapshot;
            }

            var rows = rawList as IEnumerable<object?> ?? Array.Empty<object?>();
            if (SnapshotDict.GetBool(group, FromSaveKey) != true)
            {
                _loaded.Note(craft, HeldIn(rows), snapshot.Ut);
                return snapshot;
            }
            if (rawList == null || !_loaded.TryNewest(craft, out var held) || held.Count == 0)
            {
                return snapshot;
            }

            return new KspSnapshot
            {
                Ut = snapshot.Ut,
                Values = new Dictionary<string, object?>(snapshot.Values)
                {
                    [_group] = new Dictionary<string, object?>(group) { [_list] = Filled(rows, held) },
                },
            };
        }

        private Dictionary<string, object?[]> HeldIn(IEnumerable<object?> rows)
        {
            var held = new Dictionary<string, object?[]>(StringComparer.Ordinal);
            foreach (var (row, name) in Named(rows))
            {
                if (name != null)
                {
                    held[name] = Array.ConvertAll(_held, key => row!.TryGetValue(key, out var value) ? value : null);
                }
            }
            return held;
        }

        /* The rows handed in are read by other mappers, so a filled one is a copy. */
        private List<object?> Filled(IEnumerable<object?> rows, Dictionary<string, object?[]> held)
        {
            var filled = new List<object?>();
            foreach (var (row, name) in Named(rows))
            {
                if (name == null || !held.TryGetValue(name, out var values))
                {
                    filled.Add(row);
                    continue;
                }
                var copy = new Dictionary<string, object?>(row!);
                for (var i = 0; i < _held.Length; i++)
                {
                    if (!copy.TryGetValue(_held[i], out var saved) || saved == null)
                    {
                        copy[_held[i]] = values[i];
                    }
                }
                filled.Add(copy);
            }
            return filled;
        }

        /* Each row with what tells it from the others, null for one that cannot be told. */
        private IEnumerable<(IDictionary<string, object?>? Row, string? Name)> Named(IEnumerable<object?> rows)
        {
            var seen = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var raw in rows)
            {
                var row = raw as IDictionary<string, object?>;
                if (row == null || string.IsNullOrEmpty(SnapshotDict.GetString(row, _sameRow[0])))
                {
                    yield return (row, null);
                    continue;
                }
                var name = string.Join("\n", Array.ConvertAll(_sameRow, key => SnapshotDict.GetString(row, key) ?? ""));
                seen.TryGetValue(name, out var nth);
                seen[name] = nth + 1;
                yield return (row, name + "\n" + nth);
            }
        }

        private static string? CraftOf(KspSnapshot snapshot) =>
            snapshot.Values.TryGetValue("vessel", out var vessel)
            && vessel is IDictionary<string, object?> entry
            && entry.TryGetValue("identity", out var identity)
            && identity is IDictionary<string, object?> fields
            && SnapshotDict.GetString(fields, "id") is { Length: > 0 } id
                ? id
                : null;
    }
}
