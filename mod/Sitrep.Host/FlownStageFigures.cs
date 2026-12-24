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
        private static readonly string[] WeighedAgainstTheBody = { "twrVac", "twrAsl", "twrActual" };

        private readonly Dictionary<string, Held> _held = new Dictionary<string, Held>(StringComparer.Ordinal);

        /// <summary>
        /// The figures <paramref name="simulate"/> finishes when <paramref name="flown"/>, and it is
        /// not called otherwise. With none from it, the craft's last ones while
        /// <paramref name="facts"/> are those they were read with. Figures read later than
        /// <paramref name="ut"/> are dropped, since a quickload has undone the flight they describe.
        /// </summary>
        public Dictionary<string, object?>? Read(string vesselId, bool flown, double ut, Func<StagingFacts?> facts, Func<StageSimulation?> simulate)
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
                    _held[vesselId] = new Held(simulated, with, ut);
                }
                return simulated.Figures;
            }

            if (!_held.TryGetValue(vesselId, out var held))
            {
                return null;
            }
            if (held.Ut > ut)
            {
                _held.Remove(vesselId);
                return null;
            }
            var now = facts();
            if (now == null)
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

        /* What is counted against the body's gravity is unknown at another body, and a stage's resources are read as they are now. */
        private static Dictionary<string, object?> AsOf(Held held, StagingFacts now)
        {
            var figures = new Dictionary<string, object?>(held.Simulation.Figures);
            if (!figures.TryGetValue("stages", out var raw) || raw is not IEnumerable<object?> stages)
            {
                return figures;
            }
            var atAnotherBody = !string.Equals(held.Facts.Body, now.Body, StringComparison.Ordinal);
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
                    foreach (var key in WeighedAgainstTheBody)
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
