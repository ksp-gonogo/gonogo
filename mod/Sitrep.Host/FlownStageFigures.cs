using System;
using System.Collections.Generic;

namespace Sitrep.Host
{
    /// <summary>
    /// The stage delta-v figures of each craft that has been flown. The stock simulation counts
    /// stages from the flown vessel's current stage, so for any other craft it answers with one
    /// empty stage. Such a craft keeps the figures read while it was flown, for as long as what
    /// they follow from is unchanged, and has none after that.
    /// </summary>
    public sealed class FlownStageFigures
    {
        /* Thrust to weight is against the body's gravity, and a sea-level figure is in its air. */
        private static readonly string[] FollowTheBody = { "twrVac", "twrAsl", "twrActual", "dvAsl", "thrustAsl" };

        /* Read on the game's thread, dropped on the courier's. */
        private readonly object _gate = new object();

        /* A far switch can put the clock back a few seconds past the newest reading, so older ones stand behind it. */
        private const int ReadingsKept = 3;
        private const double ReadingsApartUt = 30.0;

        /* Oldest first, never empty. */
        private readonly Dictionary<string, List<Held>> _held = new Dictionary<string, List<Held>>(StringComparer.Ordinal);

        /// <summary>Drops every figure read later than <paramref name="ut"/>, all of them for negative infinity. Callable from any thread.</summary>
        public void DropReadAfter(double ut)
        {
            lock (_gate)
            {
                foreach (var craft in new List<string>(_held.Keys))
                {
                    var readings = _held[craft];
                    readings.RemoveAll(reading => reading.Ut > ut);
                    if (readings.Count == 0)
                    {
                        _held.Remove(craft);
                    }
                }
            }
        }

        /* The newest reading is replaced until it stands well after the one before it, which is then kept as it is. */
        private void Hold(string vesselId, Held reading)
        {
            if (!_held.TryGetValue(vesselId, out var readings))
            {
                readings = new List<Held>();
                _held[vesselId] = readings;
            }
            readings.RemoveAll(other => other.Ut > reading.Ut);
            var last = readings.Count - 1;
            if (last >= 1 && readings[last].Ut - readings[last - 1].Ut < ReadingsApartUt)
            {
                readings[last] = reading;
                return;
            }
            readings.Add(reading);
            if (readings.Count > ReadingsKept)
            {
                readings.RemoveAt(0);
            }
        }

        /// <summary>
        /// The figures <paramref name="simulate"/> finishes when <paramref name="flown"/>, and it is
        /// not called otherwise. With none from it, the craft's last ones while
        /// <paramref name="facts"/> are those they were read with. Figures read later than
        /// <paramref name="ut"/> are not given, since the clock has gone back past them.
        /// </summary>
        public Dictionary<string, object?>? Read(string vesselId, bool flown, double ut, Func<StagingFacts?> facts, Func<StageSimulation?> simulate)
        {
            lock (_gate)
            {
                var simulated = flown ? simulate() : null;
                if (simulated != null)
                {
                    var with = facts();
                    if (with == null)
                    {
                        _held.Remove(vesselId);
                    }
                    else
                    {
                        Hold(vesselId, new Held(simulated, with, ut));
                    }
                    return simulated.Figures;
                }

                var held = _held.TryGetValue(vesselId, out var readings) ? readings.FindLast(reading => reading.Ut <= ut) : null;
                var now = held == null ? null : facts();
                if (held == null || now == null)
                {
                    return null;
                }
                if (!StillFollow(held, now))
                {
                    _held.Remove(vesselId);
                    return null;
                }
                return AsOf(held, now);
            }
        }

        private static bool StillFollow(Held held, StagingFacts now) =>
            held.Facts.CurrentStage == now.CurrentStage
            && held.Facts.InAir == now.InAir
            && SameParts(held.Facts.Parts, now.Parts)
            && SameEngines(held.Facts.Engines, now.Engines)
            && SamePropellant(held.Facts.Tanks, now.Tanks, held.Simulation.Propellants);

        private static bool SameParts(Dictionary<uint, int> then, Dictionary<uint, int> now)
        {
            if (then.Count != now.Count)
            {
                return false;
            }
            foreach (var part in then)
            {
                if (!now.TryGetValue(part.Key, out var stage) || stage != part.Value)
                {
                    return false;
                }
            }
            return true;
        }

        /* By part and place among that part's engines: a save does not list its parts in the order a loaded craft does. */
        private static bool SameEngines(List<StagingEngine> then, List<StagingEngine> now)
        {
            if (then.Count != now.Count)
            {
                return false;
            }
            var byPlace = ByPlace(now, e => e.Part.ToString());
            foreach (var engine in ByPlace(then, e => e.Part.ToString()))
            {
                if (!byPlace.TryGetValue(engine.Key, out var other)
                    || other.Ignited != engine.Value.Ignited
                    || other.Counted != engine.Value.Counted
                    || Math.Abs(other.ThrustLimit - engine.Value.ThrustLimit) > 1e-3)
                {
                    return false;
                }
            }
            return true;
        }

        private static bool SamePropellant(List<StagingTank> then, List<StagingTank> now, HashSet<string> propellants)
        {
            var before = ByPlace(then.FindAll(t => propellants.Contains(t.Resource)), t => t.Part + " " + t.Resource);
            var after = ByPlace(now.FindAll(t => propellants.Contains(t.Resource)), t => t.Part + " " + t.Resource);
            if (before.Count != after.Count)
            {
                return false;
            }
            foreach (var tank in before)
            {
                if (!after.TryGetValue(tank.Key, out var other)
                    || other.Flows != tank.Value.Flows
                    || Math.Abs(other.Amount - tank.Value.Amount) > 1e-6 * Math.Max(1.0, tank.Value.Max))
                {
                    return false;
                }
            }
            return true;
        }

        private static Dictionary<string, T> ByPlace<T>(List<T> items, Func<T, string> name)
        {
            var byPlace = new Dictionary<string, T>(StringComparer.Ordinal);
            foreach (var item in items)
            {
                var place = 0;
                while (byPlace.ContainsKey(name(item) + "#" + place))
                {
                    place++;
                }
                byPlace[name(item) + "#" + place] = item;
            }
            return byPlace;
        }

        /* What follows from the body is unknown at another body, and a stage's resources are read as they are now. */
        private static Dictionary<string, object?> AsOf(Held held, StagingFacts now)
        {
            var figures = new Dictionary<string, object?>(held.Simulation.Figures);
            var atAnotherBody = !string.Equals(held.Facts.Body, now.Body, StringComparison.Ordinal);
            if (atAnotherBody && figures.TryGetValue("summary", out var whole) && whole is IDictionary<string, object?> summary)
            {
                figures["summary"] = new Dictionary<string, object?>(summary) { ["totalDvAsl"] = null };
            }
            if (!figures.TryGetValue("stages", out var raw) || raw is not IEnumerable<object?> stages)
            {
                return figures;
            }
            var kept = new List<object?>();
            foreach (var item in stages)
            {
                if (item is not IDictionary<string, object?> stage)
                {
                    continue;
                }
                var copy = new Dictionary<string, object?>(stage);
                if (atAnotherBody)
                {
                    foreach (var key in FollowTheBody)
                    {
                        copy[key] = null;
                    }
                }
                if (copy.TryGetValue("stage", out var number) && number is int n && held.Simulation.PartsByStage.TryGetValue(n, out var parts))
                {
                    copy["resources"] = ResourcesIn(parts, now.Tanks);
                }
                kept.Add(copy);
            }
            figures["stages"] = kept;
            return figures;
        }

        private static Dictionary<string, object?> ResourcesIn(IReadOnlyList<uint> parts, List<StagingTank> tanks)
        {
            var aboard = new HashSet<uint>(parts);
            var totals = new Dictionary<string, (double Current, double Max)>(StringComparer.Ordinal);
            foreach (var tank in tanks)
            {
                if (aboard.Contains(tank.Part))
                {
                    totals.TryGetValue(tank.Resource, out var sum);
                    totals[tank.Resource] = (sum.Current + tank.Amount, sum.Max + tank.Max);
                }
            }
            var resources = new Dictionary<string, object?>();
            foreach (var total in totals)
            {
                resources[total.Key] = new Dictionary<string, object?> { ["current"] = total.Value.Current, ["max"] = total.Value.Max };
            }
            return resources;
        }

        private sealed class Held
        {
            public Held(StageSimulation simulation, StagingFacts facts, double ut)
            {
                Simulation = simulation;
                Facts = facts;
                Ut = ut;
            }

            public StageSimulation Simulation { get; }
            public StagingFacts Facts { get; }
            public double Ut { get; }
        }
    }
}
