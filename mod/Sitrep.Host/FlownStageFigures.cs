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

        /* In the air an engine's thrust and flow are for the pressure and speed there. */
        private static readonly string[] FollowTheAir = { "dvActual", "thrustActual", "twrActual", "burnTime" };
        private static readonly string[] TotalsThatFollowTheAir = { "totalDvActual", "totalBurnTime" };

        /* Read on the game's thread, dropped on the courier's. */
        private readonly object _gate = new object();

        /* A far switch can put the clock back a few seconds past the newest reading, so older ones stand behind it. */
        private const int ReadingsKept = 3;
        private const double ReadingsApartUt = 30.0;

        /* Oldest first, never empty. */
        private readonly Dictionary<string, List<Held>> _held = new Dictionary<string, List<Held>>(StringComparer.Ordinal);

        /*
         * Each reading of a craft that has no figures yet, oldest first, for the first ones
         * to be compared with. Past the limit the older half is thinned, which keeps the
         * whole time a long signal delay reaches back over.
         */
        private const int EarlierKept = 200;
        private readonly Dictionary<string, List<Earlier>> _earlier = new Dictionary<string, List<Earlier>>(StringComparer.Ordinal);
        private List<ProvedFigures> _proved = new List<ProvedFigures>();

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
                foreach (var readings in _earlier.Values)
                {
                    readings.RemoveAll(reading => reading.Ut > ut);
                }
                _proved.RemoveAll(proved => proved.Ut > ut);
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
        /// <paramref name="proof"/>, when given, makes this a reading that the craft's first figures
        /// can be shown to have been true at (see <see cref="TakeProved"/>).
        /// </summary>
        public Dictionary<string, object?>? Read(string vesselId, bool flown, double ut, Func<StagingFacts?> facts, Func<StageSimulation?> simulate, Func<StagingProof?>? proof = null)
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
                        _earlier.Remove(vesselId);
                    }
                    else
                    {
                        Prove(vesselId, simulated, with, ut, proof);
                        Hold(vesselId, new Held(simulated, with, ut));
                    }
                    return simulated.Figures;
                }

                var held = _held.TryGetValue(vesselId, out var readings) ? readings.FindLast(reading => reading.Ut <= ut) : null;
                var now = held == null && proof == null ? null : facts();
                if (held != null && now != null)
                {
                    if (StillFollow(held, now))
                    {
                        return AsOf(held, now);
                    }
                    _held.Remove(vesselId);
                }
                if (proof != null)
                {
                    NoteEarlier(vesselId, now, now == null ? null : proof(), ut, flown);
                }
                return null;
            }
        }

        /// <summary>The figures shown to have been true at earlier readings since the last call, each craft's in ascending order.</summary>
        public IReadOnlyList<ProvedFigures> TakeProved()
        {
            lock (_gate)
            {
                var proved = _proved;
                _proved = new List<ProvedFigures>();
                return proved;
            }
        }

        /* A craft that could not be read, or whose figures follow the throttle, ends the run: nothing read before it is known to have lasted. */
        private void NoteEarlier(string vesselId, StagingFacts? facts, StagingProof? proof, double ut, bool flown)
        {
            if (facts == null || proof == null || proof.Burning)
            {
                _earlier.Remove(vesselId);
                return;
            }
            if (!_earlier.TryGetValue(vesselId, out var readings))
            {
                readings = new List<Earlier>();
                _earlier[vesselId] = readings;
            }
            readings.RemoveAll(other => other.Ut >= ut);
            var reading = new Earlier(facts, proof, ut, flown);
            var last = readings.Count - 1;
            if (last >= 0 && Unchanged(readings[last], reading))
            {
                /* One copy for a craft that holds what it held. */
                reading = SameAmounts(readings[last].Facts.Tanks, facts.Tanks) ? new Earlier(readings[last].Facts, readings[last].Proof, ut, flown) : reading;
                if (last >= 1 && !readings[last].Flown && readings[last].Ut - readings[last - 1].Ut < ReadingsApartUt && Unchanged(readings[last - 1], readings[last]))
                {
                    readings[last] = reading;
                    return;
                }
            }
            readings.Add(reading);
            if (readings.Count > EarlierKept)
            {
                Thin(readings);
            }
        }

        private static void Thin(List<Earlier> readings)
        {
            for (var i = readings.Count / 2; i > 0; i -= 2)
            {
                if (!readings[i].Flown && Unchanged(readings[i - 1], readings[i]) && Unchanged(readings[i], readings[i + 1]))
                {
                    readings.RemoveAt(i);
                }
            }
            if (readings.Count > EarlierKept)
            {
                readings.RemoveAt(0);
            }
        }

        /* The first figures were true at each earlier reading, newest first, until one differs in anything they follow from. */
        private void Prove(string vesselId, StageSimulation simulated, StagingFacts with, double ut, Func<StagingProof?>? proof)
        {
            if (!_earlier.TryGetValue(vesselId, out var readings))
            {
                return;
            }
            _earlier.Remove(vesselId);
            var now = proof?.Invoke();
            if (now == null || now.Burning)
            {
                return;
            }
            var first = new Held(simulated, with, ut);
            var proved = new List<ProvedFigures>();
            for (var i = readings.Count - 1; i >= 0; i--)
            {
                var then = readings[i];
                if (then.Ut >= ut)
                {
                    continue;
                }
                if (!StillFollow(first, then.Facts) || !string.Equals(with.Body, then.Facts.Body, StringComparison.Ordinal) || !SameProof(now, then.Proof))
                {
                    break;
                }
                var figures = AsOf(first, then.Facts);
                if (then.Facts.InAir)
                {
                    ForgetWhatFollowsTheAir(figures);
                }
                proved.Add(new ProvedFigures(vesselId, then.Ut, figures));
            }
            proved.Reverse();
            _proved.AddRange(proved);
        }

        /* The amounts are compared by the mass they give each part: which of them an engine burns is not known until the first figures are. */
        private static bool Unchanged(Earlier then, Earlier now) =>
            ReferenceEquals(then.Facts, now.Facts)
            || (then.Facts.CurrentStage == now.Facts.CurrentStage
                && then.Facts.InAir == now.Facts.InAir
                && string.Equals(then.Facts.Body, now.Facts.Body, StringComparison.Ordinal)
                && SameParts(then.Facts.Parts, now.Facts.Parts)
                && SameEngines(then.Facts.Engines, now.Facts.Engines)
                && SameTanks(then.Facts.Tanks, now.Facts.Tanks)
                && SameProof(then.Proof, now.Proof));

        private static bool SameTanks(List<StagingTank> then, List<StagingTank> now)
        {
            if (then.Count != now.Count)
            {
                return false;
            }
            for (var i = 0; i < then.Count; i++)
            {
                if (then[i].Part != now[i].Part || then[i].Resource != now[i].Resource || then[i].Flows != now[i].Flows)
                {
                    return false;
                }
            }
            return true;
        }

        private static bool SameAmounts(List<StagingTank> then, List<StagingTank> now)
        {
            if (!SameTanks(then, now))
            {
                return false;
            }
            for (var i = 0; i < then.Count; i++)
            {
                if (then[i].Amount != now[i].Amount
                    || then[i].Max != now[i].Max)
                {
                    return false;
                }
            }
            return true;
        }

        private static bool SameProof(StagingProof then, StagingProof now)
        {
            if (then.Masses.Count != now.Masses.Count || then.Settings.Count != now.Settings.Count)
            {
                return false;
            }
            var whole = 0.0;
            foreach (var mass in now.Masses.Values)
            {
                whole += mass;
            }
            foreach (var part in then.Masses)
            {
                if (!now.Masses.TryGetValue(part.Key, out var mass) || !(Math.Abs(mass - part.Value) <= 1e-5 * whole))
                {
                    return false;
                }
            }
            foreach (var setting in then.Settings)
            {
                if (!now.Settings.TryGetValue(setting.Key, out var value) || !string.Equals(value, setting.Value, StringComparison.Ordinal))
                {
                    return false;
                }
            }
            return true;
        }

        private static void ForgetWhatFollowsTheAir(Dictionary<string, object?> figures)
        {
            if (figures.TryGetValue("summary", out var whole) && whole is IDictionary<string, object?> summary)
            {
                var totals = new Dictionary<string, object?>(summary);
                foreach (var key in TotalsThatFollowTheAir)
                {
                    totals[key] = null;
                }
                figures["summary"] = totals;
            }
            if (!figures.TryGetValue("stages", out var raw) || raw is not IEnumerable<object?> stages)
            {
                return;
            }
            var kept = new List<object?>();
            foreach (var item in stages)
            {
                if (item is IDictionary<string, object?> stage)
                {
                    var copy = new Dictionary<string, object?>(stage);
                    foreach (var key in FollowTheAir)
                    {
                        copy[key] = null;
                    }
                    kept.Add(copy);
                }
            }
            figures["stages"] = kept;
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

        private sealed class Earlier
        {
            public Earlier(StagingFacts facts, StagingProof proof, double ut, bool flown)
            {
                Facts = facts;
                Proof = proof;
                Ut = ut;
                Flown = flown;
            }

            public StagingFacts Facts { get; }
            public StagingProof Proof { get; }
            public double Ut { get; }

            /* Read while flown with no figures yet, so a blank stands at its instant and only a statement there replaces it. */
            public bool Flown { get; }
        }
    }
}
