using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Core;

namespace Sitrep.Host
{
    /// <summary>
    /// The news of a lost craft, and of a flight's end, that has not yet reached every
    /// command centre, kept with the game. It is said once, so nothing in a loaded
    /// world would say it again: each sample is saved with the arrival each centre still waits for, and
    /// a load sends it on to arrive then.
    /// </summary>
    public sealed partial class ChannelEngine
    {
        private const string NewsSection = "newsInFlight";

        private sealed class NewsSample
        {
            public string Node = "";
            public string Topic = "";
            public object? Value;
            public double ValidAt;
            public DelayStamp Stamp = null!;
        }

        private readonly object _newsGate = new object();
        private readonly List<NewsSample> _news = new List<NewsSample>();

        private static bool IsSaidOnce(string topic) =>
            topic == Crash.CrashTopics.LastCrashTopic
            || topic == Crash.CrashTopics.HasRecentTopic
            || topic == Flight.FlightTopics.EndedTopic;

        private void KeepNewsInFlight(string topic, object? value, double ut, DelayStamp? sentUnder)
        {
            if (!IsSaidOnce(topic))
            {
                return;
            }
            var node = NodeFor(topic);
            lock (_newsGate)
            {
                _news.RemoveAll(sample => StillOwedTo(sample) == null);
                _news.Add(new NewsSample { Node = node, Topic = topic, Value = value, ValidAt = ut, Stamp = sentUnder ?? _network.StampFor(node) });
            }
        }

        /// <summary>The delay to each centre the sample has not reached, infinite for one it has, or null once it has reached them all.</summary>
        private DelayStamp? StillOwedTo(NewsSample sample)
        {
            var now = _clock.Now();
            double Owed(double delay) => sample.ValidAt + delay > now ? delay : double.PositiveInfinity;

            var rows = new Dictionary<string, double>(StringComparer.Ordinal);
            foreach (var vantage in _activeCentreIds.Append(MetaVantage).Append(HomeCommandNode))
            {
                rows[vantage] = Owed(sample.Stamp.For(vantage));
            }
            var others = Owed(sample.Stamp.BaseSeconds);
            return double.IsPositiveInfinity(others) && rows.Values.All(double.IsPositiveInfinity)
                ? null
                : new DelayStamp(others, rows);
        }

        /// <summary>Callable from any thread.</summary>
        private string? NewsInFlightNow()
        {
            var saved = new List<object?>();
            lock (_newsGate)
            {
                foreach (var sample in _news)
                {
                    var owed = StillOwedTo(sample);
                    if (owed == null)
                    {
                        continue;
                    }
                    // A delay with no finite value is written as null and read back as never.
                    saved.Add(new Dictionary<string, object?>
                    {
                        ["node"] = sample.Node,
                        ["topic"] = sample.Topic,
                        ["value"] = sample.Value,
                        ["validAt"] = sample.ValidAt,
                        ["others"] = Finite(owed.BaseSeconds),
                        ["centres"] = _activeCentreIds.Append(MetaVantage).Append(HomeCommandNode).Distinct()
                            .ToDictionary(vantage => vantage, vantage => Finite(owed.For(vantage))),
                    });
                }
            }
            if (saved.Count == 0)
            {
                return null;
            }
            var text = new StringBuilder();
            JsonWriter.AppendValue(text, saved);
            return text.ToString();

            static object? Finite(double delay) => double.IsInfinity(delay) ? null : (object)delay;
        }

        /// <summary>Courier thread, at a timeline reset: what the loaded save had on its way is sent again, and nothing else is.</summary>
        private void RestoreNewsInFlight(string? kept)
        {
            lock (_newsGate)
            {
                _news.Clear();
            }
            if (kept == null || !(JsonReader.Parse(kept) is List<object?> saved))
            {
                return;
            }
            foreach (var entry in saved.OfType<Dictionary<string, object?>>())
            {
                if (entry["node"] is not string node || entry["topic"] is not string topic
                    || entry["validAt"] is not double validAt || entry["centres"] is not Dictionary<string, object?> centres)
                {
                    continue;
                }
                var stamp = new DelayStamp(Delay(entry["others"]), centres.ToDictionary(c => c.Key, c => Delay(c.Value), StringComparer.Ordinal));
                var value = entry["value"];
                lock (_newsGate)
                {
                    _news.Add(new NewsSample { Node = node, Topic = topic, Value = value, ValidAt = validAt, Stamp = stamp });
                }
                // A reset re-sends the state its archive still holds, and never an event.
                if (DeclarationOf(topic)?.Kind != SampleKind.Event && _courier.Holds(node, topic, validAt))
                {
                    continue;
                }
                _courier.Record(node, topic, value, validAt, DeliveryFor(topic), IsKeyframeFor(topic, value), null, stamp);
            }

            static double Delay(object? saved) => saved is double seconds ? seconds : double.PositiveInfinity;
        }
    }
}
