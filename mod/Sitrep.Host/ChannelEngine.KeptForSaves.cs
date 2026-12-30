using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;

namespace Sitrep.Host
{
    /// <summary>
    /// The recorded readings that have left the recorder and that a save still needs:
    /// aboard or on their way when the game was saved, and shown at home, switched away
    /// from or lost with their craft since. A load of that save owes them again, however
    /// long ago in game time it was made. The archive cannot answer for them, since it
    /// keeps minutes of history and a save may be hours old. Courier-thread state, but
    /// for the lists of saves, which are under <see cref="_ownSavesGate"/>.
    /// </summary>
    public sealed partial class ChannelEngine
    {
        /// <summary>
        /// The most kept readings may hold, counted inside the recorder's budget and
        /// giving way to what is still held. A craft of 68 parts records 150 to 250 MB in
        /// an hour out of contact at normal speed, and far less under warp.
        /// </summary>
        internal const long KeptForSavesCapBytes = 256L * 1024 * 1024;

        private long _keptForSavesCapBytes = KeptForSavesCapBytes;

        /// <summary>What keeping one reading costs besides the reading: its entry, its dictionary slot and its row for each centre.</summary>
        private const long KeptEntryBytes = 320;

        private const int MostHolesPerTopic = 32;

        /// <summary>A reading as every timeline that keeps it shares it.</summary>
        private sealed class KeptSample
        {
            public KeptSample(RecordedSample sample) => Sample = sample;

            public RecordedSample Sample { get; }

            public int Keepers { get; set; }
        }

        /// <summary>One copy of a kept reading: where it was going, the hops it made, and when it stopped being held.</summary>
        private readonly struct KeptCopy
        {
            public KeptCopy(string? centre, IReadOnlyList<SpanHop> journey, double untilUt)
            {
                Centre = centre;
                Journey = journey;
                UntilUt = untilUt;
            }

            /// <summary>The command centre it was sent to, or null for one that never left the craft.</summary>
            public string? Centre { get; }

            public IReadOnlyList<SpanHop> Journey { get; }

            /// <summary>When it was shown or dropped; positive infinity while it is still held.</summary>
            public double UntilUt { get; }
        }

        private sealed class KeptReading
        {
            public KeptReading(string craft, string topic, KeptSample shared)
            {
                Craft = craft;
                Topic = topic;
                Shared = shared;
            }

            public string Craft { get; }

            public string Topic { get; }

            public KeptSample Shared { get; }

            public double Ut => Shared.Sample.Ut;

            public List<KeptCopy> Copies { get; } = new List<KeptCopy>(2);

            public bool AfterAHole { get; set; }

            public double? HoleSinceUt { get; set; }

            public double UntilUt => Copies.Count == 0 ? double.NegativeInfinity : Copies.Max(copy => copy.UntilUt);

            public void Add(KeptCopy copy)
            {
                var at = Copies.FindIndex(known => known.Centre == copy.Centre);
                if (at < 0)
                {
                    Copies.Add(copy);
                    return;
                }
                if (copy.UntilUt >= Copies[at].UntilUt)
                {
                    Copies[at] = copy;
                }
            }
        }

        /// <summary>Readings that were held from <see cref="FromUt"/> until <see cref="UntilUt"/> and can no longer be given back.</summary>
        private readonly struct KeptHole
        {
            public KeptHole(string craft, double fromUt, double untilUt, double? sinceUt)
            {
                Craft = craft;
                FromUt = fromUt;
                UntilUt = untilUt;
                SinceUt = sinceUt;
            }

            public string Craft { get; }

            public double FromUt { get; }

            public double UntilUt { get; }

            /// <summary>The last reading before the first one lost, where it was known.</summary>
            public double? SinceUt { get; }

            public KeptHole With(KeptHole other)
            {
                var first = other.FromUt < FromUt ? other : this;
                return new KeptHole(Craft, first.FromUt, Math.Max(UntilUt, other.UntilUt), first.SinceUt);
            }
        }

        /// <summary>The saves made on one timeline, and what a load of any of them needs.</summary>
        private sealed class KeptTimeline
        {
            /// <summary>Under <see cref="_ownSavesGate"/>.</summary>
            public Dictionary<string, (double Ut, long Order)> Saves { get; } = new Dictionary<string, (double Ut, long Order)>(StringComparer.Ordinal);

            public Dictionary<(string Topic, long Id), KeptReading> Readings { get; } = new Dictionary<(string Topic, long Id), KeptReading>();

            public Dictionary<string, List<KeptHole>> Holes { get; } = new Dictionary<string, List<KeptHole>>(StringComparer.Ordinal);

            public void AddHole(string topic, KeptHole hole)
            {
                if (!Holes.TryGetValue(topic, out var holes))
                {
                    holes = new List<KeptHole>();
                    Holes[topic] = holes;
                }
                for (var i = holes.Count - 1; i >= 0; i--)
                {
                    if (holes[i].Craft == hole.Craft && holes[i].FromUt < hole.UntilUt && hole.FromUt < holes[i].UntilUt)
                    {
                        hole = holes[i].With(hole);
                        holes.RemoveAt(i);
                    }
                }
                holes.Add(hole);
                if (holes.Count > MostHolesPerTopic)
                {
                    holes.RemoveAt(0);
                }
            }
        }

        /// <summary>The timeline being played.</summary>
        private KeptTimeline _keptNow = new KeptTimeline();

        /// <summary>The timelines a load left behind, for as long as one of their saves is remembered. Written under <see cref="_ownSavesGate"/>.</summary>
        private readonly List<KeptTimeline> _keptAside = new List<KeptTimeline>();

        private long _keptBytes;
        private long _keptSaveOrder;
        private volatile bool _keptSaveForgotten;

        // Topics whose hole the last load left owed, with no reading left after it to state it.
        private readonly Dictionary<string, KeptHole> _holesOwedAgain = new Dictionary<string, KeptHole>(StringComparer.Ordinal);

        /// <summary>Under <see cref="_ownSavesGate"/>: remembers a save of the timeline being played, and forgets the oldest past the limit.</summary>
        private void KeepReadingsFor(string token, double ut)
        {
            _keptNow.Saves[token] = (ut, ++_keptSaveOrder);
            var timelines = _keptAside.Append(_keptNow).ToList();
            while (timelines.Sum(timeline => timeline.Saves.Count) > ReceivedRoutes.MostSavesKept)
            {
                var oldest = timelines.SelectMany(timeline => timeline.Saves.Select(save => (Timeline: timeline, save.Key, save.Value.Order))).OrderBy(save => save.Order).First();
                oldest.Timeline.Saves.Remove(oldest.Key);
                _keptSaveForgotten = true;
            }
        }

        private double[] SavesOf(KeptTimeline timeline)
        {
            lock (_ownSavesGate)
            {
                return timeline.Saves.Values.Select(save => save.Ut).ToArray();
            }
        }

        private static bool AnyHeld(double[] saves, double fromUt, double untilUt) => Array.Exists(saves, ut => fromUt <= ut && ut < untilUt);

        /// <summary>The newest save of the timeline being played, or negative infinity. Whatever is still held and was recorded by then is needed by it.</summary>
        private double NewestKeptSaveUt()
        {
            lock (_ownSavesGate)
            {
                var newest = double.NegativeInfinity;
                foreach (var save in _keptNow.Saves.Values)
                {
                    newest = Math.Max(newest, save.Ut);
                }
                return newest;
            }
        }

        /// <summary>Keeps a reading that stops being held at <paramref name="untilUt"/>, when a save made since it was recorded needs it.</summary>
        private void KeepForSaves(string? craft, string topic, string? centre, RecordedSample sample, IReadOnlyList<SpanHop>? journey, double untilUt, bool afterAHole, double? holeSince, double newestSaveUt)
        {
            if (craft == null || !(sample.Ut <= newestSaveUt))
            {
                return;
            }
            Keep(_keptNow, craft, topic, new KeptSample(sample), new KeptCopy(centre, journey ?? Array.Empty<SpanHop>(), untilUt), afterAHole, holeSince);
            MakeRoomInKept();
        }

        /// <summary>Keeps every copy still held that <paramref name="which"/> admits, for one about to be dropped.</summary>
        private void KeepHeldForSaves(Func<string?, string, string?, bool> which)
        {
            var newest = NewestKeptSaveUt();
            if (double.IsNegativeInfinity(newest))
            {
                return;
            }
            foreach (var held in CopiesHeld())
            {
                if (which(held.Craft, held.Topic, held.Centre))
                {
                    KeepForSaves(held.Craft, held.Topic, held.Centre, held.Sample, held.Journey, _tickUt, held.AfterAHole, held.HoleSinceUt, newest);
                }
            }
        }

        /// <summary>Keeps what the runs of the topics <paramref name="which"/> admits hold aboard, for runs about to be dropped.</summary>
        private void KeepRunsForSaves(Dictionary<string, Recording> runs, Func<string, bool> which)
        {
            var newest = NewestKeptSaveUt();
            if (double.IsNegativeInfinity(newest))
            {
                return;
            }
            foreach (var run in runs.Where(run => which(run.Key)))
            {
                double? holeSince = _pendingGapSinceUt.TryGetValue(run.Key, out var since) ? since : (double?)null;
                foreach (var sample in run.Value.Samples)
                {
                    KeepForSaves(TakerOf(run.Key), run.Key, null, sample, null, _tickUt, holeSince != null, holeSince, newest);
                    holeSince = null;
                }
            }
        }

        private void Keep(KeptTimeline timeline, string craft, string topic, KeptSample shared, KeptCopy copy, bool afterAHole, double? holeSince)
        {
            var key = (topic, shared.Sample.SampleId);
            if (!timeline.Readings.TryGetValue(key, out var kept))
            {
                kept = new KeptReading(craft, topic, shared);
                timeline.Readings[key] = kept;
                _keptBytes += KeptEntryBytes;
                if (shared.Keepers++ == 0)
                {
                    _keptBytes += shared.Sample.Bytes;
                }
            }
            kept.Add(copy);
            kept.AfterAHole |= afterAHole;
            kept.HoleSinceUt ??= holeSince;
        }

        private void LetGoOfKept(KeptTimeline timeline, KeptReading kept)
        {
            if (!timeline.Readings.Remove((kept.Topic, kept.Shared.Sample.SampleId)))
            {
                return;
            }
            _keptBytes -= KeptEntryBytes;
            if (--kept.Shared.Keepers == 0)
            {
                _keptBytes -= kept.Shared.Sample.Bytes;
            }
        }

        private void LoseKept(KeptTimeline timeline, KeptReading kept)
        {
            LetGoOfKept(timeline, kept);
            timeline.AddHole(kept.Topic, new KeptHole(kept.Craft, kept.Ut, kept.UntilUt, kept.HoleSinceUt));
        }

        /// <summary>Notes that a reading a save needs was dropped from what is held, so a load of that save states the hole.</summary>
        private void NoteLostToSaves(string? craft, string topic, double ut, double? sinceUt)
        {
            if (craft != null && ut <= NewestKeptSaveUt())
            {
                _keptNow.AddHole(topic, new KeptHole(craft, ut, _tickUt, sinceUt));
            }
        }

        /// <summary>
        /// Drops the oldest kept readings until they are a hundredth under what they may
        /// hold: their own limit, or what the recorder's budget has left beside what is
        /// still held.
        /// </summary>
        private void MakeRoomInKept()
        {
            var most = Math.Max(0, Math.Min(_keptForSavesCapBytes, _recorderBudgetBytes - HeldTotalBytes));
            if (_keptBytes <= most)
            {
                return;
            }
            var target = most - most / 100;
            foreach (var (timeline, kept) in _keptAside.Append(_keptNow)
                .SelectMany(timeline => timeline.Readings.Values.Select(kept => (timeline, kept)))
                .OrderBy(entry => entry.kept.Ut)
                .ToList())
            {
                if (_keptBytes <= target)
                {
                    return;
                }
                LoseKept(timeline, kept);
            }
        }

        /// <summary>Once a tick: keeps to the limit, which what is still held moves, and lets go of what only a forgotten save needed.</summary>
        private void TidyKeptForSaves()
        {
            MakeRoomInKept();
            if (!_keptSaveForgotten)
            {
                return;
            }
            _keptSaveForgotten = false;
            // A forgotten save of this timeline can still be loaded, so what it needed is a hole for it.
            LetGoOfUnneeded(_keptNow, kept => LoseKept(_keptNow, kept));
            DropEmptyKeptAside();
        }

        private void LetGoOfUnneeded(KeptTimeline timeline, Action<KeptReading> letGo)
        {
            var saves = SavesOf(timeline);
            foreach (var kept in timeline.Readings.Values.Where(kept => !AnyHeld(saves, kept.Ut, kept.UntilUt)).ToList())
            {
                letGo(kept);
            }
        }

        private void DropEmptyKeptAside()
        {
            foreach (var timeline in _keptAside.ToList())
            {
                LetGoOfUnneeded(timeline, kept => LetGoOfKept(timeline, kept));
                lock (_ownSavesGate)
                {
                    if (timeline.Saves.Count == 0)
                    {
                        _keptAside.Remove(timeline);
                    }
                }
            }
        }

        /// <summary>
        /// Before a reset to <paramref name="resetUt"/> clears what is held: the saves made
        /// after it are set aside with all they need, since the newest of them may be
        /// loaded next, and what was held at the save being loaded is handed back.
        /// </summary>
        /// <param name="loaded">The token of the save being loaded, or null when the clock went back on its own.</param>
        /// <param name="owedAtUt">The instant of the save the readings were held at.</param>
        private KeptOwed MoveKeptTo(double resetUt, string? loaded, out double owedAtUt)
        {
            owedAtUt = resetUt;
            var past = _keptNow;
            var now = new KeptTimeline();
            KeptTimeline? leaving = null;
            KeptTimeline? loadedFrom = null;
            lock (_ownSavesGate)
            {
                foreach (var save in past.Saves)
                {
                    if (save.Value.Ut <= resetUt + 0.001)
                    {
                        now.Saves[save.Key] = save.Value;
                        continue;
                    }
                    leaving ??= new KeptTimeline();
                    leaving.Saves[save.Key] = save.Value;
                }
                if (double.IsNegativeInfinity(resetUt) && loaded != null)
                {
                    loadedFrom = _keptAside.FirstOrDefault(timeline => timeline.Saves.ContainsKey(loaded))
                        ?? (leaving != null && leaving.Saves.ContainsKey(loaded) ? leaving : null);
                    if (loadedFrom != null)
                    {
                        owedAtUt = loadedFrom.Saves[loaded].Ut;
                        // It becomes a save of the timeline its load starts.
                        loadedFrom.Saves.Remove(loaded);
                    }
                }
                if (leaving != null)
                {
                    _keptAside.Add(leaving);
                }
                _keptNow = now;
            }

            if (leaving != null)
            {
                foreach (var kept in past.Readings.Values)
                {
                    Share(kept, leaving, _ => true);
                }
                foreach (var held in CopiesHeld())
                {
                    if (held.Craft != null)
                    {
                        Keep(leaving, held.Craft, held.Topic, new KeptSample(held.Sample), new KeptCopy(held.Centre, held.Journey ?? Array.Empty<SpanHop>(), double.PositiveInfinity), held.AfterAHole, held.HoleSinceUt);
                    }
                }
                foreach (var owed in _owedAgain.Values)
                {
                    KeepOwed(leaving, owed, double.PositiveInfinity);
                }
                foreach (var hole in _holesOwedAgain)
                {
                    leaving.AddHole(hole.Key, new KeptHole(hole.Value.Craft, hole.Value.FromUt, double.PositiveInfinity, hole.Value.SinceUt));
                }
                CopyHoles(past, leaving, _ => true);
            }

            var from = double.IsNegativeInfinity(resetUt) ? loadedFrom : past;
            var at = owedAtUt;
            var owing = from == null
                ? new KeptOwed()
                : new KeptOwed(
                    from.Readings.Values.Where(kept => kept.Ut <= at && at < kept.UntilUt).ToList(),
                    from.Holes.SelectMany(holes => holes.Value.Where(hole => hole.FromUt <= at && at < hole.UntilUt).Select(hole => (holes.Key, hole))).ToList());

            // What was held at the save is held again, and is kept again when it next leaves.
            foreach (var kept in past.Readings.Values.ToList())
            {
                if (!double.IsNegativeInfinity(resetUt))
                {
                    Share(kept, now, copy => copy.UntilUt <= resetUt);
                }
                LetGoOfKept(past, kept);
            }
            if (!double.IsNegativeInfinity(resetUt))
            {
                CopyHoles(past, now, hole => hole.UntilUt <= resetUt);
                LetGoOfUnneeded(now, kept => LetGoOfKept(now, kept));
            }
            DropEmptyKeptAside();
            return owing;

            void Share(KeptReading kept, KeptTimeline into, Func<KeptCopy, bool> which)
            {
                foreach (var copy in kept.Copies.Where(which))
                {
                    Keep(into, kept.Craft, kept.Topic, kept.Shared, copy, kept.AfterAHole, kept.HoleSinceUt);
                }
            }

            static void CopyHoles(KeptTimeline source, KeptTimeline into, Func<KeptHole, bool> which)
            {
                foreach (var holes in source.Holes)
                {
                    foreach (var hole in holes.Value.Where(which))
                    {
                        into.AddHole(holes.Key, hole);
                    }
                }
            }
        }

        private void KeepOwed(KeptTimeline timeline, OwedReading owed, double untilUt)
        {
            var shared = new KeptSample(owed.Sample);
            if (owed.Centres == null)
            {
                Keep(timeline, owed.Craft, owed.Topic, shared, new KeptCopy(null, Array.Empty<SpanHop>(), untilUt), owed.AfterAHole, owed.HoleSinceUt);
                return;
            }
            foreach (var centre in owed.Centres)
            {
                var journey = owed.Journeys.TryGetValue(centre, out var known) ? known : Array.Empty<SpanHop>();
                Keep(timeline, owed.Craft, owed.Topic, shared, new KeptCopy(centre, journey, untilUt), owed.AfterAHole, owed.HoleSinceUt);
            }
        }

        /// <summary>What the save being loaded had held, and what of it is gone.</summary>
        private sealed class KeptOwed
        {
            public KeptOwed()
                : this(Array.Empty<KeptReading>(), Array.Empty<(string, KeptHole)>())
            {
            }

            public KeptOwed(IReadOnlyList<KeptReading> readings, IReadOnlyList<(string Topic, KeptHole Hole)> holes)
            {
                Readings = readings;
                Holes = holes;
            }

            public IReadOnlyList<KeptReading> Readings { get; }

            public IReadOnlyList<(string Topic, KeptHole Hole)> Holes { get; }
        }

        /// <summary>Test hook: what the readings kept for saves hold.</summary>
        internal long KeptForSavesBytesForTests => _keptBytes;

        /// <summary>Test hook: how many readings are kept for saves, on every timeline together.</summary>
        internal int KeptForSavesForTests => _keptAside.Append(_keptNow).Sum(timeline => timeline.Readings.Count);

        /// <summary>Test hook: replace the limit on the readings kept for saves, in bytes.</summary>
        internal void SetKeptForSavesCapForTests(long bytes) => _keptForSavesCapBytes = bytes;
    }
}
