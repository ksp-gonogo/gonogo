using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Core;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;

namespace Sitrep.Host
{
    /// <summary>
    /// The news of a lost craft, and of a flight's end, that has not yet reached every
    /// command centre, kept with the game. It is said once, so nothing in a loaded
    /// world would say it again: each sample is saved with the arrival each centre still waits for, and
    /// a load sends it on to arrive then. News still waiting for a link, aboard a
    /// craft or at a relay, is saved where it waits and put back there. The last word
    /// of a craft that has left the game, the last sight of it, and word of which centres
    /// could still hear it, are kept the same way.
    /// </summary>
    public sealed partial class ChannelEngine
    {
        private const string NewsSection = "newsInFlight";

        private sealed class NewsSample
        {
            public string Node = "";

            /// <summary>The craft that said it, as a bare guid, or null where none is known to have.</summary>
            public string? Craft;
            public string Topic = "";
            public object? Value;
            public double ValidAt;
            public DelayStamp Stamp = null!;
        }

        private readonly object _newsGate = new object();

        /// <summary>The craft that have left the game, by bare guid: no later word of a route to one will replace the word still on its way.</summary>
        private readonly HashSet<string> _craftSaidItsLast = new HashSet<string>(StringComparer.Ordinal);

        private readonly List<NewsSample> _news = new List<NewsSample>();

        // What is waiting for a link, as of the last tick, and whether anything might be.
        private List<object?> _newsWaiting = new List<object?>();
        private bool _newsMayWait;

        /// <summary>Each craft whose last word is waiting for a link, by bare guid.</summary>
        private readonly HashSet<string> _endsWaiting = new HashSet<string>(StringComparer.Ordinal);

        private static bool IsSaidOnce(string topic) =>
            topic == Crash.CrashTopics.LastCrashTopic
            || topic == Crash.CrashTopics.HasRecentTopic
            || topic == Flight.FlightTopics.EndedTopic;

        /// <summary>Whether <paramref name="value"/> is said once: any of the news topics, and a craft's last word on the topic that carries its state.</summary>
        private static bool IsSaidOnce(string topic, object? value) => IsSaidOnce(topic) || value is CraftState { Exists: false };

        /// <summary>Whether a reading on <paramref name="topic"/> can be one that is said once.</summary>
        private static bool MayCarryNews(string topic) => IsSaidOnce(topic) || topic.StartsWith(CraftStatePrefix, StringComparison.Ordinal);

        private void KeepNewsInFlight(string topic, object? value, double ut, DelayStamp? sentUnder, string? saidBy)
        {
            if (!IsSaidOnce(topic))
            {
                return;
            }
            var node = NodeFor(topic);
            lock (_newsGate)
            {
                var vantages = NewsVantages();
                _news.RemoveAll(sample => StillOwedTo(sample, vantages) == null);
                _news.Add(new NewsSample { Node = node, Craft = saidBy, Topic = topic, Value = value, ValidAt = ut, Stamp = sentUnder ?? _network.StampFor(node) });
            }
        }

        /// <summary>Keeps the last word or the last sight of a craft, or word of which centres can hear it, until it has reached every centre.</summary>
        private void KeepCraftWordInFlight(string vesselId, string topic, object word, double ut, DelayStamp sentUnder)
        {
            lock (_newsGate)
            {
                var vantages = NewsVantages();
                _news.RemoveAll(sample => StillOwedTo(sample, vantages) == null);
                _news.Add(new NewsSample { Node = NodeFor(topic), Craft = vesselId, Topic = topic, Value = word, ValidAt = ut, Stamp = sentUnder });
            }
        }

        private static bool IsEnd(NewsSample sample) => sample.Value is CraftState || sample.Value is CraftSighting;

        /// <summary>Notes whether the craft has left the game. Word of its routes is saved only once it has, since a craft still in the game says it again after a load.</summary>
        private void NoteSaidItsLast(string vesselId, bool gone)
        {
            lock (_newsGate)
            {
                if (gone)
                {
                    _craftSaidItsLast.Add(vesselId);
                }
                else
                {
                    _craftSaidItsLast.Remove(vesselId);
                }
            }
        }

        private bool HasSaidItsLast(string vesselId)
        {
            lock (_newsGate)
            {
                return _craftSaidItsLast.Contains(vesselId);
            }
        }

        private bool IsLastWordOfRoutes(NewsSample sample) => sample.Value is CraftReach && _craftSaidItsLast.Contains(sample.Craft!);

        public IReadOnlyCollection<string> CraftWhoseEndIsCrossing()
        {
            var crossing = new HashSet<string>(StringComparer.Ordinal);
            lock (_newsGate)
            {
                crossing.UnionWith(_endsWaiting);
                if (_news.Count == 0)
                {
                    return crossing;
                }
                var vantages = NewsVantages();
                foreach (var sample in _news)
                {
                    if ((IsEnd(sample) || IsLastWordOfRoutes(sample)) && StillOwedTo(sample, vantages) != null)
                    {
                        crossing.Add(sample.Craft!);
                    }
                }
            }
            return crossing;
        }

        private bool EndIsWaiting(string vesselId)
        {
            lock (_newsGate)
            {
                return _endsWaiting.Contains(vesselId);
            }
        }

        public CraftEnd? EndOnItsWay(string vesselId, string centre)
        {
            var now = _clock.Now();
            lock (_newsGate)
            {
                foreach (var sample in _news)
                {
                    if (!IsEnd(sample) || !SameCraft(sample.Craft!, vesselId))
                    {
                        continue;
                    }
                    var at = sample.ValidAt + sample.Stamp.For(centre);
                    if (at > now && !double.IsInfinity(at))
                    {
                        return (sample.Value as CraftState)?.End ?? (sample.Value as CraftSighting)?.End ?? CraftEnd.Absorbed;
                    }
                }
            }
            return null;
        }

        public bool NoRouteOnItsWay(string vesselId, string centre)
        {
            var now = _clock.Now();
            lock (_newsGate)
            {
                foreach (var sample in _news)
                {
                    if (!(sample.Value is CraftReach reach) || reach.Reaches(centre) || !SameCraft(sample.Craft!, vesselId))
                    {
                        continue;
                    }
                    var at = sample.ValidAt + sample.Stamp.For(centre);
                    if (at > now && !double.IsInfinity(at))
                    {
                        return true;
                    }
                }
            }
            return false;
        }

        /// <summary>When the last of the craft's news still on its way lands, or null when none is.</summary>
        private double? LastNewsDueUt(string vesselId)
        {
            double? last = null;
            lock (_newsGate)
            {
                foreach (var sample in _news)
                {
                    if (sample.Craft == null || !SameCraft(sample.Craft, vesselId))
                    {
                        continue;
                    }
                    var at = sample.ValidAt + Longest(sample.Stamp);
                    if (at > _clock.Now() && !(at <= last))
                    {
                        last = at;
                    }
                }
            }
            return last;
        }

        public double? CraftNewsDueUt(string vesselId)
        {
            var now = _clock.Now();
            double? due = null;
            lock (_newsGate)
            {
                foreach (var sample in _news)
                {
                    if (sample.Craft == null || IsEnd(sample) || sample.Value is CraftReach || !SameCraft(sample.Craft, vesselId))
                    {
                        continue;
                    }
                    foreach (var centre in _activeCentreIds)
                    {
                        var at = sample.ValidAt + sample.Stamp.For(centre);
                        if (at > now && !double.IsInfinity(at) && !(at >= due))
                        {
                            due = at;
                        }
                    }
                }
            }
            return due;
        }

        /// <summary>Every vantage a delay is saved for. The set of centres is replaced whole, never changed, so one read of it is safe on any thread.</summary>
        private List<string> NewsVantages() =>
            _activeCentreIds.Append(MetaVantage).Append(HomeCommandNode).Distinct().ToList();

        /// <summary>The delay to each centre the sample has not reached, infinite for one it has, or null once it has reached them all.</summary>
        private DelayStamp? StillOwedTo(NewsSample sample, IReadOnlyList<string> vantages)
        {
            var now = _clock.Now();
            double Owed(double delay) => sample.ValidAt + delay > now ? delay : double.PositiveInfinity;

            var rows = new Dictionary<string, double>(StringComparer.Ordinal);
            // A centre the sample has its own delay to is still owed it before the game lists that centre again after a load.
            foreach (var vantage in vantages.Concat(sample.Stamp.ByVantage()?.Keys ?? Enumerable.Empty<string>()))
            {
                rows[vantage] = Owed(sample.Stamp.For(vantage));
            }
            var others = Owed(sample.Stamp.BaseSeconds);
            return double.IsPositiveInfinity(others) && rows.Values.All(double.IsPositiveInfinity)
                ? null
                : new DelayStamp(others, rows);
        }

        /// <summary>Courier thread, once a tick: notes the news still waiting for a link, for a save to carry.</summary>
        private void NoteNewsWaiting()
        {
            if (!_newsMayWait)
            {
                return;
            }
            var waiting = new Dictionary<(string Topic, long Id), OwedReading>();
            foreach (var held in CopiesHeld(MayCarryNews))
            {
                if (held.Craft == null || !IsSaidOnce(held.Topic, held.Sample.Value))
                {
                    continue;
                }
                var key = (held.Topic, held.Sample.SampleId);
                if (!waiting.TryGetValue(key, out var news))
                {
                    news = new OwedReading(held.Craft, held.Topic, held.Sample);
                    waiting[key] = news;
                }
                if (held.Centre == null)
                {
                    news.Centres = null;
                    continue;
                }
                news.Centres?.Add(held.Centre);
                // The node before keeps a copy for a while, so the one that has got furthest says where it is.
                if (held.Journey != null && (!news.Journeys.TryGetValue(held.Centre, out var known) || known.Count < held.Journey.Count))
                {
                    news.Journeys[held.Centre] = held.Journey;
                }
            }
            // What a load has not put back yet is in none of those places.
            foreach (var owed in _owedAgain.Where(owed => IsSaidOnce(owed.Key.Topic, owed.Value.Sample.Value)))
            {
                waiting[owed.Key] = owed.Value;
            }

            var unpacked = new Dictionary<byte[], object?>();
            var saved = waiting.Values.Select(news => (object?)new Dictionary<string, object?>
            {
                ["craft"] = news.Craft,
                ["topic"] = news.Topic,
                ["value"] = news.Sample.Value is CraftState ? null : news.Sample.Packed == null ? news.Sample.Value : ValueOf(news.Sample, unpacked),
                ["heard"] = news.Sample.Value is CraftState gone ? HeardSnapshotCodec.EndHeard(gone) : null,
                ["ut"] = news.Sample.Ut,
                ["readAboardBy"] = news.Sample.ReadAboardBy,
                ["centres"] = news.Centres?.ToList(),
                ["journeys"] = news.Journeys.ToDictionary(j => j.Key, j => (object?)j.Value
                    .Select(hop => (object?)new List<object?> { hop.From, hop.To, hop.LeftUt, hop.ArriveUt }).ToList()),
            }).ToList();
            lock (_newsGate)
            {
                _newsWaiting = saved;
                _endsWaiting.Clear();
                _endsWaiting.UnionWith(waiting.Values.Where(news => news.Sample.Value is CraftState).Select(news => CraftStateRecorder.GuidOf(news.Craft)));
            }
            _newsMayWait = waiting.Count > 0;
        }

        /// <summary>Callable from any thread.</summary>
        private string? NewsInFlightNow()
        {
            var vantages = NewsVantages();
            var crossing = new List<object?>();
            var ends = new List<object?>();
            var routes = new List<object?>();
            List<object?> waiting;
            lock (_newsGate)
            {
                waiting = _newsWaiting;
                foreach (var sample in _news)
                {
                    var owed = StillOwedTo(sample, vantages);
                    if (owed == null)
                    {
                        continue;
                    }
                    // A delay with no finite value is written as null and read back as never.
                    var others = Finite(owed.BaseSeconds);
                    var centres = owed.ByVantage()!.ToDictionary(row => row.Key, row => Finite(row.Value));
                    if (sample.Value is CraftReach reach)
                    {
                        if (IsLastWordOfRoutes(sample))
                        {
                            routes.Add(new Dictionary<string, object?>
                            {
                                ["craft"] = sample.Craft,
                                ["reach"] = HeardSnapshotCodec.ReachMap(reach),
                                ["others"] = others,
                                ["centres"] = centres,
                            });
                        }
                        continue;
                    }
                    if (IsEnd(sample))
                    {
                        ends.Add(new Dictionary<string, object?>
                        {
                            ["craft"] = sample.Craft,
                            ["heard"] = sample.Value is CraftState heard ? HeardSnapshotCodec.EndHeard(heard) : null,
                            ["seen"] = sample.Value is CraftSighting seen ? HeardSnapshotCodec.EndSeen(seen) : null,
                            ["others"] = others,
                            ["centres"] = centres,
                        });
                        continue;
                    }
                    crossing.Add(new Dictionary<string, object?>
                    {
                        ["node"] = sample.Node,
                        ["craft"] = sample.Craft,
                        ["topic"] = sample.Topic,
                        ["value"] = sample.Value,
                        ["validAt"] = sample.ValidAt,
                        ["others"] = others,
                        ["centres"] = centres,
                    });
                }
            }
            if (crossing.Count == 0 && ends.Count == 0 && routes.Count == 0 && waiting.Count == 0)
            {
                return null;
            }
            var text = new StringBuilder();
            JsonWriter.AppendValue(text, new Dictionary<string, object?> { ["crossing"] = crossing, ["ends"] = ends, ["routes"] = routes, ["waiting"] = waiting });
            return text.ToString();

            static object? Finite(double delay) => double.IsInfinity(delay) ? null : (object)delay;
        }

        /// <summary>
        /// Courier thread, at a timeline reset: what the loaded save had on its way or
        /// waiting is sent again, and nothing else is. An entry that is not whole, as
        /// another version might write, is passed over.
        /// </summary>
        private void RestoreNewsInFlight(string? kept)
        {
            lock (_newsGate)
            {
                _news.Clear();
                _craftSaidItsLast.Clear();
                _newsWaiting = new List<object?>();
            }
            var saved = Parsed(kept);
            foreach (var entry in Entries(saved, "crossing"))
            {
                RestoreCrossing(entry);
            }
            foreach (var entry in Entries(saved, "ends"))
            {
                RestoreEnd(entry);
            }
            foreach (var entry in Entries(saved, "routes"))
            {
                RestoreRoutes(entry);
            }
            foreach (var entry in Entries(saved, "waiting"))
            {
                RestoreWaiting(entry);
            }
            _newsMayWait = true;
            NoteNewsWaiting();

            static Dictionary<string, object?>? Parsed(string? text)
            {
                try
                {
                    return text == null ? null : JsonReader.Parse(text) as Dictionary<string, object?>;
                }
                catch (Exception)
                {
                    return null;
                }
            }

            static IEnumerable<Dictionary<string, object?>> Entries(Dictionary<string, object?>? section, string name) =>
                section != null && section.TryGetValue(name, out var list) && list is List<object?> entries
                    ? entries.OfType<Dictionary<string, object?>>()
                    : Enumerable.Empty<Dictionary<string, object?>>();
        }

        private static object? Field(Dictionary<string, object?> entry, string name) =>
            entry.TryGetValue(name, out var value) ? value : null;

        private void RestoreCrossing(Dictionary<string, object?> entry)
        {
            if (Field(entry, "node") is not string node || Field(entry, "topic") is not string topic
                || Field(entry, "validAt") is not double validAt || Field(entry, "centres") is not Dictionary<string, object?> centres)
            {
                return;
            }
            var stamp = SavedStamp(entry, centres);
            var value = Field(entry, "value");
            lock (_newsGate)
            {
                _news.Add(new NewsSample { Node = node, Craft = Field(entry, "craft") as string, Topic = topic, Value = value, ValidAt = validAt, Stamp = stamp });
            }
            // A reset re-sends the state its archive still holds, and never an event.
            if (DeclarationOf(topic)?.Kind != SampleKind.Event && _courier.Holds(node, topic, validAt))
            {
                return;
            }
            _courier.Record(node, topic, value, validAt, DeliveryFor(topic), IsKeyframeFor(topic, value), null, stamp);
        }

        private static DelayStamp SavedStamp(Dictionary<string, object?> entry, Dictionary<string, object?> centres)
        {
            return new DelayStamp(Delay(Field(entry, "others")), centres.ToDictionary(c => c.Key, c => Delay(c.Value), StringComparer.Ordinal));

            static double Delay(object? saved) => saved is double seconds ? seconds : double.PositiveInfinity;
        }

        private void RestoreEnd(Dictionary<string, object?> entry)
        {
            if (Field(entry, "craft") is not string craft || Field(entry, "centres") is not Dictionary<string, object?> centres)
            {
                return;
            }
            var stamp = SavedStamp(entry, centres);
            if (Field(entry, "heard") is Dictionary<string, object?> heard && HeardSnapshotCodec.EndHeardFrom(heard) is { } gone)
            {
                SendWordOn(craft, CraftStateTopic(craft), gone, gone.CapturedUt, stamp);
            }
            if (Field(entry, "seen") is Dictionary<string, object?> seen && HeardSnapshotCodec.EndSeenFrom(seen) is { } sighting)
            {
                SendWordOn(craft, CraftSightingTopic(craft), sighting, sighting.CapturedUt, stamp);
            }
        }

        private void RestoreRoutes(Dictionary<string, object?> entry)
        {
            if (Field(entry, "craft") is not string craft || Field(entry, "centres") is not Dictionary<string, object?> centres
                || Field(entry, "reach") is not Dictionary<string, object?> saved || HeardSnapshotCodec.ReachFrom(saved) is not { } reach)
            {
                return;
            }
            NoteSaidItsLast(craft, gone: true);
            SendWordOn(craft, CraftReachTopic(craft), reach, reach.CapturedUt, SavedStamp(entry, centres));
        }

        private void SendWordOn(string craft, string topic, object word, double ut, DelayStamp stamp)
        {
            KeepCraftWordInFlight(craft, topic, word, ut, stamp);
            var node = NodeFor(topic);
            // A load of this run's own save finds it in the archive still, on its way under the delays it left with.
            if (_courier.Holds(node, topic, ut))
            {
                return;
            }
            _lastRecordedUt[topic] = ut;
            _courier.Record(node, topic, word, ut, sentUnder: stamp);
        }

        private void RestoreWaiting(Dictionary<string, object?> entry)
        {
            if (Field(entry, "craft") is not string craft || Field(entry, "topic") is not string topic
                || Field(entry, "ut") is not double ut)
            {
                return;
            }
            // A load of this run's own save has already owed it from what it held.
            if (_owedAgain.Values.Any(known => known.Topic == topic && known.Sample.Ut == ut))
            {
                return;
            }
            var value = Field(entry, "heard") is Dictionary<string, object?> heard ? HeardSnapshotCodec.EndHeardFrom(heard) : Field(entry, "value");
            // A craft's last word read back as anything else is not whole.
            if (topic.StartsWith(CraftStatePrefix, StringComparison.Ordinal) != value is CraftState || !craft.StartsWith(CraftPrefix, StringComparison.Ordinal))
            {
                return;
            }
            var sample = ToHold(topic, value, ut, _courier.ClaimSampleId(NodeFor(topic)), Field(entry, "readAboardBy") as string);
            var owed = new OwedReading(craft, topic, sample);
            if (Field(entry, "centres") is List<object?> centres)
            {
                owed.Centres!.UnionWith(centres.OfType<string>());
            }
            else
            {
                owed.Centres = null;
            }
            if (Field(entry, "journeys") is Dictionary<string, object?> journeys)
            {
                foreach (var journey in journeys)
                {
                    if (journey.Value is List<object?> hops)
                    {
                        owed.Journeys[journey.Key] = hops.OfType<List<object?>>()
                            .Where(hop => hop.Count == 4 && hop[0] is string && hop[1] is string && hop[2] is double && hop[3] is double)
                            .Select(hop => new SpanHop((string)hop[0]!, (string)hop[1]!, (double)hop[2]!, (double)hop[3]!))
                            .ToList();
                    }
                }
            }
            _owedAgain[(topic, sample.SampleId)] = owed;
            _recordedBytes += sample.Bytes;
        }
    }
}
