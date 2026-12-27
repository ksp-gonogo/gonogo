using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;
using Xunit.Abstractions;

namespace Sitrep.Core.Tests
{
    /// <summary>
    /// A pruned archive beside one that is never pruned, over seeded flights that
    /// lose and regain the link, hand over what they held in parts and are saved on
    /// the way. Every vantage must read the same from both, or be told that what it
    /// had is gone.
    /// </summary>
    public class PrunedArchiveAgainstWholeTests
    {
        private const string Topic = "t";
        private const string Seat = "seat";
        private const int Seeds = 1500;
        private static readonly string[] Centres = { "A", "B", "C" };
        private static readonly string[] Everyone = { "A", "B", "C", Seat };

        private readonly ITestOutputHelper _out;

        public PrunedArchiveAgainstWholeTests(ITestOutputHelper output)
        {
            _out = output;
        }

        private static ArchiveSample? Shown(IReadOnlyList<ArchiveSample> samples, string vantage, double now, double through = double.PositiveInfinity)
        {
            for (var i = samples.Count - 1; i >= 0; i--)
            {
                if (samples[i].ValidAt <= through && samples[i].ValidAt + samples[i].Stamp!.For(vantage) <= now)
                {
                    return samples[i];
                }
            }
            return null;
        }

        private static double Ut(ArchiveSample? sample) => sample?.ValidAt ?? double.NaN;

        [Fact]
        public void NoVantageReadsAnythingElseFromAPrunedArchiveWithoutBeingToldItIsMissing()
        {
            var wrong = new SortedDictionary<string, (int Count, string First)>(StringComparer.Ordinal);
            void Differs(string kind, string what) =>
                wrong[kind] = wrong.TryGetValue(kind, out var seen) ? (seen.Count + 1, seen.First) : (1, what);

            var compared = 0;
            var told = 0;
            for (var seed = 0; seed < Seeds; seed++)
            {
                Fly(seed, Differs, ref compared, ref told);
            }

            _out.WriteLine(compared + " rewinds compared, " + told + " told of a gap");
            foreach (var kind in wrong)
            {
                _out.WriteLine(kind.Key + ": " + kind.Value.Count + ", first " + kind.Value.First);
            }
            Assert.Empty(wrong.Keys);
            Assert.True(told > 0, "no rewind landed in a pruned stretch, so nothing was tested");
        }

        private static void Fly(int seed, Action<string, string> differs, ref int compared, ref int told)
        {
            var random = new Random(seed);
            var whole = new Archive();
            var pruned = new Archive();
            var delay = new Dictionary<string, double> { ["A"] = random.Next(0, 3), ["B"] = random.Next(0, 60), ["C"] = random.Next(0, 200), [Seat] = 0 };
            var watching = Everyone.Where(_ => random.Next(3) > 0).ToList();
            if (watching.Count == 0)
            {
                watching.Add("A");
            }
            var reached = Centres.Where(_ => random.Next(4) > 0).ToArray();
            var aboard = new List<(double Ut, long Id)>();
            var saves = new List<double>();
            var dark = false;
            var keepsLane = seed % 2 == 0;

            void Record(double ut, DelayStamp stamp, long id)
            {
                whole.Record(Topic, ut, ut, 0, stamp, id);
                pruned.Record(Topic, ut, ut, 0, stamp, id);
            }

            for (var now = 1; now <= 400; now++)
            {
                if (random.Next(60) == 0)
                {
                    dark = !dark;
                }
                var id = whole.ClaimSampleId();
                pruned.ClaimSampleId();
                Record(now, dark ? DelayStamp.DeliveredTo(Seat, 0.0) : new DelayStamp(0.0, delay), id);
                if (dark)
                {
                    aboard.Add((now, id));
                }
                if (aboard.Count > 0 && (!dark || random.Next(15) == 0))
                {
                    var landed = random.Next(1, aboard.Count + 1);
                    foreach (var centre in reached)
                    {
                        foreach (var (ut, held) in aboard.Take(landed))
                        {
                            Record(ut, DelayStamp.DeliveredTo(centre, now + delay[centre] - ut), held);
                        }
                    }
                    aboard.RemoveRange(0, landed);
                }
                if (random.Next(70) == 0 && saves.Count < 6)
                {
                    saves.Add(now);
                }
                if (random.Next(12) != 0)
                {
                    continue;
                }

                var all = whole.Samples(Topic).ToList();
                var owed = double.MaxValue;
                foreach (var vantage in watching)
                {
                    var shown = Shown(all, vantage, now);
                    if (shown != null)
                    {
                        pruned.NoteRead(Topic, vantage, shown.Value.ValidAt);
                    }
                    foreach (var sample in all)
                    {
                        var arrival = sample.ValidAt + sample.Stamp!.For(vantage);
                        if (arrival > now && !double.IsInfinity(arrival))
                        {
                            owed = Math.Min(owed, sample.ValidAt);
                        }
                    }
                }
                var keptFrom = keepsLane ? now - 210.0 : double.MaxValue;
                pruned.PruneToVantageCursors(
                    new Dictionary<string, double> { [Topic] = owed },
                    (_, vantage) => watching.Contains(vantage),
                    saves.Count == 0 ? double.NegativeInfinity : saves.Min() - watching.Max(vantage => delay[vantage]),
                    _ => keptFrom,
                    saves.ToArray(),
                    now);

                var left = pruned.Samples(Topic).ToList();
                foreach (var vantage in watching)
                {
                    for (var later = now; later < now + 260; later += 13)
                    {
                        if (!Ut(Shown(all, vantage, later)).Equals(Ut(Shown(left, vantage, later))))
                        {
                            differs("going on", "seed " + seed + " pruned at " + now + ", " + vantage + " at " + later);
                        }
                    }
                }
            }

            var instant = saves.Count > 0 && seed % 3 == 0 ? saves[random.Next(saves.Count)] : random.Next(1, 401);
            var asItWas = whole.Samples(Topic).ToList();
            var asKept = pruned.Samples(Topic).ToList();
            pruned.ResetTimeline(instant);
            foreach (var vantage in Everyone)
            {
                compared++;
                var was = Shown(asItWas, vantage, instant, instant);
                var kept = Shown(asKept, vantage, instant, instant);
                // Shown nothing at all: never an old reading in place of what was current.
                if (kept == null)
                {
                    continue;
                }
                var missing = pruned.IsMissingSince(Topic, kept.Value.ValidAt, vantage, instant);
                if (missing)
                {
                    told++;
                    var lostNothing = asItWas.Where(sample => sample.ValidAt <= instant && !double.IsInfinity(sample.Stamp!.For(vantage))).Select(sample => sample.ValidAt)
                        .Distinct().Except(asKept.Where(sample => !double.IsInfinity(sample.Stamp!.For(vantage))).Select(sample => sample.ValidAt)).All(ut => ut <= kept.Value.ValidAt);
                    if (lostNothing)
                    {
                        differs("told of a gap in a whole record", "seed " + seed + " back to " + instant + ", " + vantage);
                    }
                    continue;
                }
                if (!Ut(was).Equals(Ut(kept)))
                {
                    differs("rewound, and not told", "seed " + seed + " back to " + instant + ", " + vantage + ": " + Ut(was) + " became " + Ut(kept));
                }
            }
        }
    }
}
