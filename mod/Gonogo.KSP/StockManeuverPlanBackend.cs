using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Host;
using Sitrep.Host.Maneuver;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// The vanilla maneuver-plan provider: KSP's own patched-conic solver,
    /// read off <see cref="ActiveVesselScope.Current"/>.
    ///
    /// <para>Lives here rather than in <c>Sitrep.Host</c> because it touches
    /// live KSP types, exactly as <c>StockActionGroupsBackend</c> and
    /// <c>CommNetBackend</c> do for their own capabilities.</para>
    /// </summary>
    internal sealed class StockManeuverPlanBackend : IManeuverPlanSource
    {
        private readonly ReferenceIdRegistry<global::ManeuverNode> _ids;
        private readonly CraftBurnIds _burnIds = new CraftBurnIds();
        private readonly FlownBurnResults _burnResults = new FlownBurnResults();
        private PatchedConicSolver? _solver;
        private int _solverSeenAtFrame;

        /// <param name="ids">
        /// Shared with <c>KspVesselActuator</c>, which is what makes a burn's
        /// id resolve back to a live node in <c>vessel.maneuver.update</c>/
        /// <c>.remove</c>. See <see cref="ReferenceIdRegistry{T}"/>.
        /// </param>
        internal StockManeuverPlanBackend(ReferenceIdRegistry<global::ManeuverNode> ids)
        {
            _ids = ids;
        }

        public string ProviderId => "stock-patched-conic";

        /// <summary>
        /// Stock's own vacuum stage simulation, or an empty list when it has
        /// nothing to say. Vacuum figures because a queued burn is an orbital
        /// one; <c>startMass</c>/<c>endMass</c> come along because BurnTiming
        /// needs the stage's own mass ratio, and taking it from the same
        /// <c>DeltaVStageInfo</c> the delta-v came from is what stops the two
        /// disagreeing.
        ///
        /// <para>The simulation answers for the craft being flown alone. Before it
        /// has, and for any other craft, these are the figures the craft was last
        /// flown with while they still hold (see <see cref="FlownStageFigures"/>),
        /// and empty for a craft that has none. Unlike the stage-delta-v capture,
        /// this does not wake the sim: that capture already asks, and asking twice
        /// per tick from two places is how one of them ends up fighting the
        /// other.</para>
        /// </summary>
        private static List<BurnTiming.StageBudget> StageBudgets(Vessel vessel, double ut)
        {
            var budgets = new List<BurnTiming.StageBudget>();
            var dv = vessel == ActiveVesselScope.Focused ? vessel.VesselDeltaV : null;
            if (dv == null || !dv.IsReady)
            {
                return LastFlownBudgets(vessel, ut);
            }

            var stages = dv.OperatingStageInfo;
            if (stages == null)
            {
                return budgets;
            }

            foreach (var stage in stages)
            {
                if (stage == null)
                {
                    continue;
                }
                budgets.Add(new BurnTiming.StageBudget
                {
                    DeltaV = stage.deltaVinVac,
                    BurnTime = stage.stageBurnTime,
                    StartMass = stage.startMass,
                    EndMass = stage.endMass,
                });
            }

            return budgets;
        }

        private static List<BurnTiming.StageBudget> LastFlownBudgets(Vessel vessel, double ut)
        {
            var budgets = new List<BurnTiming.StageBudget>();
            var figures = KspHost.LastFlownStageFigures(vessel, ut);
            if (figures == null || !figures.TryGetValue("stages", out var raw) || raw is not IEnumerable<object?> stages)
            {
                return budgets;
            }
            foreach (var item in stages)
            {
                if (item is IDictionary<string, object?> stage)
                {
                    budgets.Add(new BurnTiming.StageBudget
                    {
                        DeltaV = (double)stage["dvVac"]!,
                        BurnTime = (double)stage["burnTime"]!,
                        StartMass = (double)stage["startMass"]!,
                        EndMass = (double)stage["endMass"]!,
                    });
                }
            }
            return budgets;
        }

        /* In axes that do not turn: the game's own vectors are in axes that turn with a body the flown craft is low over. */
        private static CoastState? CoastAt(Vessel vessel, double ut)
        {
            var orbit = vessel.orbit;
            if (orbit == null || orbit.referenceBody == null)
            {
                return null;
            }
            var anomaly = orbit.TrueAnomalyAtUT(ut);
            var position = orbit.getPositionFromTrueAnomaly(anomaly, false);
            var velocity = orbit.getOrbitalVelocityAtTrueAnomaly(anomaly, false);
            return new CoastState(
                orbit.referenceBody.bodyName,
                new[] { position.x, position.y, position.z },
                new[] { velocity.x, velocity.y, velocity.z });
        }

        /// <summary>
        /// The active craft's plan, or null when it cannot hold one: before the
        /// Tracking Station is upgraded the game gives no craft a planner. An
        /// empty list is the ordinary "planner present, nothing queued".
        ///
        /// <para>The game takes the planner away from a craft it is not flying and
        /// saves the plan into <c>flightPlanNode</c>. That is read while the craft
        /// has no planner of its own, as when its kerbal has stepped out, and in the
        /// first frames after a switch to it, while the game is still putting the
        /// saved burns back.</para>
        /// </summary>
        public IList<Sitrep.Contract.ManeuverNode>? Plan()
        {
            var vessel = ActiveVesselScope.Current;
            if (vessel == null)
            {
                return null;
            }
            var ut = Planetarium.GetUniversalTime();
            var solver = vessel.patchedConicSolver;
            if (solver == null || solver.maneuverNodes == null)
            {
                return PlanOf(vessel, ut);
            }

            var live = new List<global::ManeuverNode>();
            foreach (var node in solver.maneuverNodes)
            {
                if (node != null)
                {
                    live.Add(node);
                }
            }

            var saved = vessel.flightPlanNode != null ? vessel.flightPlanNode.CountNodes : 0;
            if (SavedPlanLoad.StillLoading(live.Count, saved, FramesSinceSeen(solver)))
            {
                return PlanOf(vessel, ut);
            }

            AssignIds(vessel, live);

            // The burns in the order they will be flown, so each one's duration
            // reflects what the ones before it spent. Null windows throughout
            // when the craft has no stage data, which is the unloaded case.
            var deltaVs = new List<double>(live.Count);
            foreach (var node in live)
            {
                deltaVs.Add(node.DeltaV.magnitude);
            }
            var windows = BurnTiming.WindowsFor(StageBudgets(vessel, ut), deltaVs);

            var plan = new List<Sitrep.Contract.ManeuverNode>(live.Count);
            for (var i = 0; i < live.Count; i++)
            {
                var node = live[i];
                var dv = node.DeltaV;
                var window = i < windows.Count ? windows[i] : null;
                plan.Add(new Sitrep.Contract.ManeuverNode
                {
                    Id = _ids.GetOrAssign(node),
                    Ut = node.UT,
                    DvRadial = dv.x,
                    DvNormal = dv.y,
                    DvPrograde = dv.z,
                    DvTotal = dv.magnitude,
                    DvRemaining = RemainingOf(i, node, vessel.orbit),
                    // Stock's own node basis, stated rather than assumed.
                    Frame = ManeuverFrame.RadialNormalPrograde,
                    // Absent together whenever there is no burn-duration model,
                    // never substituted from Ut. Ut is the HALF-delta-v instant,
                    // so ignition sits a lead ahead of it rather than half a
                    // duration: see BurnTiming for why those differ.
                    IgnitionUt = window == null ? (double?)null : node.UT - window.LeadToHalfSeconds,
                    CutoffUt = window == null
                        ? (double?)null
                        : node.UT - window.LeadToHalfSeconds + window.TotalSeconds,
                    // Element 0 is KSP's own post-burn conic (nextPatch), which
                    // is the planner's statement of what the burn produces, not
                    // ours. That distinction is the whole point of reading it:
                    // recomputing the post-burn orbit from the node's delta-v
                    // would compare the vessel against a two-body model we
                    // wrote, and would be wrong by construction for a planner
                    // that integrates.
                    //
                    // Empty while the solver has not produced a patch yet (a
                    // just-added node mid-tick), which ManeuverNode.Patches
                    // documents as a legitimate state rather than a malformed
                    // node.
                    Patches = KspHost.WalkPatchChain(node.nextPatch),
                });
            }

            var craft = vessel.id.ToString();
            _burnResults.Restore(craft, ut, at => CoastAt(vessel, at), plan);
            _burnResults.Note(craft, ut, at => CoastAt(vessel, at), plan);
            return plan;
        }

        /// <summary>
        /// The plan of a craft the game is not flying, as it saved it. Null when no
        /// craft can hold a plan. The game works out a burn's ignition and cutoff
        /// times, what is left to burn and the orbit after it for the craft it is
        /// flying alone, so each burn has the ones it had when the craft was last
        /// flown while they still hold, and none otherwise.
        /// </summary>
        internal IList<Sitrep.Contract.ManeuverNode>? PlanOf(Vessel vessel, double ut)
        {
            var plan = SavedPlan(vessel, StageBudgets(vessel, ut));
            if (plan != null)
            {
                _burnResults.Restore(vessel.id.ToString(), ut, at => CoastAt(vessel, at), plan);
            }
            return plan;
        }

        /* A node made from a save is a new object, so it takes the id its burn had there. */
        private void AssignIds(Vessel vessel, List<global::ManeuverNode> live)
        {
            var burns = new List<PlannedBurn>(live.Count);
            foreach (var node in live)
            {
                burns.Add(new PlannedBurn(_ids.IdOf(node), node.UT, node.DeltaV.x, node.DeltaV.y, node.DeltaV.z));
            }
            var ids = _burnIds.For(vessel.id.ToString(), burns);
            for (var i = 0; i < live.Count; i++)
            {
                _ids.GetOrAssign(live[i], ids[i]);
            }
        }

        private int FramesSinceSeen(PatchedConicSolver solver)
        {
            if (!ReferenceEquals(solver, _solver))
            {
                _solver = solver;
                _solverSeenAtFrame = Time.frameCount;
            }
            return Time.frameCount - _solverSeenAtFrame;
        }

        /// <summary>The game's own rule for whether it gives a craft a planner, which it keeps to itself on <c>Vessel</c>.</summary>
        private static bool CraftCanHoldAPlan() =>
            ScenarioUpgradeableFacilities.Instance == null
            || GameVariables.Instance.GetOrbitDisplayMode(ScenarioUpgradeableFacilities.GetFacilityLevel(SpaceCenterFacility.TrackingStation)) == GameVariables.OrbitDisplayMode.PatchedConics;

        /// <summary>
        /// What the node has left to burn, the figure stock's navball shows for
        /// the next node. Null while the solver has not yet drawn the node's
        /// post-burn patch, or when the reading is not finite.
        /// </summary>
        private static double? RemainingOf(int index, global::ManeuverNode node, Orbit? current) =>
            current == null
                ? null
                : ManeuverRemaining.Of(index, node.nextPatch != null, node.DeltaV.magnitude, () => node.GetBurnVector(current).magnitude);

        /// <summary>
        /// The plan the game saved into <c>flightPlanNode</c>, or null when no craft
        /// can hold one: that node is then empty too, and an empty plan would say the
        /// operator has planned nothing when they cannot plan.
        ///
        /// <para>A saved burn is a time and a delta-v, with no orbit after it.
        /// Its id is the one it had in flight and has again when the craft is next
        /// flown.</para>
        /// </summary>
        private List<Sitrep.Contract.ManeuverNode>? SavedPlan(Vessel vessel, List<BurnTiming.StageBudget> budgets)
        {
            var saved = vessel.flightPlanNode;
            if (saved == null || !CraftCanHoldAPlan())
            {
                return null;
            }

            var maneuvers = saved.GetNodes("MANEUVER");
            if (maneuvers == null)
            {
                return null;
            }

            var uts = new List<double>(maneuvers.Length);
            var deltaVs = new List<global::Vector3d>(maneuvers.Length);
            foreach (var node in maneuvers)
            {
                if (node == null || !node.HasValue("UT") || !node.HasValue("dV"))
                {
                    continue;
                }
                if (!double.TryParse(node.GetValue("UT"), out var ut))
                {
                    continue;
                }
                uts.Add(ut);
                deltaVs.Add(KSPUtil.ParseVector3d(node.GetValue("dV")));
            }

            var magnitudes = new List<double>(deltaVs.Count);
            foreach (var dv in deltaVs)
            {
                magnitudes.Add(dv.magnitude);
            }
            var windows = BurnTiming.WindowsFor(budgets, magnitudes);
            var burns = new List<PlannedBurn>(uts.Count);
            for (var i = 0; i < uts.Count; i++)
            {
                burns.Add(new PlannedBurn(null, uts[i], deltaVs[i].x, deltaVs[i].y, deltaVs[i].z));
            }
            var ids = _burnIds.For(vessel.id.ToString(), burns);

            var plan = new List<Sitrep.Contract.ManeuverNode>(uts.Count);
            for (var i = 0; i < uts.Count; i++)
            {
                var dv = deltaVs[i];
                var window = i < windows.Count ? windows[i] : null;
                plan.Add(new Sitrep.Contract.ManeuverNode
                {
                    Id = ids[i],
                    Ut = uts[i],
                    DvRadial = dv.x,
                    DvNormal = dv.y,
                    DvPrograde = dv.z,
                    DvTotal = dv.magnitude,
                    Frame = ManeuverFrame.RadialNormalPrograde,
                    IgnitionUt = window == null ? (double?)null : uts[i] - window.LeadToHalfSeconds,
                    CutoffUt = window == null
                        ? (double?)null
                        : uts[i] - window.LeadToHalfSeconds + window.TotalSeconds,
                    Patches = new List<OrbitPatch>(),
                });
            }

            return plan;
        }
    }
}
