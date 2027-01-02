using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;

namespace Sitrep.Host
{
    /// <summary>
    /// Telemetry a craft took while it had no path to a command centre, carried to
    /// each centre as spans: a craft hands its recording to the next node by the
    /// plan, a relay holds it until its own link onward is up, and the centre
    /// receives it when it lands. Courier-thread state throughout.
    /// </summary>
    public sealed partial class ChannelEngine
    {
        /// <summary>
        /// How old, in game seconds, the oldest sample of a craft's recording may
        /// be before the recording is handed to the network as spans. A span is a
        /// message with a route, so handing over every sample as it is taken would
        /// make a message per sample per topic; waiting this long makes it one per
        /// topic per craft per centre.
        /// </summary>
        internal const double SpanBatchSeconds = 10.0;

        /// <summary>
        /// The same wait while the craft has a link to something: a window may
        /// close before a longer wait is over, and what was not handed on by then
        /// stays aboard until the next one.
        /// </summary>
        internal const double SpanLinkedBatchSeconds = 2.0;

        /// <summary>How many samples a craft may hold before they are handed over whatever their age.</summary>
        internal const int SpanBatchSamples = 256;

        // Samples a span delivered to a command centre that have not yet gone to its screens, by
        // (centre, topic), oldest first. Waiting here is only the release's pacing.
        private readonly Dictionary<(string Centre, string Topic), Recording> _inbound =
            new Dictionary<(string Centre, string Topic), Recording>();

        // Heap held by payloads that spans carry or an inbound run waits with, each once
        // however many centres it is going to.
        private long _payloadBytes;

        // Samples unpacked for one centre that another still waits for, oldest first. Centres
        // are released to in step, so a few are enough; a centre further behind unpacks its own.
        private readonly List<(byte[] Packed, object? Value)> _unpacked = new List<(byte[], object?)>();

        private const int MostKeptUnpacked = 4;

        // A smaller sample unpacks in microseconds, and would push out one that does not.
        private const long KeepUnpackedFrom = 8 * 1024;

        // The newest instant of each (centre, topic) a span delivered to that centre, the left edge of a hole the next lump states.
        private readonly Dictionary<(string Centre, string Topic), double> _lastDeliveredUt =
            new Dictionary<(string Centre, string Topic), double>();

        // (centre, topic) pairs whose next delivered sample must state a hole before it.
        private readonly HashSet<(string Centre, string Topic)> _holeAhead = new HashSet<(string, string)>();

        // Where each (centre, topic)'s next hole starts: the newest reading the centre had from before the oldest lost to it.
        private readonly Dictionary<(string Centre, string Topic), double> _holeSinceUt = new Dictionary<(string Centre, string Topic), double>();

        private double _spanLogAtSec = double.NaN;

        /// <summary>Notes that <paramref name="key"/> has lost readings made from <paramref name="lostUt"/> on, before any live reading moves the newest one known past them.</summary>
        private void NoteHoleStart((string Centre, string Topic) key, double lostUt)
        {
            var since = InstantBefore(lostUt);
            if (_lastRecordedUt.TryGetValue(key.Topic, out var live) && live < lostUt)
            {
                since = live;
            }
            if (_lastDeliveredUt.TryGetValue(key, out var delivered) && delivered < lostUt)
            {
                since = since == live ? Math.Max(live, delivered) : delivered;
            }
            if (!_holeSinceUt.TryGetValue(key, out var known) || since < known)
            {
                _holeSinceUt[key] = since;
            }
        }

        /// <summary>Whether a craft's recording is routed by the plan, which needs a plan for the centres to route by.</summary>
        private bool SpanRoutingOn => _delivery != null && SenderPlans.Reckons;

        /// <summary>Everything held for a link: still aboard a craft, in a span at a node, and arrived but not yet released.</summary>
        private long HeldTotalBytes => _recordedBytes + _payloadBytes;

        /// <summary>The command centres a craft's history is carried to: home, and every active centre whether or not it has a screen open.</summary>
        private HashSet<string> SpanCentres()
        {
            var centres = new HashSet<string>(StringComparer.Ordinal);
            var home = HomeCentre();
            if (!string.IsNullOrEmpty(home))
            {
                centres.Add(home);
            }
            foreach (var id in _activeCentreIds)
            {
                centres.Add(id);
            }
            return centres;
        }

        /// <summary>
        /// Hand the recording of every dark craft that has waited long enough to
        /// the network as spans, one per topic per centre. With
        /// <paramref name="only"/> set, that craft's whole recording goes, whatever
        /// its age: it has its link back.
        /// </summary>
        private void OffloadRecordings(double ut, string? only)
        {
            if (!SpanRoutingOn || _recordings.Count == 0)
            {
                return;
            }

            var byNode = new Dictionary<string, List<KeyValuePair<string, Recording>>>(StringComparer.Ordinal);
            foreach (var kv in _recordings)
            {
                if (kv.Value.Count == 0)
                {
                    continue;
                }
                var node = NodeFor(kv.Key);
                if (only != null && !string.Equals(node, only, StringComparison.Ordinal))
                {
                    continue;
                }
                if (!byNode.TryGetValue(node, out var list))
                {
                    list = new List<KeyValuePair<string, Recording>>();
                    byNode[node] = list;
                }
                list.Add(kv);
            }
            if (byNode.Count == 0)
            {
                return;
            }

            var centres = SpanCentres();
            if (centres.Count == 0)
            {
                return;
            }

            foreach (var entry in byNode)
            {
                var craft = CraftIdFor(entry.Key);
                if (craft == null)
                {
                    continue;
                }

                var oldestUt = double.PositiveInfinity;
                var held = 0;
                foreach (var run in entry.Value)
                {
                    oldestUt = Math.Min(oldestUt, run.Value.HeadUt);
                    held += run.Value.Count;
                }
                var wait = _deliveryInputs.Links.HasLink(craft) ? SpanLinkedBatchSeconds : SpanBatchSeconds;
                if (only == null && ut - oldestUt < wait && held < SpanBatchSamples)
                {
                    continue;
                }

                var offloaded = 0;
                var offloadedBytes = 0L;
                foreach (var run in entry.Value)
                {
                    var topic = run.Key;
                    var spans = new List<SpanMessage>();
                    foreach (var centre in centres)
                    {
                        spans.Add(new SpanMessage { Craft = craft, Centre = centre, Topic = topic });
                    }
                    // What the craft's own seat read live, for a page that was not there to read it.
                    SpanMessage? aboard = null;
                    var afterAHole = _pendingGapSinceUt.TryGetValue(topic, out var holeSinceUt);
                    _pendingGapSinceUt.Remove(topic);

                    while (run.Value.Count > 0)
                    {
                        var sample = run.Value.TakeHead();
                        _recordedBytes -= sample.Bytes;
                        var carriers = spans;
                        if (sample.ReadAboardBy is { } seat)
                        {
                            aboard ??= new SpanMessage { Craft = craft, Centre = seat, Topic = topic, StaysAboard = true };
                            // The seat may be a command centre too.
                            carriers = spans.Where(span => span.Centre != seat).Append(aboard).ToList();
                        }
                        if (carriers.Count > 0)
                        {
                            _payloadBytes += sample.Bytes;
                            offloaded++;
                            offloadedBytes += sample.Bytes;
                        }
                        var payload = new SpanPayload { Held = sample, Bytes = sample.Bytes, ReleaseCost = sample.ReleaseCost, Carriers = carriers.Count };
                        foreach (var span in carriers)
                        {
                            span.StartsAfterAHole |= afterAHole;
                            span.Samples.Add(new SpanSample(sample.Ut, payload));
                        }
                        afterAHole = false;
                    }
                    _recordings.Remove(topic);
                    if (aboard != null)
                    {
                        spans.Add(aboard);
                    }
                    foreach (var span in spans.Where(span => span.Samples.Count > 0))
                    {
                        if (span.StartsAfterAHole && !_holeSinceUt.ContainsKey((span.Centre, topic)))
                        {
                            _holeSinceUt[(span.Centre, topic)] = holeSinceUt;
                        }
                        _delivery.AddSpan(craft, span, ut);
                    }
                }
                NoteOffloaded(entry.Key, offloaded, offloadedBytes, centres.Count);
            }
        }

        /// <summary>
        /// The craft is heard again, so its seat is given the recording too: to each page
        /// there what it did not read live. What no page lacks is let go without spending
        /// the release's allowance.
        /// </summary>
        private void GiveTheSeatItsRecording(string node, double ut)
        {
            var craft = CraftIdFor(node);
            if (craft == null)
            {
                return;
            }
            var newestSaveUt = NewestKeptSaveUt();
            foreach (var span in _delivery.TakeStayingAboard(craft))
            {
                var topicNode = NodeFor(span.Topic);
                var afterAHole = span.StartsAfterAHole;
                var lacked = new List<SpanSample>();
                foreach (var sample in span.Samples)
                {
                    var held = (RecordedSample)sample.Payload.Held!;
                    if (_courier.IsLackedAboard(topicNode, span.Topic, span.Centre, held.SampleId, sample.Ut))
                    {
                        lacked.Add(sample);
                        continue;
                    }
                    KeepForSaves(TakerOf(span.Topic, craft), span.Topic, span.Centre, held, span.Journey, ut, afterAHole, null, newestSaveUt);
                    afterAHole = false;
                    ReleasePayload(sample.Payload);
                }
                if (lacked.Count == 0)
                {
                    _holeAhead.Remove((span.Centre, span.Topic));
                    _holeSinceUt.Remove((span.Centre, span.Topic));
                    continue;
                }
                span.Samples = lacked;
                OnSpanDelivered(span, ut);
            }
        }

        private void NoteOffloaded(string node, int samples, long bytes, int centres)
        {
            var now = _nowRealSec();
            if (!double.IsNaN(_spanLogAtSec) && now - _spanLogAtSec < 60.0)
            {
                return;
            }
            _spanLogAtSec = now;
            LogHost(
                "recorder: " + node + " handed " + samples + " samples (" + FormatBytes(bytes) + ") to the network for "
                + centres + " centres; " + FormatBytes(HeldTotalBytes) + " of " + FormatBytes(_recorderBudgetBytes) + " held");
        }

        /// <summary>A span reached its command centre: its samples wait for the release to hand them to the centre's screens.</summary>
        private void OnSpanDelivered(SpanMessage span, double atUt)
        {
            if (IsOnlyOfTheCraftOnScreen(span.Topic) && _lastActiveVesselId != null && span.Craft != CraftPrefix + _lastActiveVesselId)
            {
                // Recorded for the active-vessel topics by a craft that is no longer the active one. Its own topics carry the same readings.
                foreach (var sample in span.Samples)
                {
                    ReleasePayload(sample.Payload);
                }
                return;
            }
            var key = (span.Centre, span.Topic);
            if (!_inbound.TryGetValue(key, out var run))
            {
                run = new Recording();
                _inbound[key] = run;
            }
            if (span.StartsAfterAHole)
            {
                _holeAhead.Add(key);
            }
            foreach (var sample in span.Samples)
            {
                var held = (RecordedSample)sample.Payload.Held!;
                run.AddSorted(new RecordedSample(sample.Ut, held.Value, held.Packed, 0, sample.Payload.ReleaseCost, held.SampleId, new SpanArrival(span.Craft, sample.Payload, span.Journey)));
            }
            ContinueInbound(atUt);
        }

        /// <summary>
        /// Hand the screens of every command centre the next lump of what has
        /// reached it, oldest first across its topics, as far as the release's
        /// allowance reaches.
        /// </summary>
        private void ContinueInbound(double ut)
        {
            if (_inbound.Count == 0)
            {
                _unpacked.Clear();
                return;
            }
            RefillReleaseCredit();
            if (_releaseBytesCredit <= 0 || _releaseSamplesCredit <= 0)
            {
                // Called for every span that lands, and hundreds can land in one tick.
                return;
            }

            // Runs that go to a screen come first, so of the copies of one reading it is those that spend the allowance.
            var watched = new List<KeyValuePair<(string Centre, string Topic), Recording>>();
            var unwatched = new List<KeyValuePair<(string Centre, string Topic), Recording>>();
            foreach (var kv in _inbound)
            {
                if (kv.Value.Count > 0)
                {
                    (_courier.HasSubscriberAt(NodeFor(kv.Key.Topic), kv.Key.Topic, kv.Key.Centre) ? watched : unwatched).Add(kv);
                }
            }
            var runs = new List<KeyValuePair<(string Centre, string Topic), Recording>>(watched);
            runs.AddRange(unwatched);
            var arrivals = new Dictionary<(string Centre, string Topic), List<SpanArrival>>();
            var newestSaveUt = NewestKeptSaveUt();
            var lumps = TakeOldestFirst(runs, watched.Count, out var charged, (key, sample) =>
            {
                KeepForSaves(
                    TakerOf(key.Topic, sample.Arrival!.Craft), key.Topic, key.Centre, (RecordedSample)sample.Payload!.Held!, sample.Arrival!.Journey, ut,
                    !arrivals.ContainsKey(key) && _holeAhead.Contains(key), null, newestSaveUt);
                ReleasePayload(sample.Payload!);
                if (!arrivals.TryGetValue(key, out var made))
                {
                    made = new List<SpanArrival>();
                    arrivals[key] = made;
                }
                made.Add(sample.Arrival!);
            });

            foreach (var kv in lumps)
            {
                var key = kv.Key;
                var lump = kv.Value;

                double? gap = null;
                var knownDelivered = _lastDeliveredUt.TryGetValue(key, out var delivered) ? delivered : double.NegativeInfinity;
                var edge = _lastRecordedUt.TryGetValue(key.Topic, out var live) ? Math.Max(live, knownDelivered) : knownDelivered;
                if (_holeAhead.Remove(key) && !double.IsNegativeInfinity(edge))
                {
                    gap = Math.Min(_holeSinceUt.TryGetValue(key, out var since) ? since : edge, InstantBefore(lump[0].ValidAt));
                    _holeSinceUt.Remove(key);
                }
                _lastDeliveredUt[key] = Math.Max(knownDelivered, lump[lump.Count - 1].ValidAt);

                // News of several craft can arrive together, and each keeps the name of the craft that said it.
                var arrived = arrivals[key];
                for (var from = 0; from < lump.Count;)
                {
                    var taker = TakerOf(key.Topic, arrived[from].Craft);
                    var to = from + 1;
                    while (to < lump.Count && TakerOf(key.Topic, arrived[to].Craft) == taker)
                    {
                        to++;
                    }
                    _courier.ReplayRecordedTo(
                        NodeFor(key.Topic), key.Topic, key.Centre, lump.GetRange(from, to - from), ut, from == 0 ? gap : null, taker,
                        arrived.GetRange(from, to - from).Select(arrival => arrival.Journey).ToList(),
                        arrived.GetRange(from, to - from).Select(arrival => ((RecordedSample)arrival.Payload.Held!).ReadAboardBy).ToList());
                    from = to;
                }
            }
            if (charged > 0)
            {
                _blackoutReplayBudget?.Record(charged, ut);
            }
            foreach (var kv in runs)
            {
                if (kv.Value.Count == 0)
                {
                    _inbound.Remove(kv.Key);
                }
            }
            if (_inbound.Count == 0)
            {
                _unpacked.Clear();
            }
        }

        /// <summary>
        /// Take samples from the runs, oldest first across all of them, until the
        /// release's allowance is spent, and return them grouped by run in the
        /// order taken. A sample is always taken while any allowance remains, so
        /// one bigger than the allowance still goes. Each run is oldest first.
        ///
        /// <para>A copy that goes to no screen costs nothing when this release has
        /// already unpacked the reading for another centre: it puts nothing on the
        /// wire, and the archive only notes one more centre the reading reached.</para>
        /// </summary>
        /// <param name="sent">How many of the runs, counted from the first, go to a screen.</param>
        /// <param name="charged">How many of the samples taken were charged to the allowance.</param>
        private Dictionary<TKey, List<ArchiveSample>> TakeOldestFirst<TKey>(
            IList<KeyValuePair<TKey, Recording>> runs, int sent, out int charged, Action<TKey, RecordedSample> onTaken)
            where TKey : notnull
        {
            charged = 0;
            var lumps = new Dictionary<TKey, List<ArchiveSample>>();
            var epoch = _courier.CurrentEpoch;
            var unpacked = _unpacked.ToDictionary(kept => kept.Packed, kept => kept.Value);
            // The runs by the instant of their oldest sample, and by their place in the list where two share one.
            var waiting = new SortedSet<(double HeadUt, int Run)>();
            for (var i = 0; i < runs.Count; i++)
            {
                if (runs[i].Value.Count > 0)
                {
                    waiting.Add((runs[i].Value.HeadUt, i));
                }
            }
            while (_releaseBytesCredit > 0 && _releaseSamplesCredit > 0 && waiting.Count > 0)
            {
                var oldest = waiting.Min;
                waiting.Remove(oldest);
                var next = oldest.Run;
                var runnerUpUt = waiting.Count > 0 ? waiting.Min.HeadUt : double.PositiveInfinity;

                var key = runs[next].Key;
                var run = runs[next].Value;
                if (!lumps.TryGetValue(key, out var lump))
                {
                    lump = new List<ArchiveSample>();
                    lumps[key] = lump;
                }
                do
                {
                    var sample = run.TakeHead();
                    _recordedBytes -= sample.Bytes;
                    if (next < sent || sample.Packed == null || !unpacked.ContainsKey(sample.Packed))
                    {
                        _releaseBytesCredit -= sample.ReleaseCost;
                        _releaseSamplesCredit -= 1;
                        charged++;
                    }
                    onTaken(runs[next].Key, sample);
                    lump.Add(new ArchiveSample(ValueOf(sample, unpacked), sample.Ut, epoch, null, sample.SampleId));
                }
                while (run.Count > 0 && run.HeadUt <= runnerUpUt && _releaseBytesCredit > 0 && _releaseSamplesCredit > 0);
                if (run.Count > 0)
                {
                    waiting.Add((run.HeadUt, next));
                }
            }
            return lumps;
        }

        /// <summary>
        /// The reading a held sample stands for, called once its own carrier has let go
        /// of it. Every centre released to in one go gets the same tree, and so does a
        /// centre that takes a large one in the next few releases, so no reader may
        /// write into a released tree.
        /// </summary>
        /// <param name="unpacked">What this release has unpacked so far, which lives no longer than the release.</param>
        private object? ValueOf(RecordedSample sample, Dictionary<byte[], object?> unpacked)
        {
            if (sample.Packed == null)
            {
                return sample.Value;
            }
            if (!unpacked.TryGetValue(sample.Packed, out var value))
            {
                value = _heldSampleCodec.Unpack(sample.Packed);
                unpacked[sample.Packed] = value;
            }
            _unpacked.RemoveAll(kept => ReferenceEquals(kept.Packed, sample.Packed));
            if (sample.Payload != null && sample.Payload.Carriers > 0 && sample.ReleaseCost >= KeepUnpackedFrom)
            {
                if (_unpacked.Count == MostKeptUnpacked)
                {
                    _unpacked.RemoveAt(0);
                }
                _unpacked.Add((sample.Packed, value));
            }
            return value;
        }

        /// <summary>A carrier of <paramref name="payload"/> has let go of it; the last to do so frees what it held.</summary>
        private void ReleasePayload(SpanPayload payload)
        {
            payload.Carriers--;
            if (payload.Carriers <= 0)
            {
                _payloadBytes -= payload.Bytes;
            }
        }

        /// <summary>Drop the oldest sample of the spans held at nodes, freeing its payload when the last span carrying it lets go, and say what went.</summary>
        private (string Craft, string Topic, double Ut, long Bytes)? ShedOldestSpanSample()
        {
            var shed = _delivery.ShedSpans(1);
            if (shed.Count == 0)
            {
                return null;
            }
            foreach (var sample in shed)
            {
                _holeAhead.Add((sample.Centre, sample.Topic));
                NoteHoleStart((sample.Centre, sample.Topic), sample.Ut);
                NoteLostToSaves(sample.Craft, sample.Topic, sample.Ut, null);
            }
            var first = shed[0];
            return (first.Craft, first.Topic, first.Ut, FreeLetGo(shed.Select(sample => sample.Payload)));
        }

        /// <summary>
        /// Gives back what the payloads no span carries any more held, and says how much.
        /// A payload is listed once for every centre whose span let go of it, and was
        /// counted once.
        /// </summary>
        private long FreeLetGo(IEnumerable<SpanPayload> letGo)
        {
            var freed = letGo.Distinct().Where(payload => payload.Carriers <= 0).Sum(payload => payload.Bytes);
            _payloadBytes -= freed;
            return freed;
        }

        /// <summary>A craft that no longer exists takes what it held with it: its spans and the replies waiting aboard go, and what it had already handed on stays where it is.</summary>
        private void DiscardHeldAboard(string node)
        {
            var craft = CraftIdFor(node);
            if (craft == null || _delivery == null)
            {
                return;
            }
            KeepHeldForSaves((of, _, centre) => of == craft && centre != null);
            FreeLetGo(_delivery.DiscardHeldAt(craft));
        }

        /// <summary>
        /// Whether <paramref name="topic"/> is about whichever craft is active, so that one
        /// craft's readings on it must not be read as another's. A channel kept at home is
        /// about no craft on screen, and its readings stand whichever craft made them.
        /// </summary>
        private bool IsAboutTheCraftOnScreen(string topic) => NodeFor(topic) == NodeId && !IsKeptAtHome(topic);

        /// <summary>
        /// Whether a reading on <paramref name="topic"/> means nothing once another craft is
        /// active. News said once names its own craft and nothing repeats it, so it stands
        /// whichever craft is flown when it arrives.
        /// </summary>
        private bool IsOnlyOfTheCraftOnScreen(string topic) => IsAboutTheCraftOnScreen(topic) && !IsSaidOnce(topic);

        /// <summary>
        /// Hands news <paramref name="vesselId"/> said once, which no centre could hear, to a relay
        /// it had a link to, for each centre a relay can reach. Returns whether any took it. A craft
        /// may be gone a moment after it speaks, so what does not leave at once is not kept.
        /// </summary>
        private bool HandToARelay(string topic, string vesselId, object? value, double ut)
        {
            var links = CraftSaysOver(vesselId);
            if (!SpanRoutingOn || !IsSaidOnce(topic, value) || links.Count == 0)
            {
                return false;
            }
            var craft = CraftPrefix + vesselId;
            // Whoever sits aboard the craft has been told already.
            var centres = SpanCentres().Where(centre => centre != craft).ToList();
            if (centres.Count == 0)
            {
                return false;
            }
            var sample = ToHold(topic, value, ut, _courier.ClaimSampleId(NodeFor(topic)), craft);
            var payload = new SpanPayload { Held = sample, Bytes = sample.Bytes, ReleaseCost = sample.ReleaseCost, Carriers = centres.Count };
            _payloadBytes += payload.Bytes;
            var handed = false;
            foreach (var centre in centres)
            {
                var span = new SpanMessage { Craft = craft, Centre = centre, Topic = topic };
                span.Samples.Add(new SpanSample(ut, payload));
                if (_delivery.SendNowOrNever(craft, span, links, ut))
                {
                    handed = true;
                }
                else
                {
                    ReleasePayload(payload);
                }
            }
            if (!handed)
            {
                return false;
            }
            _recordedWhileDark.Add(topic);
            _newsMayWait = true;
            if (value is CraftState)
            {
                lock (_newsGate)
                {
                    _endsWaiting.Add(vesselId);
                }
            }
            KeepWithinTheRecorderBudget();
            return true;
        }

        /// <summary>
        /// The topics about the craft on screen that hold readings which have yet to reach a
        /// command centre, each with the last instant before the oldest of them. A switch drops
        /// those readings, and a topic kept in the craft's own lane is left out, since the lane
        /// carries them still.
        /// </summary>
        private Dictionary<string, double> HolesASwitchLeaves()
        {
            var holes = new Dictionary<string, double>(StringComparer.Ordinal);
            foreach (var (_, topic, _, sample, _, _, _) in CopiesHeld())
            {
                if (!IsAboutTheCraftOnScreen(topic) || _followsActiveCraft.Contains(topic) || IsFreezeExempt(topic))
                {
                    continue;
                }
                var since = InstantBefore(sample.Ut);
                if (_lastRecordedUt.TryGetValue(topic, out var heardUt))
                {
                    since = Math.Min(since, heardUt);
                }
                if (_pendingGapSinceUt.TryGetValue(topic, out var owedUt))
                {
                    since = Math.Min(since, owedUt);
                }
                if (!holes.TryGetValue(topic, out var known) || since < known)
                {
                    holes[topic] = since;
                }
            }
            return holes;
        }

        /// <summary>
        /// Drops the active-vessel topics' copies of what the craft switched away from
        /// recorded, both what is still aboard it and what has reached a command centre
        /// and waits to be shown. A copy between the two is refused when it lands: see
        /// <see cref="OnSpanDelivered"/>.
        /// </summary>
        private void DropTheOnScreenCopiesOfTheCraftSwitchedAwayFrom(double ut)
        {
            _releasing.Remove(NodeId);
            if (!SpanRoutingOn)
            {
                DiscardRecordings(topic => NodeFor(topic) == NodeId);
                return;
            }
            KeepHeldForSaves((_, topic, centre) => centre != null && IsAboutTheCraftOnScreen(topic));
            DiscardRecordings(IsAboutTheCraftOnScreen);
            // What is left was recorded for topics kept at home, and has to leave under the name of the craft that recorded it.
            OffloadRecordings(ut, NodeId);
            FreeLetGo(_delivery.DiscardOwnSpans(CraftPrefix + _lastActiveVesselId, IsAboutTheCraftOnScreen));

            foreach (var key in _inbound.Keys.Where(key => IsOnlyOfTheCraftOnScreen(key.Topic)).ToList())
            {
                foreach (var sample in _inbound[key].Samples)
                {
                    ReleasePayload(sample.Payload!);
                }
                _inbound.Remove(key);
            }
            _holeAhead.RemoveWhere(key => IsAboutTheCraftOnScreen(key.Topic));
            foreach (var key in _holeSinceUt.Keys.Where(key => IsAboutTheCraftOnScreen(key.Topic)).ToList())
            {
                _holeSinceUt.Remove(key);
            }
            foreach (var key in _lastDeliveredUt.Keys.Where(key => IsAboutTheCraftOnScreen(key.Topic)).ToList())
            {
                _lastDeliveredUt.Remove(key);
            }
        }

        private void ResetSpanState()
        {
            _inbound.Clear();
            _unpacked.Clear();
            _holeAhead.Clear();
            _holeSinceUt.Clear();
            _lastDeliveredUt.Clear();
            _payloadBytes = 0;
        }
    }
}
