using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Core.StoreAndForward;

namespace Sitrep.Core
{
    /// <summary>
    /// One recorded, SCET-stamped sample: <c>value</c> valid as of
    /// <c>ValidAt</c> (UT seconds). Returned from <see cref="Archive.Samples"/>
    /// and <see cref="Archive.ReadAtVantage"/>.
    /// </summary>
    public readonly struct ArchiveSample
    {
        public object? Value { get; }
        public double ValidAt { get; }

        /// <summary>
        /// The timeline epoch this sample was recorded under (see
        /// <see cref="Meta.TimelineEpoch"/>): carried on every stored point,
        /// not just the envelope, so a late subscriber's catch-up/in-flight
        /// replay of an already-archived sample stamps the epoch it was
        /// actually recorded on, not whatever epoch happens to be current at
        /// delivery time. Defaults to 0 so every pre-existing 2-arg call
        /// site (golden-fixture conformance tests against the TS reference,
        /// which has no epoch concept) keeps compiling and behaving
        /// identically.
        /// </summary>
        public int Epoch { get; }

        /// <summary>
        /// The delay ledger as it stood when this sample was recorded (see
        /// <see cref="DelayStamp"/>), so <c>ValidAt + Stamp.For(vantage)</c> is
        /// the instant this sample actually reaches that vantage.
        ///
        /// <para>The ledger is the delay now, per node, and it is read correctly
        /// at record time. Nothing carried the delay that applied when A given
        /// sample was recorded, so a backlog replayed later was timed against a
        /// route the samples in it never rode. The stamp is a fact about one
        /// sample's journey, so it lives on the sample, immutable, the way a
        /// media frame carries its own presentation timestamp rather than
        /// having its timing reconstructed from a separate clock track.</para>
        ///
        /// <para><c>null</c> for a sample recorded through <see cref="Archive"/>
        /// directly (the golden-fixture conformance replays of the TS reference,
        /// which has no stamp concept). A reader with no stamp falls back to
        /// the live ledger, which is exactly the behaviour that predated
        /// this.</para>
        /// </summary>
        public DelayStamp? Stamp { get; }

        /// <summary>
        /// The number <see cref="Archive.Record"/> gave this sample, unique within
        /// its archive and the same on every read of it: what
        /// <see cref="Meta.SampleId"/> carries. <c>0</c> for a sample built
        /// outside an archive.
        /// </summary>
        public long SampleId { get; }

        public ArchiveSample(object? value, double validAt, int epoch = 0, DelayStamp? stamp = null, long sampleId = 0)
        {
            Value = value;
            ValidAt = validAt;
            Epoch = epoch;
            Stamp = stamp;
            SampleId = sampleId;
        }
    }

    /// <summary>
    /// A sample taken before a reset whose arrival at <see cref="Vantage"/> came after
    /// it, so on the timeline now current it has not arrived there: see
    /// <see cref="Archive.ResetTimeline"/>. <see cref="Vantage"/> is null for one sent
    /// to everybody at once, which had been sent to nobody by the reset.
    /// </summary>
    public readonly struct UndoneArrival
    {
        public UndoneArrival(string node, string topic, string? vantage, ArchiveSample sample, IReadOnlyList<SpanHop>? journey)
        {
            Journey = journey;
            Node = node;
            Topic = topic;
            Vantage = vantage;
            Sample = sample;
        }

        /// <summary>The node whose archive held it; empty from <see cref="Archive.ResetTimeline"/>, which does not know its own.</summary>
        public string Node { get; }

        public string Topic { get; }

        public string? Vantage { get; }

        /// <summary>The hops that brought it to <see cref="Vantage"/>, which say where it was at the reset; null for one sent to everybody.</summary>
        public IReadOnlyList<SpanHop>? Journey { get; }

        /// <summary>The sample, with the id it was archived under and its stamp as it was before the reset.</summary>
        public ArchiveSample Sample { get; }
    }

    /// <summary>
    /// C# port of <c>mod/sitrep-server/src/archive.ts</c>'s read behavior
    /// (<see cref="Record"/>, <see cref="ReadAtVantage"/>, <see cref="Samples"/>).
    /// Semantics must stay byte-for-byte identical to the TS reference,
    /// conformance is asserted by <c>Sitrep.Core.Tests</c> against the shared
    /// golden fixtures in <c>mod/golden-fixtures/archive.json</c>, not by
    /// re-deriving semantics here. If you touch the read path, regenerate the
    /// fixture from the TS side
    /// (`pnpm --filter @ksp-gonogo/sitrep-server gen:golden-fixtures`) and re-run
    /// `dotnet test` to confirm the two still agree.
    ///
    /// <see cref="Snapshot"/> / <see cref="Restore"/> are a C#-ONLY addition,
    /// the TS reference has no equivalent. They exist so the delayed archive
    /// (samples and per-(topic, vantage) cursor positions) can survive a
    /// quicksave/quickload round trip (M5b); see
    /// <c>Sitrep.Core.Tests/ArchiveSnapshotRestoreTests.cs</c> for the
    /// round-trip proof, including that a frozen (receded) cursor position
    /// survives restore rather than resetting.
    ///
    /// Archive is the single per-vessel SCET-stamped history the Courier reads
    /// through. There is one archive per vessel (per topic within it); each
    /// Vantage (observer) is a monotonic read-cursor into that archive at its
    /// own delay offset. That split: one shared history, many independent
    /// cursors: is what makes delay honest (every vantage sees its own
    /// light-lagged scene of the same underlying truth) and what powers
    /// "freeze-on-recession": if a vantage's delay grows faster than time
    /// advances (the observer recedes), the cursor holds its last position
    /// rather than rewinding to an earlier sample.
    /// </summary>
    public sealed class Archive
    {
        private sealed class Sample
        {
            public object? Value;
            public double ValidAt;
            public int Epoch;
            public DelayStamp? Stamp;
            public long Id;

            // What a prune dropped between this sample and the next one, by who could read it. Null with nothing dropped.
            public List<Dropped>? DroppedAfter;
        }

        /*
         * The stretch of samples dropped after one that stayed, which would have
         * reached the one vantage named or, with none named, every vantage the stamp
         * has a delay for.
         */
        private readonly struct Dropped
        {
            public Dropped(string? vantage, double firstUt, double lastUt, DelayStamp? stamp)
            {
                Vantage = vantage;
                FirstUt = firstUt;
                LastUt = lastUt;
                Stamp = stamp;
            }

            public string? Vantage { get; }
            public double FirstUt { get; }
            public double LastUt { get; }
            public DelayStamp? Stamp { get; }

            public bool IsFor(string vantage) =>
                Vantage == null ? Stamp == null || !double.IsPositiveInfinity(Stamp.For(vantage)) : Vantage == vantage;

            public bool IsForAnyWithNoRow => Stamp == null || !double.IsPositiveInfinity(Stamp.BaseSeconds);

            public Dropped For(string? vantage) => new Dropped(vantage, FirstUt, LastUt, Stamp);

            public Dropped Joined(Dropped other) =>
                new Dropped(Vantage, Math.Min(FirstUt, other.FirstUt), Math.Max(LastUt, other.LastUt), Stamp);

            public Dropped EndingBy(double ut) => new Dropped(Vantage, FirstUt, Math.Min(LastUt, ut), Stamp);
        }

        // The id the next recorded sample takes. Never reused, so a pruned or reset sample's id never names a later one.
        private long _nextSampleId = 1;

        // topic -> samples, kept ascending by validAt.
        private readonly Dictionary<string, List<Sample>> _samplesByTopic =
            new Dictionary<string, List<Sample>>();

        // Where the last reset took the record back to. What a prune drops on the way forward is missed by nobody it was shown to.
        private double _resetTo = double.NegativeInfinity;

        // The topics that hold, or have held, a sample only some vantages have received.
        private readonly HashSet<string> _reachedSome = new HashSet<string>();

        // topic -> the newest instant whose run of samples sharing it a prune has already settled.
        private readonly Dictionary<string, double> _settledThrough = new Dictionary<string, double>();

        // topic -> vantage -> last clamped sceneUt used for that cursor.
        private readonly Dictionary<string, Dictionary<string, double>> _cursors =
            new Dictionary<string, Dictionary<string, double>>();

        // The (topic, vantage) cursors a read has moved since the last prune.
        private readonly HashSet<(string Topic, string Vantage)> _readSincePrune =
            new HashSet<(string, string)>();

        /// <summary>
        /// Drop everything recorded for <paramref name="topic"/>: its samples and
        /// the read position of every vantage on it. For a topic whose recorded
        /// value has stopped describing anything, so the next reader is handed
        /// nothing instead of that.
        /// </summary>
        public void ForgetTopic(string topic)
        {
            _samplesByTopic.Remove(topic);
            _settledThrough.Remove(topic);
            _reachedSome.Remove(topic);
            _cursors.Remove(topic);
            _readSincePrune.RemoveWhere(read => read.Topic == topic);
        }

        /// <summary>
        /// Drop the samples of <paramref name="topic"/> that a reader at or after
        /// <paramref name="cutoffUt"/> can no longer reach, keeping the newest one at or
        /// before it and the topic's first. For a topic no vantage reads, which
        /// <see cref="PruneToVantageCursors"/> leaves whole.
        ///
        /// <para>Nothing still crossing at <paramref name="nowUt"/> under the delay it
        /// was sent with is dropped, whatever the cutoff, nor the sample before the
        /// oldest of those. A cutoff worked out from the delay as it stands now says
        /// nothing about light that left a craft much farther away.</para>
        /// </summary>
        public void TrimTopic(string topic, double cutoffUt, double nowUt = double.PositiveInfinity)
        {
            if (_samplesByTopic.TryGetValue(topic, out var list))
            {
                RetainFrom(list, Math.Min(cutoffUt, CurrentBeforeTheOldestCrossing(list, nowUt)), nowUt);
            }
        }

        /// <summary>
        /// Space out the samples of <paramref name="topic"/> made before
        /// <paramref name="beforeUt"/>, keeping the first at each
        /// <paramref name="spacingUt"/> and the newest one before it, for a topic whose
        /// samples are too large to keep every one of once they have been shown.
        ///
        /// <para>Nothing still crossing at <paramref name="nowUt"/> under the delay it
        /// was sent with is dropped, nor the sample before the oldest of those, which is
        /// the one a reader is shown now. A kept instant keeps every copy of it, since
        /// each may be stamped for a different vantage.</para>
        /// </summary>
        public void ThinTopic(string topic, double beforeUt, double spacingUt, double nowUt = double.PositiveInfinity)
        {
            if (!(spacingUt > 0) || !_samplesByTopic.TryGetValue(topic, out var list) || list.Count < 3)
            {
                return;
            }
            var shownNow = IndexAtOrBefore(list, Math.Min(beforeUt, CurrentBeforeTheOldestCrossing(list, nowUt)));
            if (shownNow < 0)
            {
                return;
            }
            var newest = list[shownNow].ValidAt;
            while (shownNow > 0 && list[shownNow - 1].ValidAt == newest)
            {
                shownNow--;
            }
            var stillCurrent = StillCurrentBefore(list, shownNow, nowUt);
            var kept = list[0].ValidAt;
            var drop = new List<int>();
            for (var at = 1; at < shownNow; at++)
            {
                var ut = list[at].ValidAt;
                if (ut == kept || ut - kept >= spacingUt)
                {
                    kept = ut;
                    continue;
                }
                if (stillCurrent == null || !stillCurrent.Contains(at))
                {
                    drop.Add(at);
                }
            }
            // A reading spaced out stands for those dropped after it, so only what an earlier prune dropped is carried on.
            Drop(list, drop, noteThem: false);
        }

        /// <summary>Whether any vantage reads <paramref name="topic"/>, or has since the last prune.</summary>
        public bool IsRead(string topic) => _cursors.TryGetValue(topic, out var byVantage) && byVantage.Count > 0;

        /// <summary>Whether anything recorded for <paramref name="topic"/> has yet, at <paramref name="nowUt"/>, to reach everywhere it was sent.</summary>
        public bool IsCrossing(string topic, double nowUt) =>
            _samplesByTopic.TryGetValue(topic, out var list) && OldestCrossing(list, nowUt) >= 0;

        /// <summary>The instant of the sample before the oldest one still crossing, or infinity with none crossing.</summary>
        private static double CurrentBeforeTheOldestCrossing(List<Sample> list, double nowUt)
        {
            var oldest = OldestCrossing(list, nowUt);
            return oldest < 0 ? double.PositiveInfinity : list[Math.Max(0, oldest - 1)].ValidAt;
        }

        private static int OldestCrossing(List<Sample> list, double nowUt) =>
            list.FindIndex(sample => sample.Stamp is DelayStamp stamp && sample.ValidAt + stamp.LongestSeconds() > nowUt);

        /// <summary>
        /// Hands <paramref name="look"/> each sample of <paramref name="topic"/> from the
        /// newest back, until it returns false. Copies nothing, for a reader that wants
        /// only the end of a long history.
        /// </summary>
        internal void LookBack(string topic, Func<ArchiveSample, bool> look)
        {
            if (!_samplesByTopic.TryGetValue(topic, out var list))
            {
                return;
            }
            for (var i = list.Count - 1; i >= 0; i--)
            {
                if (!look(new ArchiveSample(list[i].Value, list[i].ValidAt, list[i].Epoch, list[i].Stamp, list[i].Id)))
                {
                    return;
                }
            }
        }

        /// <summary>
        /// Ascending per-topic sample list (by ValidAt). Returns a fresh copy
        /// (not a reference to internal state), so callers can't mutate
        /// archive state through it. Empty list for a topic with no recorded
        /// samples.
        /// </summary>
        public IReadOnlyList<ArchiveSample> Samples(string topic)
        {
            if (!_samplesByTopic.TryGetValue(topic, out var list))
            {
                return Array.Empty<ArchiveSample>();
            }

            var copy = new ArchiveSample[list.Count];
            for (var i = 0; i < list.Count; i++)
            {
                copy[i] = new ArchiveSample(list[i].Value, list[i].ValidAt, list[i].Epoch, list[i].Stamp, list[i].Id);
            }
            return copy;
        }

        /// <summary>How many samples are held across every topic, and on how many topics, for a memory census.</summary>
        internal (long Samples, int Topics, int Cursors) CensusCounts()
        {
            long samples = 0;
            foreach (var list in _samplesByTopic.Values)
            {
                samples += list.Count;
            }
            var cursors = 0;
            foreach (var byVantage in _cursors.Values)
            {
                cursors += byVantage.Count;
            }
            return (samples, _samplesByTopic.Count, cursors);
        }

        /// <summary>The topic holding the most samples and how many, or null with nothing held, for a memory census.</summary>
        internal (string Topic, int Samples)? CensusLargestTopic()
        {
            (string, int)? largest = null;
            foreach (var entry in _samplesByTopic)
            {
                if (largest == null || entry.Value.Count > largest.Value.Item2)
                {
                    largest = (entry.Key, entry.Value.Count);
                }
            }
            return largest;
        }

        /// <summary>
        /// Record a SCET-stamped sample for <paramref name="topic"/>, valid as
        /// of <paramref name="validAtUt"/>, tagged with <paramref name="epoch"/>
        /// (<see cref="Meta.TimelineEpoch"/>: defaults to 0 for every
        /// pre-existing call site, i.e. the golden-fixture conformance tests
        /// that replay the TS reference, which has no epoch concept at all).
        /// </summary>
        /// <returns>The sample's <see cref="ArchiveSample.SampleId"/>.</returns>
        public long Record(string topic, object? value, double validAtUt, int epoch = 0, DelayStamp? stamp = null, long? sampleId = null)
        {
            if (!_samplesByTopic.TryGetValue(topic, out var list))
            {
                list = new List<Sample>();
                _samplesByTopic[topic] = list;
            }

            if (stamp != null && stamp.IsDeliveryIndexed)
            {
                _reachedSome.Add(topic);
                if (sampleId != null && TryAddArrival(list, sampleId.Value, validAtUt, stamp))
                {
                    return sampleId.Value;
                }
            }

            var sample = new Sample { Value = value, ValidAt = validAtUt, Epoch = epoch, Stamp = stamp, Id = sampleId ?? ClaimSampleId() };

            // Common case: appended in ascending order already.
            if (list.Count == 0 || validAtUt >= list[list.Count - 1].ValidAt)
            {
                list.Add(sample);
                return sample.Id;
            }

            /*
             * Out-of-order record: insert after every sample at or before this
             * instant, keeping the list ascending by ValidAt. Searched by halves,
             * because each further command centre that receives a craft's
             * recording archives it again from its oldest sample, behind all the
             * copies already there.
             */
            var insertAt = IndexAtOrBefore(list, validAtUt) + 1;
            list.Insert(insertAt, sample);
            return sample.Id;
        }

        /// <summary>
        /// Notes on the sample already held under <paramref name="id"/> that it has
        /// reached the vantages of <paramref name="stamp"/> too, so one reading is one
        /// sample however many command centres receive it.
        /// </summary>
        private static bool TryAddArrival(List<Sample> list, long id, double validAtUt, DelayStamp stamp)
        {
            for (var i = IndexAtOrBefore(list, validAtUt); i >= 0 && list[i].ValidAt == validAtUt; i--)
            {
                var held = list[i];
                if (held.Id != id || held.Stamp == null || !held.Stamp.IsDeliveryIndexed)
                {
                    continue;
                }
                for (var row = 0; row < stamp.RowCount; row++)
                {
                    var (vantage, seconds) = stamp.RowAt(row);
                    held.Stamp = held.Stamp.AlsoDeliveredTo(vantage, seconds, stamp.JourneyAt(row));
                }
                return true;
            }
            return false;
        }

        /// <summary>
        /// Hands out the next <see cref="ArchiveSample.SampleId"/> without
        /// recording anything: for a sample delivered before it is archived, or
        /// never archived at all, which still needs an id no recorded sample of
        /// this archive shares. Pass it to <see cref="Record"/> to archive the
        /// sample under it.
        /// </summary>
        public long ClaimSampleId() => _nextSampleId++;

        /// <summary>
        /// Move <paramref name="vantage"/>'s cursor on <paramref name="topic"/>
        /// forward to <paramref name="sceneUt"/> without reading anything: the
        /// cursor half of <see cref="ReadAtInstant"/> alone. Never moves it back.
        ///
        /// <para>C#-ONLY, like <see cref="ResetTimeline"/>. It is for a delivery
        /// that forwards a sample it captured at record time instead of reading
        /// the archive when it lands (<see cref="Courier"/>'s ordered lane). The
        /// vantage has still been told about that scene, and the cursor is the
        /// retention watermark <see cref="PruneToVantageCursors"/> prunes to, so a
        /// lane that never moved it would hold its topic's whole history for as
        /// long as anybody stayed subscribed.</para>
        /// </summary>
        public void NoteRead(string topic, string vantage, double sceneUt)
        {
            if (!_cursors.TryGetValue(topic, out var byVantage))
            {
                byVantage = new Dictionary<string, double>();
                _cursors[topic] = byVantage;
            }
            byVantage[vantage] = byVantage.TryGetValue(vantage, out var lastScene)
                ? Math.Max(sceneUt, lastScene)
                : sceneUt;
            _readSincePrune.Add((topic, vantage));
        }

        /// <summary>
        /// The last sample in <paramref name="list"/> with <c>ValidAt &lt;=
        /// <paramref name="sceneUt"/></c>, or null when there is none. The list is
        /// ascending by ValidAt with equal instants in record order, so this is
        /// the newest of several sharing an instant, found by binary search: a
        /// delivery reads once per sample per subscriber, and a released reveal
        /// buffer is thousands of both. A scene that is not a number compares
        /// below nothing and so answers the newest sample.
        /// </summary>
        private static Sample? LatestAtOrBefore(List<Sample> list, double sceneUt)
        {
            if (double.IsNaN(sceneUt))
            {
                return list.Count == 0 ? null : list[list.Count - 1];
            }
            var lo = 0;
            var hi = list.Count;
            while (lo < hi)
            {
                var mid = lo + (hi - lo) / 2;
                if (list[mid].ValidAt > sceneUt)
                {
                    hi = mid;
                }
                else
                {
                    lo = mid + 1;
                }
            }
            return lo == 0 ? null : list[lo - 1];
        }

        /// <summary>
        /// As <see cref="LatestAtOrBefore"/>, passing over a sample that reached
        /// some other command centre and has not yet reached
        /// <paramref name="vantage"/> (see <see cref="DelayStamp.IsDeliveryIndexed"/>).
        /// A NaN <paramref name="nowUt"/> asks for no such check.
        /// </summary>
        private static Sample? LatestDeliveredAtOrBefore(List<Sample> list, double sceneUt, string vantage, double nowUt)
        {
            var found = LatestAtOrBefore(list, sceneUt);
            if (found == null || double.IsNaN(nowUt))
            {
                return found;
            }
            var at = double.IsNaN(sceneUt) ? list.Count - 1 : IndexAtOrBefore(list, sceneUt);
            while (at >= 0)
            {
                var sample = list[at];
                if (sample.Stamp == null || !sample.Stamp.IsDeliveryIndexed || sample.ValidAt + sample.Stamp.For(vantage) <= nowUt)
                {
                    return sample;
                }
                at--;
            }
            return null;
        }

        private static int IndexAtOrBefore(List<Sample> list, double sceneUt)
        {
            var lo = 0;
            var hi = list.Count;
            while (lo < hi)
            {
                var mid = lo + (hi - lo) / 2;
                if (list[mid].ValidAt > sceneUt)
                {
                    hi = mid;
                }
                else
                {
                    lo = mid + 1;
                }
            }
            return lo - 1;
        }

        /// <summary>
        /// Read <paramref name="topic"/> as of a scene instant the caller
        /// already knows exactly, without reading
        /// <paramref name="vantage"/>'s cursor. Returns the latest sample with
        /// ValidAt &lt;= <paramref name="sceneUt"/>, or null if nothing had been
        /// recorded by then. The cursor is still moved forward to the scene, as
        /// the retention watermark <see cref="PruneToVantageCursors"/> reads,
        /// but it no longer clamps the answer.
        ///
        /// <para>This is the read a delivery carrying its own RECORD-TIME delay
        /// stamp wants (see <see cref="Courier"/>'s scheduled lanes): the stamp
        /// makes the scene exactly the sample's own ValidAt, so there is nothing
        /// for the freeze-on-recession clamp in
        /// <see cref="ReadAtVantage(string, string, double, double)"/> to
        /// protect. Going through the cursor anyway is actively wrong once the
        /// route changes mid-flight: post-change samples ride a different delay
        /// and can overtake the tail still crossing the old path, so the cursor
        /// ratchets to the newer scene and every older delivery behind it
        /// re-resolves to that same newer sample, putting duplicate frames on
        /// the wire and losing the tail. The clamp still governs
        /// <see cref="ReadAtVantage(string, string, double, double)"/>, which is
        /// what <see cref="DelayedStateReader"/> asks, because that genuinely
        /// does resolve "now minus whatever the delay currently is". A
        /// subscribe-time catch-up used to as well, and stopped once samples
        /// began carrying their own stamps: it picks the newest arrival off
        /// those and comes back through this instant read.</para>
        /// </summary>
        public ArchiveSample? ReadAtInstant(string topic, string vantage, double sceneUt, double nowUt = double.NaN)
        {
            NoteRead(topic, vantage, sceneUt);

            if (!_samplesByTopic.TryGetValue(topic, out var list) || list.Count == 0)
            {
                return null;
            }

            var found = LatestDeliveredAtOrBefore(list, sceneUt, vantage, nowUt);

            return found == null ? (ArchiveSample?)null : new ArchiveSample(found.Value, found.ValidAt, found.Epoch, found.Stamp, found.Id);
        }

        /// <summary>
        /// Read <paramref name="topic"/> through <paramref name="vantage"/>'s
        /// cursor. sceneUt = nowUt - delaySeconds, clamped to be monotonic
        /// non-decreasing per (topic, vantage) so the scene never rewinds even
        /// if delaySeconds grows faster than nowUt advances
        /// (freeze-on-recession). Returns the latest sample with
        /// ValidAt &lt;= scene, or null if nothing has "arrived" yet at that
        /// vantage.
        /// </summary>
        public ArchiveSample? ReadAtVantage(string topic, string vantage, double delaySeconds, double nowUt) =>
            ReadAtVantage(topic, vantage, delaySeconds, nowUt, out _);

        /// <summary>
        /// As <see cref="ReadAtVantage(string, string, double, double)"/>, also
        /// reporting the scene instant it actually used.
        ///
        /// <para>Needed because the scene is not <c>nowUt - delaySeconds</c> whenever
        /// the clamp bites: on a receding craft the delay grows faster than UT
        /// advances, and the cursor freezes rather than rewinding. A caller that
        /// recomputed the raw value would get an instant earlier than the one the
        /// answer came from, and would then see a sample apparently dated after its
        /// own view instant, which reads exactly like a future leak.</para>
        /// </summary>
        public ArchiveSample? ReadAtVantage(
            string topic, string vantage, double delaySeconds, double nowUt, out double sceneUt)
        {
            var rawScene = nowUt - delaySeconds;

            if (!_cursors.TryGetValue(topic, out var byVantage))
            {
                byVantage = new Dictionary<string, double>();
                _cursors[topic] = byVantage;
            }

            var scene = byVantage.TryGetValue(vantage, out var lastScene)
                ? Math.Max(rawScene, lastScene)
                : rawScene;
            byVantage[vantage] = scene;
            _readSincePrune.Add((topic, vantage));
            sceneUt = scene;

            if (!_samplesByTopic.TryGetValue(topic, out var list) || list.Count == 0)
            {
                return null;
            }

            var found = LatestDeliveredAtOrBefore(list, scene, vantage, nowUt);

            return found == null ? (ArchiveSample?)null : new ArchiveSample(found.Value, found.ValidAt, found.Epoch, found.Stamp, found.Id);
        }

        /// <summary>
        /// C#-ONLY addition. Drop samples no vantage can reach any more, keeping the
        /// one that is still current at <paramref name="cutoffUt"/>.
        ///
        /// <para>The archive grew without bound, and memory was the smaller half of
        /// the cost: <see cref="Courier"/> walks a topic's whole history on every
        /// subscribe to schedule what is still in flight, so the work per subscribe
        /// grew with the length of the session rather than with the number of
        /// samples actually in flight.</para>
        ///
        /// <para><b>The rule is not "drop everything older than the cutoff", and the
        /// difference is the whole of the correctness here.</b>
        /// <see cref="ReadAtVantage"/> answers with the latest sample at or before
        /// the vantage instant, so a slow-changing topic that recorded once and then
        /// said nothing for hours has an old sample as its current value. Dropping it
        /// leaves the channel answering null forever, with no exception and nothing
        /// in a log. So the newest sample at or before the cutoff is kept, and only
        /// what precedes it goes.</para>
        ///
        /// <para>What makes this safe to do at all: after a prune, a read that would
        /// have needed a dropped sample finds nothing at or before its instant and
        /// returns null. It never falls forward onto a newer sample, which would
        /// show a vantage something its light has not yet carried.</para>
        ///
        /// <para>C#-only for the same reason <see cref="ResetTimeline"/> is: the
        /// TypeScript reference is a test double that runs for milliseconds and
        /// cannot exhibit unbounded growth. Retention is deliberately outside the
        /// conformed contract. Read behaviour, which is conformed, is unchanged
        /// inside the window by construction.</para>
        /// </summary>
        /// <summary>
        /// Drop what precedes the newest sample at or before <paramref name="cutoffUt"/>,
        /// keeping that sample and the topic's first one.
        ///
        /// <para>Two things are retained rather than one, and the second was found by
        /// a test rather than reasoned out. The newest sample at or before the cutoff
        /// is the value still current there, so retention starts at it and not after
        /// it. The first sample is kept as well because a cursor only describes a
        /// vantage that exists now, and a rewind resurrects the need for older
        /// history: quickloading to an instant below every cursor leaves the earliest
        /// sample as the only answer for the span between the topic's birth and its
        /// second sample.</para>
        ///
        /// <para>The limit this accepts, stated rather than discovered later: a
        /// rewind to the middle of a pruned span cannot be answered from the archive,
        /// and a subscriber joining in that window sees the birth value until the
        /// next sample is recorded. On a live mod that is about a second, because the
        /// channels re-record continuously; the alternative is keeping every sample
        /// forever against a rewind that may never come.</para>
        /// </summary>
        private static void RetainFrom(List<Sample> list, double cutoffUt, double nowUt)
        {
            if (list.Count < 3)
            {
                // Nothing to gain, and with two samples the pair is already the birth
                // value and the current one.
                return;
            }

            var keepFrom = IndexAtOrBefore(list, cutoffUt);

            /*
             * The instant can be archived more than once, each copy stamped for a
             * different vantage: one kept for the seat aboard the craft, which no
             * other vantage has been told of, and one delivered to a command centre
             * in the dump on regain. Which of them a given vantage may read is
             * decided by its stamp at read time, so every copy of the cut instant
             * stays, not only the last.
             */
            while (keepFrom > 0 && list[keepFrom - 1].ValidAt == list[keepFrom].ValidAt)
            {
                keepFrom--;
            }

            // Index 0 is the birth sample and is kept, so the drop starts at 1.
            if (keepFrom > 1)
            {
                var stillCurrent = StillCurrentBefore(list, keepFrom, nowUt);
                var drop = new List<int>();
                for (var at = 1; at < keepFrom; at++)
                {
                    if (stillCurrent == null || !stillCurrent.Contains(at))
                    {
                        drop.Add(at);
                    }
                }
                Drop(list, drop);
            }
        }

        /// <summary>
        /// Drops the samples at <paramref name="drop"/>, which is ascending and never names
        /// the first, and notes on the ones that stay what each vantage has lost after them
        /// (see <see cref="IsMissingSince"/>).
        /// </summary>
        private static void Drop(List<Sample> list, List<int> drop, bool noteThem = true)
        {
            if (drop.Count == 0)
            {
                return;
            }
            NoteDropped(list, drop, noteThem);
            var next = 0;
            var write = drop[0];
            for (var read = write; read < list.Count; read++)
            {
                if (next < drop.Count && drop[next] == read)
                {
                    next++;
                    continue;
                }
                list[write++] = list[read];
            }
            list.RemoveRange(write, list.Count - write);
        }

        /*
         * Each dropped stretch is noted on the sample just before it, whoever that one
         * was for. A vantage holding it or an older one has lost what came after, and a
         * vantage holding a newer one has not.
         */
        private static void NoteDropped(List<Sample> list, List<int> drop, bool noteThem)
        {
            var stayed = drop[0] - 1;
            for (var i = 0; i < drop.Count; i++)
            {
                if (i > 0 && drop[i] != drop[i - 1] + 1)
                {
                    stayed = drop[i] - 1;
                }
                var sample = list[drop[i]];
                if (sample.DroppedAfter != null)
                {
                    Note(list[stayed], sample.DroppedAfter);
                }
                if (!noteThem)
                {
                    continue;
                }
                var notes = list[stayed].DroppedAfter ??= new List<Dropped>();
                var dropped = new Dropped(null, sample.ValidAt, sample.ValidAt, sample.Stamp);
                if (sample.Stamp == null || !sample.Stamp.IsDeliveryIndexed)
                {
                    NoteForAll(notes, dropped);
                    continue;
                }
                for (var row = 0; row < sample.Stamp.RowCount; row++)
                {
                    NoteForOne(notes, dropped.For(sample.Stamp.RowAt(row).Vantage));
                }
            }
        }

        private static void Note(Sample stayed, List<Dropped> dropped)
        {
            var notes = stayed.DroppedAfter ??= new List<Dropped>();
            foreach (var note in dropped)
            {
                if (note.Vantage == null)
                {
                    NoteForAll(notes, note);
                    continue;
                }
                NoteForOne(notes, note);
            }
        }

        private static void NoteForOne(List<Dropped> notes, Dropped dropped)
        {
            var at = notes.FindIndex(held => held.Vantage == dropped.Vantage);
            if (at < 0)
            {
                notes.Add(dropped);
                return;
            }
            notes[at] = notes[at].Joined(dropped);
        }

        /*
         * One note stands for every vantage, so it keeps the stamp that reaches those
         * with no row of their own, and a vantage only the other stamp reaches gets a
         * note to itself.
         */
        private static void NoteForAll(List<Dropped> notes, Dropped dropped)
        {
            var at = notes.FindIndex(held => held.Vantage == null);
            if (at < 0)
            {
                notes.Add(dropped);
                return;
            }
            var stays = notes[at];
            if (ReferenceEquals(stays.Stamp, dropped.Stamp))
            {
                notes[at] = stays.Joined(dropped);
                return;
            }
            var other = dropped;
            if (!stays.IsForAnyWithNoRow && dropped.IsForAnyWithNoRow)
            {
                other = stays;
                stays = dropped;
            }
            var joined = other.IsForAnyWithNoRow;
            notes[at] = joined ? stays.Joined(other) : stays;
            foreach (var stamp in new[] { stays.Stamp, other.Stamp })
            {
                for (var row = 0; stamp != null && row < stamp.RowCount; row++)
                {
                    var vantage = stamp.RowAt(row).Vantage;
                    if (other.IsFor(vantage) && !(joined && notes[at].IsFor(vantage)))
                    {
                        NoteForOne(notes, other.For(vantage));
                    }
                }
            }
        }

        /*
         * The samples before the run at keepFrom that are still, for some vantage, the
         * newest one to have arrived or the newest one sent there. A later sample
         * that never arrives at a vantage replaces nothing there: a craft that is
         * lost or destroyed out of contact goes on being recorded, and a command
         * centre still has the last reading it was sent.
         */
        private static HashSet<int>? StillCurrentBefore(List<Sample> list, int keepFrom, double nowUt)
        {
            var newest = keepFrom;
            while (newest + 1 < list.Count && list[newest + 1].ValidAt == list[keepFrom].ValidAt)
            {
                newest++;
            }
            HashSet<int>? kept = null;
            foreach (var vantage in VantagesSentAny(list, newest))
            {
                var sent = false;
                for (var at = newest; at > 0; at--)
                {
                    var arrivesAt = list[at].ValidAt + (list[at].Stamp?.For(vantage) ?? 0.0);
                    if (double.IsPositiveInfinity(arrivesAt))
                    {
                        continue;
                    }
                    var arrived = arrivesAt <= nowUt;
                    if (at < keepFrom && (arrived || !sent))
                    {
                        (kept ??= new HashSet<int>()).Add(at);
                    }
                    if (arrived)
                    {
                        break;
                    }
                    sent = true;
                }
            }
            return kept;
        }

        // Stands for every vantage no stamp has a row for, and is the name of none.
        private const string AnyWithNoRow = "\0";

        /// <summary>Every vantage some sample from <paramref name="oldest"/> up to <paramref name="newest"/> has a row for, and <see cref="AnyWithNoRow"/>.</summary>
        private static HashSet<string> VantagesSentAny(List<Sample> list, int newest, int oldest = 1)
        {
            var vantages = new HashSet<string> { AnyWithNoRow };
            DelayStamp? noted = null;
            for (var at = newest; at >= oldest; at--)
            {
                var stamp = list[at].Stamp;
                if (stamp == null || ReferenceEquals(stamp, noted))
                {
                    continue;
                }
                noted = stamp;
                for (var row = 0; row < stamp.RowCount; row++)
                {
                    vantages.Add(stamp.RowAt(row).Vantage);
                }
            }
            return vantages;
        }

        public void PruneBefore(double cutoffUt)
        {
            foreach (var entry in _samplesByTopic)
            {
                if (entry.Value.Count == 0)
                {
                    continue;
                }

                RetainFrom(entry.Value, cutoffUt, double.PositiveInfinity);
            }
        }

        /// <summary>
        /// C#-ONLY addition. Prune each topic to the oldest vantage still reading it.
        ///
        /// <para>Needs no knowledge of delays, which is the point: a vantage's cursor
        /// already records where that vantage reads from, and
        /// <see cref="ReadAtVantage"/> only ever moves a cursor forward. So the
        /// oldest cursor on a topic bounds what any current vantage can still reach.
        /// Pruning to the newest cursor instead would delete what a lagging vantage
        /// has not read yet, which is precisely the data a distant command centre is
        /// waiting on.</para>
        ///
        /// <para>A topic no vantage has read is left alone. No cursor is no evidence
        /// about what is reachable, and a topic nobody has subscribed to yet is
        /// exactly the one whose history a first subscriber will ask for.</para>
        ///
        /// <para><paramref name="owedFloorByTopic"/> gives, per topic, the oldest
        /// scene the caller still owes a scheduled delivery, and that topic's cutoff
        /// never rises above it. A cursor stopped being the whole story once a
        /// delivery began carrying its own record-time delay (see
        /// <see cref="ReadAtInstant"/>): a route that shortens mid-flight lets
        /// post-change samples overtake the tail still crossing the old path, so the
        /// newest scene read runs ahead of the oldest scene still owed, and pruning
        /// to the cursor alone would drop a sample a delivery is about to ask for.
        /// A missing entry (or <c>null</c>) means nothing is owed there.</para>
        ///
        /// <para>A cursor stands only while something still reads there. When
        /// <paramref name="stillReading"/> is given, a cursor it does not name and
        /// that no read has moved since the last prune is dropped first: its
        /// vantage has gone, and left standing it would hold every later sample
        /// on its topic for the rest of the timeline.</para>
        ///
        /// <para>A sample only some vantages have received is held for those alone (see
        /// <see cref="RetainForWhoeverHasThem"/>). <paramref name="savedUts"/> are the
        /// instants of the saves that can still be loaded, which it is also held for. That
        /// rests on a newer sample replacing an older one, so a topic
        /// <paramref name="isEvent"/> names is held for its slowest reader instead.</para>
        /// </summary>
        public void PruneToVantageCursors(
            IDictionary<string, double>? owedFloorByTopic = null,
            Func<string, string, bool>? stillReading = null,
            double historyFloorUt = double.NegativeInfinity,
            Func<string, double>? keptFromByTopic = null,
            IReadOnlyList<double>? savedUts = null,
            double nowUt = double.PositiveInfinity,
            Func<string, bool>? isEvent = null)
        {
            if (stillReading != null)
            {
                ForgetDepartedCursors(stillReading);
            }
            _readSincePrune.Clear();

            foreach (var entry in _samplesByTopic)
            {
                if (!_cursors.TryGetValue(entry.Key, out var byVantage) || byVantage.Count == 0)
                {
                    continue;
                }

                var owedFrom = owedFloorByTopic != null && owedFloorByTopic.TryGetValue(entry.Key, out var owed)
                    ? owed
                    : double.MaxValue;
                var passed = double.MaxValue;
                foreach (var scene in byVantage.Values)
                {
                    if (scene < passed)
                    {
                        passed = scene;
                    }
                }
                var oldest = Math.Min(owedFrom, passed);
                /*
                 * A save the game can still load rewinds the timeline to its UT, and
                 * the sample current there is older than any cursor by then.
                 */
                if (!double.IsNegativeInfinity(historyFloorUt) && historyFloorUt < oldest)
                {
                    oldest = historyFloorUt;
                }
                var keptFrom = keptFromByTopic?.Invoke(entry.Key) ?? double.MaxValue;
                if (keptFrom < oldest)
                {
                    oldest = keptFrom;
                }

                if (_reachedSome.Contains(entry.Key) && isEvent?.Invoke(entry.Key) != true)
                {
                    RetainForWhoeverHasThem(entry.Value, oldest, Math.Min(owedFrom, keptFrom), byVantage, savedUts, nowUt);
                }
                else
                {
                    RetainFrom(entry.Value, oldest, nowUt);
                }
                SettleSharedInstants(entry.Key, entry.Value, passed, Math.Min(owedFrom, keptFrom));
            }
        }

        /// <summary>
        /// <see cref="RetainFrom"/> for a topic holding samples only some vantages have
        /// received, which a craft out of contact makes one of every reading.
        ///
        /// <para>A sample every vantage may read goes by <paramref name="cutoffUt"/>, and
        /// the newest at or before it stays, with those <see cref="StillCurrentBefore"/>
        /// names. Any other is held only by the vantages that
        /// have it: while it is the newest one of those can be shown at its own cursor
        /// or later, so a cursor standing at a centre the craft cannot reach holds
        /// none of them, and the newest each vantage has always stays for a screen that
        /// opens there next. It also stays while it is still on its way, from
        /// <paramref name="wholeFromUt"/> on, and where a load of one of
        /// <paramref name="savedUts"/> would show it or still have it on its way.</para>
        /// </summary>
        private static void RetainForWhoeverHasThem(
            List<Sample> list,
            double cutoffUt,
            double wholeFromUt,
            Dictionary<string, double> cursors,
            IReadOnlyList<double>? savedUts,
            double nowUt)
        {
            var drop = new List<int>();
            var newerAt = new Dictionary<string, double>();
            var shownAtSave = new HashSet<(double SavedUt, string Vantage)>();
            Sample? newerForAll = null;
            var currentForAll = double.NaN;
            var cutAt = IndexAtOrBefore(list, cutoffUt);
            var stillCurrent = cutAt > 0 ? StillCurrentBefore(list, cutAt, nowUt) : null;
            for (var at = list.Count - 1; at > 0; at--)
            {
                var sample = list[at];
                var stamp = sample.Stamp;
                if (stamp == null || !stamp.IsDeliveryIndexed)
                {
                    if (sample.ValidAt <= cutoffUt)
                    {
                        if (sample.ValidAt < currentForAll)
                        {
                            if (stillCurrent == null || !stillCurrent.Contains(at))
                            {
                                drop.Add(at);
                            }
                            continue;
                        }
                        currentForAll = sample.ValidAt;
                    }
                    if (stamp == null || sample.ValidAt + stamp.LongestSeconds() <= nowUt)
                    {
                        newerForAll = sample;
                    }
                    continue;
                }

                var keep = sample.ValidAt >= wholeFromUt;
                for (var row = 0; row < stamp.RowCount; row++)
                {
                    var (vantage, seconds) = stamp.RowAt(row);
                    var arrivedAt = sample.ValidAt + seconds;
                    if (savedUts != null)
                    {
                        foreach (var savedUt in savedUts)
                        {
                            keep |= sample.ValidAt <= savedUt && (arrivedAt > savedUt || shownAtSave.Add((savedUt, vantage)));
                        }
                    }
                    if (arrivedAt > nowUt)
                    {
                        keep = true;
                        continue;
                    }
                    var newer = newerAt.TryGetValue(vantage, out var own) ? own : double.PositiveInfinity;
                    if (newerForAll != null && !double.IsPositiveInfinity(newerForAll.Stamp?.For(vantage) ?? 0.0))
                    {
                        newer = Math.Min(newer, newerForAll.ValidAt);
                    }
                    // Without the clock nothing says what has arrived, so a vantage with no cursor is taken to read from the cutoff.
                    var unread = double.IsPositiveInfinity(nowUt) ? cutoffUt : double.MaxValue;
                    var shownFrom = Math.Min(wholeFromUt, cursors.TryGetValue(vantage, out var cursor) ? cursor : unread);
                    keep |= newer > shownFrom;
                    newerAt[vantage] = sample.ValidAt;
                }
                if (!keep)
                {
                    drop.Add(at);
                }
            }
            drop.Reverse();
            Drop(list, drop);
        }

        /// <summary>
        /// Drops, from each run of samples sharing one instant, those no read can
        /// answer with any more, for every instant at or before
        /// <paramref name="passedUt"/> and before <paramref name="beforeUt"/>.
        ///
        /// <para>A read answers with the newest sample at or before its instant,
        /// passing over only a copy stamped for another command centre that has
        /// not reached the reader. So once a run holds a sample that arrives
        /// wherever the ones before it do, nothing recorded before that sample at
        /// the same instant is ever the answer. The topic's first sample is kept, as
        /// a prune keeps it.</para>
        ///
        /// <para>The caller passes the oldest instant every vantage reading the
        /// topic has been told of, and the oldest instant something is still owed
        /// or kept from, so no sample still to be delivered shares an instant
        /// that is settled here.</para>
        /// </summary>
        private void SettleSharedInstants(string topic, List<Sample> list, double passedUt, double beforeUt)
        {
            /*
             * A clock that stands still records every sample at one instant, where a
             * prune to a cutoff drops nothing. Each prune settles only what was
             * recorded since the last, so the work follows the records and not the
             * length of the history a save or a lane holds back.
             */
            var from = 1;
            if (_settledThrough.TryGetValue(topic, out var settledThrough))
            {
                from = Math.Max(1, IndexAtOrBefore(list, settledThrough) + 1);
                while (from > 1 && list[from - 1].ValidAt == settledThrough)
                {
                    from--;
                }
            }

            var write = from;
            var read = from;
            while (read < list.Count)
            {
                var instant = list[read].ValidAt;
                if (!(instant <= passedUt) || !(instant < beforeUt))
                {
                    break;
                }
                var end = read;
                while (end + 1 < list.Count && list[end + 1].ValidAt == instant)
                {
                    end++;
                }
                var keep = read;
                for (var i = end; i > read; i--)
                {
                    if (ArrivesWhereverTheyDo(list, read, i))
                    {
                        keep = i;
                        break;
                    }
                }
                for (var i = read; i < keep; i++)
                {
                    var notes = list[i].DroppedAfter;
                    if (notes != null)
                    {
                        Note(list[keep], notes);
                    }
                }
                for (var i = keep; i <= end; i++)
                {
                    list[write++] = list[i];
                }
                _settledThrough[topic] = instant;
                read = end + 1;
            }

            if (write < read)
            {
                list.RemoveRange(write, read - write);
            }
        }

        /// <summary>Whether the sample at <paramref name="at"/> arrives at every vantage that one from <paramref name="from"/> up to it does.</summary>
        private static bool ArrivesWhereverTheyDo(List<Sample> list, int from, int at)
        {
            var stamp = list[at].Stamp;
            if (stamp == null)
            {
                return true;
            }
            if (stamp.IsDeliveryIndexed)
            {
                return false;
            }
            foreach (var vantage in VantagesSentAny(list, at, from))
            {
                if (!double.IsPositiveInfinity(stamp.For(vantage)))
                {
                    continue;
                }
                for (var i = from; i < at; i++)
                {
                    if (!double.IsPositiveInfinity(list[i].Stamp?.For(vantage) ?? 0.0))
                    {
                        return false;
                    }
                }
            }
            return true;
        }

        private void ForgetDepartedCursors(Func<string, string, bool> stillReading)
        {
            List<(string Topic, string Vantage)>? departed = null;
            foreach (var topic in _cursors)
            {
                foreach (var vantage in topic.Value.Keys)
                {
                    if (!_readSincePrune.Contains((topic.Key, vantage)) && !stillReading(topic.Key, vantage))
                    {
                        (departed ??= new List<(string, string)>()).Add((topic.Key, vantage));
                    }
                }
            }
            if (departed == null)
            {
                return;
            }
            foreach (var (topic, vantage) in departed)
            {
                var byVantage = _cursors[topic];
                byVantage.Remove(vantage);
                if (byVantage.Count == 0)
                {
                    _cursors.Remove(topic);
                }
            }
        }

        /// <summary>
        /// C#-ONLY addition, for the timeline-reset (quickload/rewind) fix,
        /// see <see cref="Courier.ResetTimeline"/>'s call site, which invokes
        /// this for every node's archive right before resetting the clock.
        ///
        /// Drops every sample recorded ahead of the new timeline
        /// (<c>ValidAt &gt; ut</c>), for every topic, and clears every
        /// (topic, vantage) cursor outright. Both are necessary:
        ///
        /// <list type="bullet">
        /// <item><description>Without dropping future samples, a subscriber
        /// reading through <see cref="ReadAtVantage"/> after the reset can
        /// still find (and keep re-returning) the abandoned pre-reset
        /// timeline's latest sample: the "stale ghost data" defect: with
        /// zero delay, a vantage's cursor gets pinned to the old timeline's
        /// peak UT, and every read after a rewind to a lower UT clamps back
        /// up to that stale peak (<c>Math.Max(rawScene, lastScene)</c>) and
        /// finds the old high-ValidAt sample instead of anything freshly
        /// recorded on the new timeline.</description></item>
        /// <item><description>Dropping samples alone is not enough: the
        /// cursor clamp itself must also be cleared, because
        /// <see cref="ReadAtVantage"/>'s monotonic "never rewinds" guarantee
        /// is only a valid invariant within one timeline. A cursor value
        /// computed against the abandoned timeline (e.g. pinned to UT 100)
        /// would otherwise keep clamping every post-reset read at UT 20 back
        /// up to 100 even though no sample above 20 still exists after the
        /// prune above: silently freezing the vantage forever instead of
        /// merely serving stale data once.</description></item>
        /// </list>
        ///
        /// Deliberately archive-wide (every topic, every vantage) rather than
        /// scoped to one topic: a quickload abandons the whole timeline, not
        /// one channel's slice of it, and <see cref="Courier.ResetTimeline"/>
        /// already resets its own unrelated state (pending commands, the
        /// clock) unconditionally for the same reason.
        ///
        /// A sample at or before <paramref name="ut"/> that waited before it was sent,
        /// and was sent or carried to one vantage after it, is taken back from every
        /// vantage it had not reached by then and handed to the caller, which owes it
        /// again. One sent to everybody by <paramref name="ut"/> stays and is on its way.
        /// </summary>
        public IReadOnlyList<UndoneArrival> ResetTimeline(double ut)
        {
            _resetTo = ut;
            var undone = new List<UndoneArrival>();
            foreach (var entry in _samplesByTopic)
            {
                entry.Value.RemoveAll(s => s.ValidAt > ut);
                TakeBackArrivalsAfter(ut, entry.Key, entry.Value, undone);
                foreach (var sample in entry.Value)
                {
                    var notes = sample.DroppedAfter;
                    notes?.RemoveAll(dropped => dropped.FirstUt > ut);
                    for (var i = 0; notes != null && i < notes.Count; i++)
                    {
                        notes[i] = notes[i].EndingBy(ut);
                    }
                }
            }

            _cursors.Clear();
            _readSincePrune.Clear();
            _settledThrough.Clear();
            return undone;
        }

        // An arrival is kept as seconds after ValidAt, so adding the two back can miss the instant by a rounding.
        private const double ArrivalToleranceSeconds = 1e-6;

        private static void TakeBackArrivalsAfter(double ut, string topic, List<Sample> list, List<UndoneArrival> undone)
        {
            var kept = 0;
            for (var i = 0; i < list.Count; i++)
            {
                var sample = list[i];
                if (StaysAfterReset(ut, topic, sample, undone))
                {
                    list[kept++] = sample;
                    continue;
                }
                if (sample.DroppedAfter != null && kept > 0)
                {
                    var before = list[kept - 1];
                    before.DroppedAfter = before.DroppedAfter == null
                        ? sample.DroppedAfter
                        : before.DroppedAfter.Concat(sample.DroppedAfter).ToList();
                }
            }
            list.RemoveRange(kept, list.Count - kept);
        }

        private static bool StaysAfterReset(double ut, string topic, Sample sample, List<UndoneArrival> undone)
        {
            var stamp = sample.Stamp;
            var within = ut - sample.ValidAt + ArrivalToleranceSeconds;
            if (stamp == null || !(stamp.IsDeliveryIndexed || stamp.IncludesWait))
            {
                return true;
            }
            var was = new ArchiveSample(sample.Value, sample.ValidAt, sample.Epoch, stamp, sample.Id);
            if (!stamp.IsDeliveryIndexed)
            {
                if (stamp.SentSeconds <= within)
                {
                    return true;
                }
                undone.Add(new UndoneArrival("", topic, null, was, null));
                return false;
            }
            sample.Stamp = stamp.Without(i =>
            {
                var (vantage, seconds) = stamp.RowAt(i);
                var journey = stamp.JourneyAt(i);
                // One whose journey nobody stated is taken to have been on its way.
                if (seconds <= within || journey == null)
                {
                    return false;
                }
                undone.Add(new UndoneArrival("", topic, vantage, was, journey));
                return true;
            });
            return sample.Stamp != null;
        }

        /// <summary>Whether the sample of <paramref name="topic"/> under <paramref name="id"/>, made at <paramref name="validAtUt"/>, is one <paramref name="vantage"/> has been handed.</summary>
        public bool HasReached(string topic, long id, double validAtUt, string vantage)
        {
            if (!_samplesByTopic.TryGetValue(topic, out var list))
            {
                return false;
            }
            for (var i = IndexAtOrBefore(list, validAtUt); i >= 0 && list[i].ValidAt == validAtUt; i--)
            {
                if (list[i].Id == id && list[i].Stamp is { IsDeliveryIndexed: true } stamp && !double.IsPositiveInfinity(stamp.For(vantage)))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>
        /// Whether a prune has dropped a sample of <paramref name="topic"/> newer than the
        /// one at <paramref name="heldUt"/>, made at or before <paramref name="sceneUt"/> and
        /// sent to <paramref name="vantage"/>. The one held is then the newest left there
        /// and not what was current, which only a rewind into a pruned stretch brings
        /// about. A vantage that was never sent the dropped samples has lost nothing, and
        /// neither has any once a later sample has reached it.
        /// </summary>
        public bool IsMissingSince(string topic, double heldUt, string vantage, double sceneUt)
        {
            if (!_samplesByTopic.TryGetValue(topic, out var list))
            {
                return false;
            }
            var throughUt = Math.Min(sceneUt, _resetTo);
            return AnyDroppedAfter(
                list, IndexAtOrBefore(list, throughUt), heldUt, vantage,
                dropped => dropped.FirstUt <= throughUt && dropped.LastUt > heldUt);
        }

        /// <summary>
        /// Whether a prune has dropped a sample of <paramref name="topic"/> newer than the
        /// one at <paramref name="heldUt"/> that has reached <paramref name="vantage"/>.
        /// The one held is then the newest left there and not the newest it was sent,
        /// which a prune for a nearer vantage brings about while nobody reads at this one.
        /// </summary>
        /// <param name="topic">The topic the held sample is of.</param>
        /// <param name="heldUt">The instant the held sample describes.</param>
        /// <param name="vantage">The vantage the held sample is about to be shown at.</param>
        /// <param name="hasReached">Whether the samples from the first instant to the second, sent under the stamp, have begun to arrive at <paramref name="vantage"/>.</param>
        public bool HasLostWhatReached(string topic, double heldUt, string vantage, Func<double, double, DelayStamp?, bool> hasReached) =>
            _samplesByTopic.TryGetValue(topic, out var list)
            && AnyDroppedAfter(
                list, list.Count - 1, heldUt, vantage,
                dropped => dropped.LastUt > heldUt && hasReached(dropped.FirstUt, dropped.LastUt, dropped.Stamp));

        private static bool AnyDroppedAfter(List<Sample> list, int from, double heldUt, string vantage, Func<Dropped, bool> counts)
        {
            for (var at = from; at >= 0 && list[at].ValidAt >= heldUt; at--)
            {
                var notes = list[at].DroppedAfter;
                for (var i = 0; notes != null && i < notes.Count; i++)
                {
                    if (notes[i].IsFor(vantage) && counts(notes[i]))
                    {
                        return true;
                    }
                }
            }
            return false;
        }

        /// <summary>
        /// C#-ONLY addition, for the M2 "archive-derived birth" rewind fix,
        /// see <c>Sitrep.Host.ChannelEngine</c>'s <c>_born</c> field and its
        /// rewind branch in <c>ProcessTick</c>. Whether <paramref name="topic"/>
        /// currently has any surviving sample at all (post-prune, i.e. call
        /// this after <see cref="ResetTimeline"/> has already dropped
        /// everything ahead of the new timeline): a real value or a
        /// tombstone (null <c>Value</c>) both count.
        ///
        /// This is what lets <c>ChannelEngine</c> recompute its per-topic
        /// "has this channel ever emitted a sample" birth-guard directly
        /// from ground truth (the archive) rather than blanket-clearing it
        /// on every rewind: a topic whose surviving tail is a real value
        /// stays "born" so the next null mapper result still flows into
        /// <c>Decide</c> and corrects the stale archived value with a
        /// tombstone; a topic whose surviving tail is already a tombstone
        /// also stays "born": otherwise a continuously-connected subscriber
        /// who was never actually delivered that tombstone (e.g. its
        /// delivery was still in flight and got dropped by the rewind, see
        /// <c>Sitrep.Core.Courier.ResetTimeline</c>) would never be told of
        /// the absence: no cadence/reset keyframe would ever re-announce it,
        /// contradicting the streaming-delay design's keyframe-re-emits-on-
        /// cadence rule. Only a topic with no surviving sample at all (never
        /// recorded, or everything recorded got pruned by the rewind) is not
        /// born, so a null mapper result keeps being skipped rather than
        /// emitting a spurious tombstone for a subject that never had this
        /// data in the first place.
        /// </summary>
        public bool HasAnyTail(string topic)
        {
            return _samplesByTopic.TryGetValue(topic, out var list) && list.Count > 0;
        }

        /// <summary>
        /// Capture the full archive state: every topic's samples plus every
        /// (topic, vantage) cursor's clamped scene: as a plain <see cref="ArchiveState"/>
        /// POCO (BCL types only; no serialization happens here). Turning this
        /// into the ScenarioModule blob persisted across quicksave/quickload
        /// is an M5b concern (generated Contract serializers), deliberately
        /// out of scope for <c>Sitrep.Core</c>. Cursor entries are captured
        /// even for a topic with no recorded samples: <see cref="ReadAtVantage"/>
        /// sets a cursor unconditionally, before checking whether the topic
        /// has any samples, so an "arrived nothing yet" read still has cursor
        /// state worth preserving.
        /// </summary>
        /// <summary>
        /// A snapshot's copy of a stamp's per-vantage rows, or null when there
        /// were none. A fresh map every time, because <see cref="ArchiveState"/>
        /// is a plain POCO a caller may go on to mutate, while a
        /// <see cref="DelayStamp"/> is immutable and shared across every sample
        /// recorded under it.
        /// </summary>
        private static Dictionary<string, double>? CopyStampRows(DelayStamp? stamp)
        {
            return stamp?.ByVantage();
        }

        public ArchiveState Snapshot()
        {
            var topics = new HashSet<string>(_samplesByTopic.Keys);
            topics.UnionWith(_cursors.Keys);

            var state = new ArchiveState { NextSampleId = _nextSampleId };
            foreach (var topic in topics)
            {
                var topicState = new ArchiveTopicState { Topic = topic };

                if (_samplesByTopic.TryGetValue(topic, out var list))
                {
                    foreach (var sample in list)
                    {
                        topicState.Samples.Add(new ArchiveSampleState
                        {
                            Value = sample.Value,
                            ValidAt = sample.ValidAt,
                            Epoch = sample.Epoch,
                            DelayBase = sample.Stamp?.BaseSeconds,
                            DelayByVantage = CopyStampRows(sample.Stamp),
                            Id = sample.Id,
                        });
                    }
                }

                if (_cursors.TryGetValue(topic, out var byVantage))
                {
                    foreach (var pair in byVantage)
                    {
                        topicState.Cursors.Add(new ArchiveCursorState
                        {
                            Vantage = pair.Key,
                            Scene = pair.Value,
                        });
                    }
                }

                state.Topics.Add(topicState);
            }

            return state;
        }

        /// <summary>
        /// Reconstruct an <see cref="Archive"/> from a previously-captured
        /// <see cref="Snapshot"/>, identical in both samples and cursor
        /// positions: including a frozen (receded) cursor, which is restored
        /// as-is rather than reset, so a subsequent <see cref="ReadAtVantage"/>
        /// call on the restored archive reproduces exactly what the original
        /// archive would have returned.
        /// </summary>
        public static Archive Restore(ArchiveState state)
        {
            var archive = new Archive { _nextSampleId = state.NextSampleId };

            foreach (var topicState in state.Topics)
            {
                if (topicState.Samples.Count > 0)
                {
                    var list = new List<Sample>(topicState.Samples.Count);
                    foreach (var sampleState in topicState.Samples)
                    {
                        list.Add(new Sample
                        {
                            Value = sampleState.Value,
                            ValidAt = sampleState.ValidAt,
                            Epoch = sampleState.Epoch,
                            Stamp = sampleState.DelayBase == null
                                ? null
                                : new DelayStamp(sampleState.DelayBase.Value, sampleState.DelayByVantage),
                            Id = sampleState.Id,
                        });
                    }
                    archive._samplesByTopic[topicState.Topic] = list;
                }

                if (topicState.Cursors.Count > 0)
                {
                    var byVantage = new Dictionary<string, double>(topicState.Cursors.Count);
                    foreach (var cursorState in topicState.Cursors)
                    {
                        byVantage[cursorState.Vantage] = cursorState.Scene;
                    }
                    archive._cursors[topicState.Topic] = byVantage;
                }
            }

            return archive;
        }
    }

    /// <summary>
    /// Plain BCL-only POCO snapshot of an <see cref="Archive"/>'s full state
    /// (all topics' samples + all (topic, vantage) cursor positions). See
    /// <see cref="Archive.Snapshot"/> / <see cref="Archive.Restore"/>.
    ///
    /// Deliberately not serialization-aware: <c>Sitrep.Core</c> has zero
    /// external dependencies (BCL-only, netstandard2.0), so this type carries
    /// no JSON attributes and no converter. Turning it into a persisted blob
    /// (e.g. for a quicksave/quickload ScenarioModule) is an M5b concern,
    /// done with the generated Contract serializers, outside this project.
    /// Because no serialization happens here, each sample's <c>object?</c>
    /// <see cref="ArchiveSampleState.Value"/> is copied as-is by
    /// <see cref="Archive.Snapshot"/> / <see cref="Archive.Restore"/>, so its
    /// original CLR type (double / string / bool / null) is preserved
    /// trivially.
    /// </summary>
    public sealed class ArchiveState
    {
        public List<ArchiveTopicState> Topics { get; set; } = new List<ArchiveTopicState>();

        /// <summary>The id the restored archive gives the next sample it records, so no restored id is handed out again.</summary>
        public long NextSampleId { get; set; } = 1;
    }

    /// <summary>One topic's samples and cursor positions within an <see cref="ArchiveState"/>.</summary>
    public sealed class ArchiveTopicState
    {
        public string Topic { get; set; } = string.Empty;
        public List<ArchiveSampleState> Samples { get; set; } = new List<ArchiveSampleState>();
        public List<ArchiveCursorState> Cursors { get; set; } = new List<ArchiveCursorState>();
    }

    /// <summary>One recorded sample within an <see cref="ArchiveTopicState"/>.</summary>
    public sealed class ArchiveSampleState
    {
        public object? Value { get; set; }
        public double ValidAt { get; set; }
        public int Epoch { get; set; }

        /// <summary>
        /// The recorded sample's <see cref="ArchiveSample.Stamp"/>, flattened
        /// into BCL data: the vantage-independent base, and the explicit
        /// per-vantage rows when there were any. Null base means the sample
        /// carried no stamp. Dropping the stamp across a quicksave would put
        /// the whole backlog back on the live ledger the moment a save was
        /// loaded, which is the defect this exists to close.
        /// </summary>
        public double? DelayBase { get; set; }

        public Dictionary<string, double>? DelayByVantage { get; set; }

        /// <summary>The sample's <see cref="ArchiveSample.SampleId"/>.</summary>
        public long Id { get; set; }
    }

    /// <summary>One vantage's clamped cursor scene within an <see cref="ArchiveTopicState"/>.</summary>
    public sealed class ArchiveCursorState
    {
        public string Vantage { get; set; } = string.Empty;
        public double Scene { get; set; }
    }
}
