using System.Collections.Generic;
using Sitrep.Host.Maneuver;

namespace Gonogo.KSP
{
    /// <summary>
    /// The raw <c>deltaV</c> group for a finished stock simulation: its stages that produce ΔV
    /// and the whole-craft totals. Shared by the active vessel and the craft on the editor floor.
    /// </summary>
    internal static class StageFigureRows
    {
        public static Dictionary<string, object?> Group(VesselDeltaV dv) =>
            Group(dv.OperatingStageInfo, dv.TotalDeltaVVac, dv.TotalDeltaVASL, dv.TotalDeltaVActual, dv.TotalBurnTime);

        public static Dictionary<string, object?> Group(
            List<DeltaVStageInfo>? stages, double totalDvVac, double totalDvAsl, double totalDvActual, double totalBurnTime)
        {
            var stageList = new List<object?>();
            var found = new Figures(0, 0, 0);
            var burnTimeOver = 0.0;
            var anyUnknown = false;
            var awaitingSimulation = false;
            if (stages != null)
            {
                foreach (var s in stages)
                {
                    if (s == null)
                    {
                        continue;
                    }

                    var row = new Dictionary<string, object?>
                    {
                        ["stage"] = s.stage,
                        ["dvVac"] = (double)s.deltaVinVac,
                        ["dvAsl"] = (double)s.deltaVatASL,
                        ["dvActual"] = (double)s.deltaVActual,
                        ["burnTime"] = s.stageBurnTime,
                        ["twrVac"] = (double)s.TWRVac,
                        ["twrAsl"] = (double)s.TWRASL,
                        ["twrActual"] = (double)s.TWRActual,
                        ["thrustVac"] = (double)s.thrustVac,
                        ["thrustAsl"] = (double)s.thrustASL,
                        ["thrustActual"] = (double)s.thrustActual,
                        ["startMass"] = (double)s.startMass,
                        ["endMass"] = (double)s.endMass,
                        ["dryMass"] = (double)s.dryMass,
                        ["fuelMass"] = (double)s.fuelMass,
                        ["resources"] = StageResources.Build(s),
                        ["thrustBuildUp"] = StageThrustBuildUp(s, stages),
                    };

                    if (Corrected(s) is StageFigures figures)
                    {
                        row["dvVac"] = figures.Vac;
                        row["dvAsl"] = figures.Asl;
                        row["dvActual"] = figures.Actual;
                        row["endMass"] = figures.EndMass;
                        row["burnTime"] = figures.BurnTime;
                        burnTimeOver += s.stageBurnTime - (figures.BurnTime ?? s.stageBurnTime);
                        awaitingSimulation |= figures.BurnTime == null;
                        found = new Figures(found.Vac + (figures.Vac ?? 0), found.Asl + (figures.Asl ?? 0), found.Actual + (figures.Actual ?? 0));
                        anyUnknown |= figures.EndMass == null;
                    }

                    stageList.Add(row);
                }
            }

            // A total is what could be worked out; with nothing worked out and a stage unknown, it is not zero.
            // A stage waiting on a new simulation has no part to leave out, so there is no total then
            double? Total(double stock, double added)
            {
                var total = stock + added;
                return awaitingSimulation || anyUnknown && total <= 0 ? (double?)null : total;
            }

            return new Dictionary<string, object?>
            {
                ["stages"] = stageList,
                ["summary"] = new Dictionary<string, object?>
                {
                    ["stageCount"] = stageList.Count,
                    ["totalDvVac"] = Total(totalDvVac, found.Vac),
                    ["totalDvAsl"] = Total(totalDvAsl, found.Asl),
                    ["totalDvActual"] = Total(totalDvActual, found.Actual),
                    ["totalBurnTime"] = awaitingSimulation ? (double?)null : totalBurnTime - burnTimeOver,
                },
            };
        }

        /// <summary>
        /// What a burn has to work with in each stage of a group made here, up to the first stage
        /// that is not known: a burn that reaches that one has no time to give, and must not be
        /// timed on the stage after it.
        /// </summary>
        public static List<BurnTiming.StageBudget> Budgets(IDictionary<string, object?> group)
        {
            var budgets = new List<BurnTiming.StageBudget>();
            if (!group.TryGetValue("stages", out var raw) || !(raw is IEnumerable<object?> stages))
            {
                return budgets;
            }
            foreach (var item in stages)
            {
                if (!(item is IDictionary<string, object?> stage))
                {
                    continue;
                }
                if (!(Figure(stage, "dvVac") is double deltaV)
                    || !(Figure(stage, "burnTime") is double burnTime)
                    || !(Figure(stage, "startMass") is double startMass)
                    || !(Figure(stage, "endMass") is double endMass))
                {
                    break;
                }
                budgets.Add(new BurnTiming.StageBudget
                {
                    DeltaV = deltaV,
                    BurnTime = burnTime,
                    StartMass = startMass,
                    EndMass = endMass,
                });
            }
            return budgets;
        }

        /// <summary>
        /// What a burn has to work with in each stage of a finished simulation, with the figures
        /// and the stopping rule of <see cref="Budgets(IDictionary{string, object})"/>.
        /// </summary>
        public static List<BurnTiming.StageBudget> Budgets(List<DeltaVStageInfo>? stages)
        {
            var budgets = new List<BurnTiming.StageBudget>();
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

                var figures = Corrected(stage) ?? new StageFigures(stage.deltaVinVac, stage.deltaVatASL, stage.deltaVActual, stage.endMass, stage.stageBurnTime);
                if (!(figures.Vac is double deltaV) || !(figures.EndMass is double endMass) || !(figures.BurnTime is double burnTime))
                {
                    break;
                }
                budgets.Add(new BurnTiming.StageBudget
                {
                    DeltaV = deltaV,
                    BurnTime = burnTime,
                    StartMass = stage.startMass,
                    EndMass = endMass,
                });
            }
            return budgets;
        }

        private static double? Figure(IDictionary<string, object?> stage, string name) =>
            stage.TryGetValue(name, out var value) ? value as double? : null;

        /*
         * The stock simulation takes a firing engine's fuel draw from ModuleEngines.requestedMassFlow.
         * An engine module that replaces the game's thrust code never
         * writes it, so the simulation runs the burn time down while drawing nothing, and reports
         * the unchanged mass as no ΔV. The game's own engine module is left exactly as reported.
         */
        private static bool NothingDrawn(DeltaVStageInfo s)
        {
            if (s.deltaVinVac != 0f || s.deltaVatASL != 0f || s.deltaVActual != 0f
                || !(s.thrustVac > 0f) || !(s.stageBurnTime > 0) || s.endMass != s.startMass
                || s.enginesActiveInStage == null)
            {
                return false;
            }

            foreach (var info in s.enginesActiveInStage)
            {
                // "is", because Unity's own null comparison asks the native object
                if (info?.engine is ModuleEngines engine && EngineMassFlow.IsReplaced(engine))
                {
                    return true;
                }
            }
            return false;
        }

        /* The figures of a stage the simulation drew nothing from, or null for one that is right as reported. */
        private static StageFigures? Corrected(DeltaVStageInfo s)
        {
            if (!NothingDrawn(s))
            {
                return null;
            }

            if (ThrustChangedSince(s))
            {
                return new StageFigures(null, null, null, null, null);
            }

            var burn = BurnWhileFiring(s);
            var endMass = s.startMass - burn?.Mass;
            return new StageFigures(
                DeltaV(s.startMass, endMass, s.ispVac, s.vectoredThrustVac, s.thrustVac),
                DeltaV(s.startMass, endMass, s.ispASL, s.vectoredThrustASL, s.thrustASL),
                DeltaV(s.startMass, endMass, s.ispActual, s.vectoredThrustActual, s.thrustActual),
                endMass,
                burn?.Time ?? s.stageBurnTime);
        }

        /*
         * The simulation runs behind the engines, and the correction below reads the thrust limiter
         * off the engine as it is now. Against figures simulated at another limiter that mixes two
         * moments, so the engine's thrust has to be the one the simulation was run with.
         */
        private static bool ThrustChangedSince(DeltaVStageInfo s)
        {
            foreach (var info in s.enginesActiveInStage)
            {
                if (info?.engine is ModuleEngines engine && EngineMassFlow.IsReplaced(engine)
                    && System.Math.Abs(engine.MaxThrustOutputVac() - info.thrustVac) > info.thrustVac * 0.005f)
                {
                    return true;
                }
            }
            return false;
        }

        /*
         * The mass a firing stage will burn, in tonnes, and the time that takes it. The simulation
         * divides the stage's fuel by the engines' flow, and takes the thrust limiter off a thrust
         * that is already limited, so the mass comes from its flow and its time, and the true time
         * from the mass and the flow of the thrust as it is. Null when no engine of the stage is
         * firing, where the burn time is one simulation step and says nothing, or when the answer
         * is more than the stage holds.
         */
        private static (double Mass, double Time)? BurnWhileFiring(DeltaVStageInfo s)
        {
            var flow = 0.0;
            var timedFlow = 0.0;
            var firing = false;
            foreach (var info in s.enginesActiveInStage)
            {
                if (!(info?.engine is ModuleEngines engine) || !(info.ispActual > 0))
                {
                    continue;
                }

                firing |= engine.EngineIgnited && engine.finalThrust > 0f && !(engine.requestedMassFlow > 0f);
                var drawn = info.thrustActual / (info.ispActual * EngineMassFlow.StandardGravity);
                flow += drawn;
                timedFlow += drawn * (engine.thrustPercentage * 0.01);
            }

            var burnt = timedFlow * s.stageBurnTime;
            return firing && burnt > 0 && burnt <= s.fuelMass * 1.001 && burnt < s.startMass
                ? (burnt, s.stageBurnTime * (timedFlow / flow))
                : ((double, double)?)null;
        }

        /* The game's own sum: the rocket equation, shortened by how far the engines point apart. */
        private static double? DeltaV(double startMass, double? endMass, double isp, double vectoredThrust, double thrust) =>
            endMass is double end && isp > 0 && thrust > 0 && vectoredThrust > 0
                ? System.Math.Log(startMass / end) * isp * EngineMassFlow.StandardGravity * (vectoredThrust / thrust)
                : (double?)null;

        /// <summary>
        /// How the thrust of the engines <paramref name="stage"/> lights builds. An engine that
        /// also burns in the stage flown just before it is already at thrust and is left out.
        /// </summary>
        private static List<object?>? StageThrustBuildUp(DeltaVStageInfo stage, List<DeltaVStageInfo> stages)
        {
            if (stage.enginesActiveInStage == null)
            {
                return null;
            }

            DeltaVStageInfo? before = null;
            foreach (var other in stages)
            {
                if (other != null && other.stage > stage.stage && (before == null || other.stage < before.stage))
                {
                    before = other;
                }
            }

            var total = 0.0;
            var lights = new List<KeyValuePair<object, double>>();
            foreach (var info in stage.enginesActiveInStage)
            {
                if (info?.engine == null)
                {
                    continue;
                }

                total += info.thrustVac;
                if (before?.enginesActiveInStage?.Exists(e => e?.engine == info.engine) != true)
                {
                    lights.Add(new KeyValuePair<object, double>(info.engine, info.thrustVac));
                }
            }

            return EngineThrottleResponses.Rows(lights, total);
        }

        /* One stage's figures, each null where it is not known. With only the mass unknown, the burn time is the simulation's own. */
        private readonly struct StageFigures
        {
            public StageFigures(double? vac, double? asl, double? actual, double? endMass, double? burnTime)
            {
                Vac = vac;
                Asl = asl;
                Actual = actual;
                EndMass = endMass;
                BurnTime = burnTime;
            }

            public double? Vac { get; }
            public double? Asl { get; }
            public double? Actual { get; }
            public double? EndMass { get; }
            public double? BurnTime { get; }
        }

        private readonly struct Figures
        {
            public Figures(double vac, double asl, double actual)
            {
                Vac = vac;
                Asl = asl;
                Actual = actual;
            }

            public double Vac { get; }
            public double Asl { get; }
            public double Actual { get; }
        }
    }
}
