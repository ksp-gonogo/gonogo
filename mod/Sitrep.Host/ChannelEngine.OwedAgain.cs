using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Core;
using Sitrep.Core.StoreAndForward;

namespace Sitrep.Host
{
    /// <summary>
    /// What a load leaves owed: readings a craft took before the save which had not
    /// reached a command centre by then. On the timeline the load starts, the contact
    /// that brought them home has not happened, so each is put back where it was at the
    /// save: aboard the craft until it is next heard, at the relay that held it, or in
    /// flight to land when it was due. Courier-thread state throughout.
    /// </summary>
    public sealed partial class ChannelEngine
    {
        /// <summary>One reading a craft took before the save, and who still waits for it.</summary>
        private sealed class OwedReading
        {
            public OwedReading(string craft, string topic, RecordedSample sample)
            {
                Craft = craft;
                Topic = topic;
                Sample = sample;
            }

            public string Craft { get; }

            public string Topic { get; }

            public RecordedSample Sample { get; }

            /// <summary>The command centres it had been sent towards or had reached since, or null for one that had not left the craft and is owed to all.</summary>
            public HashSet<string>? Centres { get; set; } = new HashSet<string>(StringComparer.Ordinal);

            /// <summary>The hops it had begun by the save towards each command centre; none for one it had not left the craft for.</summary>
            public Dictionary<string, IReadOnlyList<SpanHop>> Journeys { get; } = new Dictionary<string, IReadOnlyList<SpanHop>>(StringComparer.Ordinal);

            /// <summary>Whether what was recorded just before it had been shed.</summary>
            public bool AfterAHole { get; set; }

            /// <summary>The last reading before that hole, where the recording still knew it.</summary>
            public double? HoleSinceUt { get; set; }
        }

        // What the last load left owed, until the loaded world stands and says which craft is flown.
        private readonly Dictionary<(string Topic, long Id), OwedReading> _owedAgain = new Dictionary<(string Topic, long Id), OwedReading>();

        private long _copiesLookedAt;

        /// <summary>Test hook: how many held readings have been looked at one by one.</summary>
        internal long CopiesLookedAtForTests => _copiesLookedAt;

        private long OwedAgainBytes => _owedAgain.Values.Sum(owed => owed.Sample.Bytes);

        /// <summary>
        /// The craft whose reading a sample held for <paramref name="topic"/> is, or null
        /// for a topic of no craft. A topic of whichever craft is active only ever holds
        /// the active one's, since a switch drops the rest.
        /// </summary>
        private string? TakerOf(string topic) =>
            IsAboutTheCraftOnScreen(topic) && _lastActiveVesselId != null ? CraftPrefix + _lastActiveVesselId : CraftIdFor(NodeFor(topic));

        /// <summary>The craft a sample that arrived from <paramref name="craft"/> is filed under: the one that said it for news said once, and <see cref="TakerOf(string)"/> for any other topic.</summary>
        private string? TakerOf(string topic, string craft) => IsSaidOnce(topic) ? craft : TakerOf(topic);

        /// <summary>
        /// Every copy of a reading that is still on its way to a command centre: aboard
        /// a craft, in a span at a node or between two, or arrived and waiting to be
        /// shown. A null centre is a copy that has not left the craft.
        /// </summary>
        /// <param name="which">The topics wanted, or null for all. What is held for any other is passed over whole, without a look at its readings.</param>
        private IEnumerable<(string? Craft, string Topic, string? Centre, RecordedSample Sample, bool AfterAHole, double? HoleSinceUt, IReadOnlyList<SpanHop>? Journey)> CopiesHeld(Func<string, bool>? which = null)
        {
            foreach (var runs in new[] { _recordings, _untimed })
            {
                foreach (var run in runs.Where(run => which == null || which(run.Key)))
                {
                    var taker = TakerOf(run.Key);
                    double? holeSince = _pendingGapSinceUt.TryGetValue(run.Key, out var since) ? since : (double?)null;
                    foreach (var sample in run.Value.Samples)
                    {
                        _copiesLookedAt++;
                        yield return (taker, run.Key, null, sample, holeSince != null, holeSince, null);
                        holeSince = null;
                    }
                }
            }
            foreach (var (span, journey) in _delivery?.EverySpan(which) ?? Array.Empty<(SpanMessage, IReadOnlyList<SpanHop>)>())
            {
                var afterAHole = span.StartsAfterAHole;
                foreach (var sample in span.Samples)
                {
                    _copiesLookedAt++;
                    yield return (span.Craft, span.Topic, span.Centre, (RecordedSample)sample.Payload.Held!, afterAHole, null, journey);
                    afterAHole = false;
                }
            }
            foreach (var run in _inbound.Where(run => which == null || which(run.Key.Topic)))
            {
                var afterAHole = _holeAhead.Contains(run.Key);
                foreach (var sample in run.Value.Samples)
                {
                    _copiesLookedAt++;
                    yield return (TakerOf(run.Key.Topic, sample.Arrival!.Craft), run.Key.Topic, run.Key.Centre, (RecordedSample)sample.Payload!.Held!, afterAHole, null, sample.Arrival!.Journey);
                    afterAHole = false;
                }
            }
        }

        /// <summary>
        /// Notes everything recorded by <paramref name="resetUt"/> that had not reached a
        /// command centre's screens by then: still aboard, on its way, waiting to be shown,
        /// or arrived since. Called before a reset clears any of it. What was recorded later
        /// never happened. A reset to no history at all owes only what was kept for the
        /// save it loads.
        /// </summary>
        /// <param name="kept">What was held at the save and has left the recorder since.</param>
        /// <param name="owedAtUt">The instant of the save being gone back to.</param>
        private void OweAgain(double resetUt, IReadOnlyList<UndoneArrival> undone, KeptOwed kept, double owedAtUt)
        {
            var begunBy = new Dictionary<IReadOnlyList<SpanHop>, IReadOnlyList<SpanHop>>();
            var stillOwed = _owedAgain.Values.Where(owed => owed.Sample.Ut <= resetUt).ToList();
            _owedAgain.Clear();
            _holesOwedAgain.Clear();
            if (double.IsNegativeInfinity(resetUt))
            {
                OweKept();
                return;
            }
            foreach (var owed in stillOwed)
            {
                _owedAgain[(owed.Topic, owed.Sample.SampleId)] = owed;
                foreach (var made in owed.Journeys.ToList())
                {
                    owed.Journeys[made.Key] = ByTheReset(made.Value);
                }
            }

            foreach (var held in CopiesHeld())
            {
                Owe(held.Craft, held.Topic, held.Centre, held.Sample, held.AfterAHole, held.HoleSinceUt, held.Journey);
            }
            foreach (var arrival in undone)
            {
                var sample = arrival.Sample;
                var craft = sample.Stamp?.TakenBy ?? (arrival.Node == NodeId ? null : CraftIdFor(arrival.Node));
                if (_owedAgain.TryGetValue((arrival.Topic, sample.SampleId), out var known))
                {
                    OweTo(known, arrival.Vantage, arrival.Journey);
                    continue;
                }
                if (craft != null)
                {
                    Owe(craft, arrival.Topic, arrival.Vantage, ToHold(arrival.Topic, sample.Value, sample.ValidAt, sample.SampleId, sample.Stamp?.ReadAboardBy), false, journey: arrival.Journey);
                }
            }

            OweKept();

            void OweKept()
            {
                foreach (var reading in kept.Readings)
                {
                    foreach (var copy in reading.Copies.Where(copy => owedAtUt < copy.UntilUt))
                    {
                        Owe(reading.Craft, reading.Topic, copy.Centre, reading.Shared.Sample, reading.AfterAHole, reading.HoleSinceUt, copy.Journey);
                    }
                }
                foreach (var (topic, hole) in kept.Holes)
                {
                    var from = _owedAgain.Values.Where(owed => owed.Topic == topic && owed.Sample.Ut >= hole.FromUt).OrderBy(owed => owed.Sample.Ut).ToList();
                    if (from.Count > 0 && from[0].Sample.Ut == hole.FromUt)
                    {
                        // The archive still had what the hole says is gone.
                        continue;
                    }
                    var after = from.FirstOrDefault();
                    if (after == null)
                    {
                        _holesOwedAgain[topic] = hole;
                        continue;
                    }
                    after.AfterAHole = true;
                    after.HoleSinceUt ??= SinceOf(topic, hole);
                }
            }

            void Owe(string? craft, string topic, string? centre, RecordedSample sample, bool afterAHole, double? holeSince = null, IReadOnlyList<SpanHop>? journey = null)
            {
                if (craft == null || sample.Ut > owedAtUt)
                {
                    return;
                }
                if (!_owedAgain.TryGetValue((topic, sample.SampleId), out var owed))
                {
                    owed = new OwedReading(craft, topic, sample);
                    _owedAgain[(topic, sample.SampleId)] = owed;
                }
                owed.AfterAHole |= afterAHole;
                owed.HoleSinceUt ??= holeSince;
                OweTo(owed, centre, journey);
            }

            void OweTo(OwedReading owed, string? centre, IReadOnlyList<SpanHop>? journey)
            {
                if (centre == null)
                {
                    owed.Centres = null;
                    return;
                }
                owed.Centres?.Add(centre);
                var begun = ByTheReset(journey ?? Array.Empty<SpanHop>());
                // The node before keeps a copy for a while, so the one that had got furthest says where it was.
                if (begun.Count > 0 && (!owed.Journeys.TryGetValue(centre, out var known) || known.Count < begun.Count))
                {
                    owed.Journeys[centre] = begun;
                }
            }

            // One list for each journey, so the samples that made it together stay one span.
            IReadOnlyList<SpanHop> ByTheReset(IReadOnlyList<SpanHop> journey)
            {
                if (!begunBy.TryGetValue(journey, out var begun))
                {
                    begun = journey.Count == 0 || journey[journey.Count - 1].LeftUt <= owedAtUt ? journey : journey.TakeWhile(hop => hop.LeftUt <= owedAtUt).ToArray();
                    begunBy[journey] = begun;
                }
                return begun;
            }
        }

        /// <summary>
        /// Puts what the load left owed back where it was at the save, once the loaded
        /// world stands. A reading on a topic of whichever craft is active is
        /// dropped when that is no longer the craft it was made by: its own topics carry
        /// the same reading. News said once has no other topic, and is always put back.
        /// </summary>
        private void PutBackWhatIsOwedAgain()
        {
            foreach (var hole in _holesOwedAgain)
            {
                if (!IsOnlyOfTheCraftOnScreen(hole.Key) || hole.Value.Craft == CraftPrefix + _lastActiveVesselId)
                {
                    var since = SinceOf(hole.Key, hole.Value);
                    OweAGap(hole.Key, since);
                }
            }
            _holesOwedAgain.Clear();
            if (_owedAgain.Count == 0)
            {
                return;
            }
            var all = _owedAgain.Values.OrderBy(owed => owed.Sample.Ut).ThenBy(owed => owed.Sample.SampleId).ToList();
            _recordedBytes -= OwedAgainBytes;
            _owedAgain.Clear();
            var newestSaveUt = NewestKeptSaveUt();

            var spans = new Dictionary<(string Craft, string Topic, string Centre, IReadOnlyList<SpanHop> Journey), SpanMessage>();
            var toSend = new List<(SpanMessage Span, IReadOnlyList<SpanHop> Journey)>();
            foreach (var owed in all)
            {
                var topic = owed.Topic;
                if (IsOnlyOfTheCraftOnScreen(topic) && owed.Craft != CraftPrefix + _lastActiveVesselId)
                {
                    // A save made while that craft was flown still needs it.
                    if (owed.Sample.Ut <= newestSaveUt)
                    {
                        KeepOwed(_keptNow, owed, _tickUt);
                    }
                    continue;
                }
                if (owed.AfterAHole)
                {
                    // With no earlier reading left to name, the hole is known only by where it ends.
                    owed.HoleSinceUt ??= _courier.LastHeldBefore(NodeFor(topic), topic, owed.Sample.Ut) ?? InstantBefore(owed.Sample.Ut);
                }
                _recordedWhileDark.Add(topic);
                if (owed.Centres == null || !SpanRoutingOn)
                {
                    PutBackInRecording(owed);
                    continue;
                }

                var node = NodeFor(topic);
                var centres = owed.Centres.Where(centre => centre == owed.Sample.ReadAboardBy || !_courier.HasReached(node, topic, owed.Sample.SampleId, owed.Sample.Ut, centre)).ToList();
                if (centres.Count == 0)
                {
                    continue;
                }
                var payload = new SpanPayload { Held = owed.Sample, Bytes = owed.Sample.Bytes, ReleaseCost = owed.Sample.ReleaseCost, Carriers = centres.Count };
                _payloadBytes += payload.Bytes;
                foreach (var centre in centres)
                {
                    var journey = owed.Journeys.TryGetValue(centre, out var known) ? known : Array.Empty<SpanHop>();
                    if (!spans.TryGetValue((owed.Craft, topic, centre, journey), out var span) || owed.AfterAHole)
                    {
                        span = new SpanMessage { Craft = owed.Craft, Centre = centre, Topic = topic, StartsAfterAHole = owed.AfterAHole, StaysAboard = centre == owed.Sample.ReadAboardBy };
                        spans[(owed.Craft, topic, centre, journey)] = span;
                        toSend.Add((span, journey));
                    }
                    if (owed.HoleSinceUt != null && !_lastDeliveredUt.ContainsKey((centre, topic)))
                    {
                        // The edge the hole is stated from, which the reset cleared.
                        _lastDeliveredUt[(centre, topic)] = owed.HoleSinceUt.Value;
                    }
                    span.Samples.Add(new SpanSample(owed.Sample.Ut, payload));
                }
            }
            foreach (var (span, journey) in toSend)
            {
                PutBackOnTheNetwork(span, journey);
            }
            KeepWithinTheRecorderBudget();
        }

        private double SinceOf(string topic, KeptHole hole) =>
            hole.SinceUt ?? _courier.LastHeldBefore(NodeFor(topic), topic, hole.FromUt) ?? hole.FromUt;

        /// <summary>Has the next reading recorded for <paramref name="topic"/> state a hole since <paramref name="sinceUt"/>, whether it is sent as a span or released where it is.</summary>
        private void OweAGap(string topic, double sinceUt)
        {
            _pendingGapSinceUt[topic] = sinceUt;
            // A span states its hole from the newest reading known, which the reset cleared.
            if (!_lastRecordedUt.ContainsKey(topic))
            {
                _lastRecordedUt[topic] = sinceUt;
            }
        }

        private void PutBackOnTheNetwork(SpanMessage span, IReadOnlyList<SpanHop> journey)
        {
            if (journey.Count == 0)
            {
                _delivery.AddSpan(span.Craft, span, _tickUt);
                return;
            }
            var last = journey[journey.Count - 1];
            var now = _clock.Now();
            if (last.ArriveUt <= now && last.To != span.Centre)
            {
                span.Journey = journey;
                _delivery.AddSpan(last.To, span, _tickUt);
                return;
            }
            span.Journey = journey.Take(journey.Count - 1).ToArray();
            _delivery.ResumeSpan(span, new SpanHop(last.From, last.To, last.LeftUt, Math.Max(last.ArriveUt, now)));
        }

        private void PutBackInRecording(OwedReading owed)
        {
            if (!_recordings.TryGetValue(owed.Topic, out var run))
            {
                run = new Recording();
                _recordings[owed.Topic] = run;
                if (owed.HoleSinceUt != null)
                {
                    OweAGap(owed.Topic, owed.HoleSinceUt.Value);
                }
            }
            run.AddSorted(owed.Sample);
            _recordedBytes += owed.Sample.Bytes;
            // A craft in contact in the loaded world gets no link return to release it on.
            _heldForUnknownDelay.Add(owed.Topic);
        }
    }
}
