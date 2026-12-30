using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Text.Json;
using Gonogo.KSP;
using Sitrep.Host.Maneuver;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class StageFigureRowsTests
    {
        private const int Burning = 2;
        private const double Gravity = 9.80665;

        /// <summary>An engine module that is not the game's own, with its own thrust code.</summary>
        private sealed class OtherModsEngine : ModuleEngines
        {
            public override float MaxThrustOutputVac(bool useThrustLimiter = true) =>
                useThrustLimiter ? maxThrust * (thrustPercentage * 0.01f) : maxThrust;
        }

        private static T Blank<T>() => (T)RuntimeHelpers.GetUninitializedObject(typeof(T));

        // A landing burn recorded on engines like that, before ignition and during; read by the screen test too
        private static JsonElement Recording([CallerFilePath] string here = "") =>
            JsonDocument.Parse(File.ReadAllText(Path.Combine(
                Path.GetDirectoryName(here)!,
                "..", "..", "packages", "components", "src", "LandingStatus", "__fixtures__", "rig", "replaced-engine-burn.json"))).RootElement;

        private static double Number(JsonElement row, string name) => row.GetProperty(name).GetDouble();

        /* The recording carries no Isp, so it is the one the pre-ignition figure was worked out with. */
        private static double RecordedIsp()
        {
            var stage = Recording().GetProperty("beforeIgnition").GetProperty("stages")[0];
            return Number(stage, "dvVac") / Math.Log(Number(stage, "startMass") / Number(stage, "endMass")) / Gravity;
        }

        /* simulatedAt is the limiter the simulation was run with, where the engine's has moved since. */
        private static DeltaVStageInfo Stage(JsonElement row, bool firing, bool stockEngine = false, float limit = 100f, float? simulatedAt = null)
        {
            var stage = Blank<DeltaVStageInfo>();
            stage.stage = row.GetProperty("stage").GetInt32();
            stage.deltaVinVac = (float)Number(row, "dvVac");
            stage.deltaVatASL = (float)Number(row, "dvAsl");
            stage.deltaVActual = (float)Number(row, "dvActual");
            stage.stageBurnTime = Number(row, "burnTime");
            stage.thrustVac = stage.vectoredThrustVac = (float)Number(row, "thrustVac");
            stage.thrustASL = stage.vectoredThrustASL = (float)Number(row, "thrustAsl");
            stage.thrustActual = stage.vectoredThrustActual = (float)Number(row, "thrustActual");
            stage.startMass = (float)Number(row, "startMass");
            stage.endMass = (float)Number(row, "endMass");
            stage.dryMass = (float)Number(row, "dryMass");
            stage.fuelMass = (float)Number(row, "fuelMass");
            stage.ispVac = stage.ispASL = stage.ispActual = RecordedIsp();
            stage.parts = new List<DeltaVPartInfo>();
            stage.enginesActiveInStage = new List<DeltaVEngineInfo>();
            if (stage.thrustVac > 0)
            {
                var engine = stockEngine ? Blank<ModuleEngines>() : Blank<OtherModsEngine>();
                engine.EngineIgnited = firing && stage.stage == Burning;
                engine.finalThrust = engine.EngineIgnited ? stage.thrustActual : 0f;
                engine.thrustPercentage = limit;
                engine.maxThrust = stage.thrustVac * 100f / (simulatedAt ?? limit);
                var info = Blank<DeltaVEngineInfo>();
                info.engine = engine;
                info.ispActual = stage.ispActual;
                info.thrustActual = stage.thrustActual;
                info.thrustVac = stage.thrustVac;
                stage.enginesActiveInStage.Add(info);
            }
            return stage;
        }

        private static Dictionary<string, object?> Group(IEnumerable<DeltaVStageInfo> stages, double totalBurnTime = 0)
        {
            var list = stages.ToList();
            return StageFigureRows.Group(
                list,
                list.Sum(s => (double)s.deltaVinVac),
                list.Sum(s => (double)s.deltaVatASL),
                list.Sum(s => (double)s.deltaVActual),
                totalBurnTime);
        }

        private static Dictionary<string, object?> Row(Dictionary<string, object?> group, int stage) =>
            ((List<object?>)group["stages"]!).Cast<Dictionary<string, object?>>().Single(r => (int)r["stage"]! == stage);

        private static object? Total(Dictionary<string, object?> group) =>
            ((Dictionary<string, object?>)group["summary"]!)["totalDvVac"];

        [Fact]
        public void a_burning_stages_delta_v_falls_from_what_it_was_at_ignition_and_stays_above_zero()
        {
            var last = Number(Recording().GetProperty("beforeIgnition").GetProperty("stages")[0], "dvVac");
            Assert.InRange(last, 1241, 1242);

            foreach (var sample in Recording().GetProperty("burning").EnumerateArray())
            {
                var group = Group(sample.GetProperty("stages").EnumerateArray().Select(r => Stage(r, firing: true)));
                var row = Row(group, Burning);
                var dv = Assert.IsType<double>(row["dvVac"]);

                Assert.True(dv > 0 && dv <= last + 0.5, $"{dv} after {last}");
                Assert.True(last - dv < 130, $"{dv} after {last}");
                Assert.Equal(dv, Assert.IsType<double>(row["dvActual"]), 3);
                Assert.Equal(dv, Assert.IsType<double>(Total(group)), 3);
                // The mass left at burnout is the same however far through the burn
                Assert.Equal(4.765, Assert.IsType<double>(row["endMass"]), 2);
                // The screen test feeds these to Landing Status as the published figures
                var published = sample.GetProperty("published");
                Assert.InRange(dv - Number(published, "dvVac"), -0.5, 0.5);
                Assert.InRange(Assert.IsType<double>(row["endMass"]) - Number(published, "endMass"), -0.001, 0.001);
                last = dv;
            }

            Assert.InRange(last, 850, 950);
        }

        private static JsonElement HalfLimited() =>
            JsonDocument.Parse(
                @"{""stage"":2,""dvVac"":0,""dvAsl"":0,""dvActual"":0,""burnTime"":118.22857666,
                   ""thrustVac"":110,""thrustAsl"":110,""thrustActual"":110,
                   ""startMass"":6.7763047,""endMass"":6.7763047,""dryMass"":4.2604394,""fuelMass"":2.5158653}").RootElement;

        /* Read in game with the thrust limiter at half: the burn time comes out twice the true one while the engine fires. */
        [Fact]
        public void a_limited_engines_burn_draws_the_mass_the_simulation_timed_it_by()
        {
            var published = Row(Group(new[] { Stage(HalfLimited(), firing: true, limit: 50f) }), Burning);

            Assert.InRange(Assert.IsType<double>(published["dvVac"]), 1137.5, 1139.5);
            Assert.Equal(4.765, Assert.IsType<double>(published["endMass"]), 2);
        }

        [Fact]
        public void a_limited_engine_burns_for_the_time_its_fuel_lasts_at_that_limit()
        {
            // The true flow at half is 34.03 kg/s, read in game; the simulation's own 118.23 s is at half of that
            var group = Group(new[] { Stage(HalfLimited(), firing: true, limit: 50f) }, totalBurnTime: 118.22857666 + 5);
            var row = Row(group, Burning);

            Assert.InRange(Assert.IsType<double>(row["burnTime"]), 59.0, 59.2);
            Assert.InRange(Assert.IsType<double>(((Dictionary<string, object?>)group["summary"]!)["totalBurnTime"]), 64.0, 64.2);
            var burnt = (double)row["startMass"]! - (double)row["endMass"]!;
            Assert.InRange(burnt / (double)row["burnTime"]!, 0.03395, 0.03411);
        }

        /* Read in game on the sample after the limiter went from full to half: the simulation is still the one run at full. */
        private static JsonElement LimiterJustMoved() =>
            JsonDocument.Parse(
                @"{""stage"":2,""dvVac"":0,""dvAsl"":0,""dvActual"":0,""burnTime"":53.695106,
                   ""thrustVac"":220,""thrustAsl"":77.5,""thrustActual"":219.95,
                   ""startMass"":6.431158,""endMass"":6.431158,""dryMass"":2.377046,""fuelMass"":4.054113}").RootElement;

        [Fact]
        public void a_stage_simulated_before_the_limiter_moved_gives_no_figures_rather_than_mixed_ones()
        {
            var stage = Stage(LimiterJustMoved(), firing: true, limit: 50f, simulatedAt: 100f);

            var group = Group(new[] { stage }, totalBurnTime: 53.695106);
            var row = Row(group, Burning);

            Assert.Null(row["dvVac"]);
            Assert.Null(row["dvAsl"]);
            Assert.Null(row["dvActual"]);
            Assert.Null(row["endMass"]);
            Assert.Null(row["burnTime"]);
            Assert.Null(Total(group));
            Assert.Null(((Dictionary<string, object?>)group["summary"]!)["totalBurnTime"]);
            Assert.Empty(StageFigureRows.Budgets(new List<DeltaVStageInfo> { stage }));
        }

        [Fact]
        public void a_burn_time_is_left_alone_where_the_engine_is_not_limited_or_is_not_firing()
        {
            var burning = Recording().GetProperty("burning")[0].GetProperty("stages")[0];
            Assert.Equal(Number(burning, "burnTime"), Row(Group(new[] { Stage(burning, firing: true) }), Burning)["burnTime"]);

            var before = Recording().GetProperty("beforeIgnition").GetProperty("stages")[0];
            Assert.Equal(Number(before, "burnTime"), Row(Group(new[] { Stage(before, firing: false, limit: 50f) }), Burning)["burnTime"]);
            Assert.Equal(Number(before, "burnTime"), Row(Group(new[] { Stage(before, firing: true, stockEngine: true, limit: 50f) }), Burning)["burnTime"]);
        }

        [Fact]
        public void a_burn_planned_while_such_an_engine_fires_is_timed_on_the_stage_firing()
        {
            var sample = Recording().GetProperty("burning")[0].GetProperty("stages");
            var stages = sample.EnumerateArray().Select(r => Stage(r, firing: true)).ToList();

            var window = Assert.Single(BurnTiming.WindowsFor(StageFigureRows.Budgets(stages), new[] { 600.0 }));

            // 6.9955 t losing 68.05 kg/s at an Isp of 329.6 s
            Assert.NotNull(window);
            Assert.InRange(window!.TotalSeconds, 17.3, 17.5);
        }

        [Fact]
        public void a_burn_is_never_timed_on_a_stage_after_one_that_is_not_known()
        {
            var stages = Recording().GetProperty("beforeIgnition").GetProperty("stages").EnumerateArray()
                .Select(r => Stage(r, firing: false)).ToList();
            var last = Stage(Recording().GetProperty("beforeIgnition").GetProperty("stages")[0], firing: false);
            last.stage = -1;
            stages.Add(last);

            var budgets = StageFigureRows.Budgets(stages);

            Assert.Equal(1241.4, Assert.Single(budgets).DeltaV, 1);
            Assert.Null(Assert.Single(BurnTiming.WindowsFor(budgets, new[] { 1500.0 })));
        }

        [Fact]
        public void a_stage_of_the_games_own_engines_gives_a_burn_what_the_game_said()
        {
            var stage = Stage(Recording().GetProperty("beforeIgnition").GetProperty("stages")[0], firing: false, stockEngine: true, limit: 50f);

            var budget = Assert.Single(StageFigureRows.Budgets(new List<DeltaVStageInfo> { stage }));

            Assert.Equal((double)stage.deltaVinVac, budget.DeltaV);
            Assert.Equal(stage.stageBurnTime, budget.BurnTime);
            Assert.Equal((double)stage.startMass, budget.StartMass);
            Assert.Equal((double)stage.endMass, budget.EndMass);
        }

        [Fact]
        public void a_stage_with_no_thrust_still_reads_no_delta_v()
        {
            var empty = Blank<DeltaVStageInfo>();
            empty.stage = 4;
            empty.stageBurnTime = 5;
            empty.startMass = empty.endMass = 26.174f;
            empty.parts = new List<DeltaVPartInfo>();
            empty.enginesActiveInStage = new List<DeltaVEngineInfo>();

            var group = Group(new[] { empty });

            Assert.Equal(0.0, Row(group, 4)["dvVac"]);
            Assert.Equal(0.0, Total(group));
        }

        [Fact]
        public void a_stage_of_the_games_own_engines_is_published_as_the_game_gave_it()
        {
            foreach (var sample in Recording().GetProperty("burning").EnumerateArray())
            {
                var stages = sample.GetProperty("stages").EnumerateArray().Select(r => Stage(r, firing: true, stockEngine: true)).ToList();
                var group = Group(stages);

                foreach (var stage in stages)
                {
                    var row = Row(group, stage.stage);
                    Assert.Equal((double)stage.deltaVinVac, row["dvVac"]);
                    Assert.Equal((double)stage.deltaVActual, row["dvActual"]);
                    Assert.Equal((double)stage.endMass, row["endMass"]);
                }
                Assert.Equal(0.0, Total(group));
            }
        }

        [Fact]
        public void a_stage_not_firing_that_drew_nothing_is_unknown_and_not_zero()
        {
            var rows = Recording().GetProperty("beforeIgnition").GetProperty("stages").EnumerateArray();
            var group = Group(rows.Select(r => Stage(r, firing: false)));

            Assert.Equal(
                (double)(float)Number(Recording().GetProperty("beforeIgnition").GetProperty("stages")[0], "dvVac"),
                Row(group, Burning)["dvVac"]);
            Assert.Null(Row(group, 1)["dvVac"]);
            Assert.Null(Row(group, 1)["endMass"]);
            Assert.Null(Row(group, 0)["dvActual"]);
            Assert.InRange(Assert.IsType<double>(Total(group)), 1241, 1242);
        }

        [Fact]
        public void a_burn_is_given_the_stages_before_the_first_unknown_one_and_none_after_it()
        {
            var rows = Recording().GetProperty("beforeIgnition").GetProperty("stages").EnumerateArray();
            var group = Group(rows.Select(r => Stage(r, firing: false)));
            Assert.Null(Row(group, 1)["dvVac"]);

            var budget = Assert.Single(StageFigureRows.Budgets(group));

            var known = Row(group, Burning);
            Assert.Equal((double)known["dvVac"]!, budget.DeltaV);
            Assert.Equal((double)known["burnTime"]!, budget.BurnTime);
            Assert.Equal((double)known["startMass"]!, budget.StartMass);
            Assert.Equal((double)known["endMass"]!, budget.EndMass);
        }

        [Fact]
        public void a_burn_time_longer_than_the_stages_fuel_gives_no_figure()
        {
            var stage = Stage(Recording().GetProperty("burning")[1].GetProperty("stages")[0], firing: true);
            stage.stageBurnTime = 100_000;

            var group = Group(new[] { stage });

            Assert.Null(Row(group, Burning)["dvVac"]);
            Assert.Null(Total(group));
        }
    }
}
