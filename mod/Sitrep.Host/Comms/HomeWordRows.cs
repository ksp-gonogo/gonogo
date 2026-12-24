using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Core;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// The home centre's own copy of a list the game keeps up to date the
    /// instant anything happens anywhere: a crew roster, a science archive, a
    /// mission. A row changed by a craft is published as it was until the news
    /// could have reached home. A change with no craft behind it is published
    /// at once.
    ///
    /// <para>A craft with a route when it changed a row is heard one signal
    /// delay later. One with no route is heard when home has word from it sent
    /// at or after the change (<see cref="HomeCraftView.HasWordSince"/>). A
    /// recovered craft is in hand at once.</para>
    ///
    /// <para>Rows are replaced, never edited, once handed in. Not thread
    /// safe.</para>
    /// </summary>
    public sealed class HomeWordRows
    {
        private const int MaxPendingPerRow = 64;

        private sealed class Version
        {
            public double Ut;
            public double? ArrivesUt;
            public string Source = "";
            public Dictionary<string, object?>? Row;
        }

        private sealed class Entry
        {
            public Dictionary<string, object?>? Latest;
            public Dictionary<string, object?>? Shown;
            public List<Version>? Pending;
        }

        private readonly Dictionary<string, Entry> _entries = new Dictionary<string, Entry>(StringComparer.Ordinal);
        private readonly List<string> _order = new List<string>();
        private readonly HashSet<string> _recovered = new HashSet<string>(StringComparer.Ordinal);
        private bool _primed;

        /// <summary>The craft was recovered, so everything it did is in hand. Takes effect at the next <see cref="AsHomeKnows"/>.</summary>
        public void Recovered(string vesselId)
        {
            _recovered.Add(vesselId);
            // Marked on what is already held as well, which is saved where the set of recovered craft is not
            foreach (var version in _entries.Values.Where(entry => entry.Pending != null).SelectMany(entry => entry.Pending!).Where(version => version.Source == vesselId))
            {
                version.ArrivesUt = version.Ut;
            }
        }

        /// <summary>
        /// The rows as home knows them. <paramref name="sourceOf"/> names the
        /// craft behind a change to a key, or null when nothing but the space
        /// centre was involved. With signal delay off the rows are published as
        /// they are and anything held is forgotten.
        /// </summary>
        public List<Dictionary<string, object?>> AsHomeKnows(
            IReadOnlyList<KeyValuePair<string, Dictionary<string, object?>>> rows,
            Func<string, string?> sourceOf,
            double ut,
            HomeReach reach)
        {
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var pair in rows)
            {
                seen.Add(pair.Key);
                Take(pair.Key, pair.Value, sourceOf, ut, reach);
            }
            foreach (var key in _order)
            {
                if (!seen.Contains(key))
                {
                    Take(key, null, sourceOf, ut, reach);
                }
            }
            _primed = true;

            var published = new List<Dictionary<string, object?>>(_order.Count);
            var kept = 0;
            for (var i = 0; i < _order.Count; i++)
            {
                var key = _order[i];
                var entry = _entries[key];
                Release(entry, ut, reach);
                if (entry.Shown != null)
                {
                    published.Add(entry.Shown);
                }
                if (entry.Latest == null && entry.Shown == null && entry.Pending == null)
                {
                    _entries.Remove(key);
                    continue;
                }
                _order[kept++] = key;
            }
            _order.RemoveRange(kept, _order.Count - kept);
            _recovered.Clear();
            return published;
        }

        private void Take(string key, Dictionary<string, object?>? row, Func<string, string?> sourceOf, double ut, HomeReach reach)
        {
            if (!_entries.TryGetValue(key, out var entry))
            {
                entry = new Entry();
                _entries[key] = entry;
                _order.Add(key);
                TakeChange(entry, key, row, sourceOf, ut, reach, knownAtOnce: !reach.Delayed || !_primed);
                return;
            }
            if (reach.Delayed && StructuralEquality.Equal(entry.Latest, row))
            {
                return;
            }
            TakeChange(entry, key, row, sourceOf, ut, reach, knownAtOnce: !reach.Delayed);
        }

        private static void TakeChange(Entry entry, string key, Dictionary<string, object?>? row, Func<string, string?> sourceOf, double ut, HomeReach reach, bool knownAtOnce)
        {
            entry.Latest = row;
            if (knownAtOnce)
            {
                entry.Shown = row;
                entry.Pending = null;
                return;
            }
            /* A held row's later changes are news of the same craft, which has often let go of the row by then: a dead kerbal is aboard nothing. */
            var source = sourceOf(key) ?? (entry.Pending == null ? null : entry.Pending[entry.Pending.Count - 1].Source);
            if (source == null)
            {
                entry.Shown = row;
                return;
            }
            entry.Pending ??= new List<Version>();
            if (entry.Pending.Count == MaxPendingPerRow)
            {
                Thin(entry.Pending);
            }
            var arrives = reach.SecondsHome(source) is double seconds ? ut + Math.Max(0.0, seconds) : (double?)null;
            entry.Pending.Add(new Version { Ut = ut, ArrivesUt = arrives, Source = source, Row = row });
        }

        /* The newest version home has word of wins and takes every older one with it: versions of one row can come from different craft, and an older one still on its way must not overwrite what has already arrived. */
        private void Release(Entry entry, double now, HomeReach reach)
        {
            var pending = entry.Pending;
            if (pending == null)
            {
                return;
            }
            for (var i = pending.Count - 1; i >= 0; i--)
            {
                var version = pending[i];
                if (HasArrived(version, now, reach))
                {
                    entry.Shown = version.Row;
                    pending.RemoveRange(0, i + 1);
                    break;
                }
            }
            if (pending.Count == 0)
            {
                entry.Pending = null;
            }
        }

        private bool HasArrived(Version version, double now, HomeReach reach)
        {
            if (_recovered.Contains(version.Source) || version.ArrivesUt <= now)
            {
                return true;
            }
            var view = reach.ViewOf(version.Source);
            return version.ArrivesUt == null
                ? view?.HasWordSince(version.Ut) == true
                : view?.Contact == CentreContactState.Gone;
        }

        /* Every other version goes rather than the oldest: dropping the oldest of a row that changes every tick leaves nothing home could ever have heard. */
        private static void Thin(List<Version> pending)
        {
            for (var i = pending.Count - 2; i > 0; i -= 2)
            {
                pending.RemoveAt(i);
            }
        }

        /// <summary>The rows still held, to go in the game save, or null when nothing is.</summary>
        public List<object?>? Save()
        {
            var entries = new List<object?>();
            foreach (var key in _order)
            {
                var entry = _entries[key];
                if (entry.Pending == null)
                {
                    continue;
                }
                var pending = new List<object?>(entry.Pending.Count);
                foreach (var version in entry.Pending)
                {
                    pending.Add(new Dictionary<string, object?>
                    {
                        ["ut"] = version.Ut,
                        ["arrivesUt"] = version.ArrivesUt,
                        ["source"] = version.Source,
                        ["row"] = version.Row,
                    });
                }
                entries.Add(new Dictionary<string, object?>
                {
                    ["key"] = key,
                    ["latest"] = entry.Latest,
                    ["shown"] = entry.Shown,
                    ["pending"] = pending,
                });
            }
            return entries.Count == 0 ? null : entries;
        }

        /// <summary>Takes back what <see cref="Save"/> wrote, replacing anything here. Rows not named start again from what the game says.</summary>
        public void Load(List<object?>? saved)
        {
            _entries.Clear();
            _order.Clear();
            _recovered.Clear();
            _primed = false;
            foreach (var item in saved ?? new List<object?>())
            {
                var stored = (Dictionary<string, object?>)item!;
                var entry = new Entry
                {
                    Latest = (Dictionary<string, object?>?)stored["latest"],
                    Shown = (Dictionary<string, object?>?)stored["shown"],
                    Pending = new List<Version>(),
                };
                foreach (var held in (List<object?>)stored["pending"]!)
                {
                    var version = (Dictionary<string, object?>)held!;
                    entry.Pending.Add(new Version
                    {
                        Ut = (double)version["ut"]!,
                        ArrivesUt = (double?)version["arrivesUt"],
                        Source = (string)version["source"]!,
                        Row = (Dictionary<string, object?>?)version["row"],
                    });
                }
                var key = (string)stored["key"]!;
                _entries[key] = entry;
                _order.Add(key);
            }
        }
    }
}
