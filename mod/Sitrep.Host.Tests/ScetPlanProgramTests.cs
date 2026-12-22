using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Alarms;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// A plan as the craft holds it: an upload replaces the program whole, and
    /// the craft keeps what it has already done.
    /// </summary>
    public class ScetPlanProgramTests
    {
        private const string Craft = "vessel:abc";

        private sealed class FakeReader : IScetStateReader
        {
            public double? Value;

            public IDictionary<string, object?>? ReadPayload(string subject, string topic) => null;

            public ScetReading Read(string subject, string topic, string fieldPath) =>
                Value.HasValue ? ScetReading.Observed(Value.Value) : ScetReading.NotObservable;
        }

        private static PlanUploadStep Above(string id, double limit, int group = 0) => new PlanUploadStep
        {
            Id = id,
            Name = id,
            Condition = new ScetAlarmCondition
            {
                Kind = ScetAlarmConditionKind.Threshold,
                Topic = "vessel.flight",
                FieldPath = "altitudeAsl",
                Op = ScetAlarmThresholdOp.GreaterThanOrEqual,
                Threshold = limit,
            },
            OnFire = group == 0
                ? new List<ScetAlarmAction>()
                : new List<ScetAlarmAction> { new ScetAlarmAction { Kind = ScetAlarmActionKind.ActionGroup, Group = group } },
            StopsWarp = group != 0,
        };

        private static PlanUploadStep Delay(string id, double seconds, int group = 0)
        {
            var step = Above(id, 0, group);
            step.Condition = new ScetAlarmCondition { Kind = ScetAlarmConditionKind.Time, Ut = 0 };
            step.AfterSeconds = seconds;
            return step;
        }

        private static PlanUploadArgs Upload(int revision, params PlanUploadStep[] steps) => new PlanUploadArgs
        {
            Vessel = Craft,
            Plan = "p",
            Revision = revision,
            Steps = steps.ToList(),
        };

        private static ScetAlarm Row(ScetAlarmRoster roster, string id) =>
            roster.Snapshot().Single(a => a.Id == id);

        [Fact]
        public void Each_step_follows_the_one_before_it_at_the_craft()
        {
            var roster = new ScetAlarmRoster();
            roster.ApplyProgram(Upload(1, Above("launch", 1000), Delay("fairing", 30, group: 2)), "main");

            var launch = Row(roster, "launch");
            var fairing = Row(roster, "fairing");
            Assert.Equal("", launch.After);
            Assert.Equal("launch", fairing.After);
            Assert.Equal(Craft, fairing.Subject);
            Assert.Equal(Craft, fairing.Vantage);
            Assert.Equal(Craft, fairing.ActsOn);
            Assert.Equal("p", fairing.Program);
            Assert.Equal(1, fairing.ProgramRevision);
            Assert.True(fairing.StopsWarp);
            Assert.False(fairing.InGameAlarmClock);
            Assert.False(launch.StopsWarp);
        }

        [Fact]
        public void A_step_that_fired_aboard_stays_fired_through_a_new_upload()
        {
            var roster = new ScetAlarmRoster();
            var reader = new FakeReader { Value = 2000 };
            roster.ApplyProgram(Upload(1, Above("launch", 1000), Above("stage", 1500, group: 1)), "main");
            Assert.Equal(2, roster.Evaluate(10, reader).Fired.Count);

            roster.ApplyProgram(Upload(2, Above("launch", 1000), Above("stage", 1800, group: 1)), "main");

            Assert.Empty(roster.Evaluate(11, reader).Fired);
            Assert.Equal(ScetAlarmState.Fired, Row(roster, "stage").State);
        }

        [Fact]
        public void The_active_step_keeps_the_instant_it_became_active()
        {
            var roster = new ScetAlarmRoster();
            var reader = new FakeReader { Value = 2000 };
            roster.ApplyProgram(Upload(1, Above("launch", 1000), Delay("fire", 100, group: 1)), "main");
            roster.Evaluate(10, reader);

            roster.ApplyProgram(Upload(2, Above("launch", 1000), Delay("fire", 50, group: 1)), "main");

            Assert.Equal(10, Row(roster, "fire").ActiveSinceUt);
            Assert.Single(roster.Evaluate(60, reader).Fired);
        }

        [Fact]
        public void A_step_the_new_plan_drops_is_removed()
        {
            var roster = new ScetAlarmRoster();
            roster.ApplyProgram(Upload(1, Above("launch", 1000), Delay("fire", 10, group: 1)), "main");

            roster.ApplyProgram(Upload(2, Above("launch", 1000)), "main");

            Assert.Equal(new[] { "launch" }, roster.Snapshot().Select(a => a.Id));
        }

        [Fact]
        public void An_empty_upload_takes_the_plan_off_the_craft_and_leaves_other_alarms()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(new ScetAlarmArmArgs
            {
                Id = "mine",
                Subject = Craft,
                Condition = new ScetAlarmCondition { Kind = ScetAlarmConditionKind.Time, Ut = 99 },
            }, "main");
            roster.ApplyProgram(Upload(1, Above("launch", 1000)), "main");

            roster.ApplyProgram(Upload(2), "main");

            Assert.Equal(new[] { "mine" }, roster.Snapshot().Select(a => a.Id));
        }

        [Fact]
        public void A_lower_revision_of_the_same_plan_is_ignored()
        {
            var roster = new ScetAlarmRoster();
            roster.ApplyProgram(Upload(3, Above("launch", 1000)), "main");

            Assert.False(roster.ApplyProgram(Upload(2, Above("other", 1)), "main"));
            Assert.Equal(new[] { "launch" }, roster.Snapshot().Select(a => a.Id));
        }

        [Fact]
        public void An_upload_older_than_another_plan_the_craft_holds_is_ignored()
        {
            var roster = new ScetAlarmRoster();
            var newer = Upload(2, Above("orbit", 70_000, group: 2));
            newer.Plan = "q";
            roster.ApplyProgram(newer, "main");

            Assert.False(roster.ApplyProgram(Upload(1, Above("launch", 1000, group: 1)), "main"));
            Assert.Equal("orbit", Assert.Single(roster.Snapshot()).Id);
        }

        [Fact]
        public void An_upload_older_than_the_one_that_took_the_plan_off_is_ignored()
        {
            var roster = new ScetAlarmRoster();
            roster.ApplyProgram(Upload(2), "main");

            Assert.False(roster.ApplyProgram(Upload(1, Above("launch", 1000, group: 1)), "main"));
            Assert.Empty(roster.Snapshot());
        }

        [Fact]
        public void A_game_loaded_since_takes_any_revision()
        {
            var roster = new ScetAlarmRoster();
            roster.ObserveGame("a/1");
            roster.ApplyProgram(Upload(5, Above("launch", 1000)), "main");
            roster.ObserveGame("a/2");

            Assert.True(roster.ApplyProgram(Upload(1, Above("launch", 1000)), "main"));
        }

        [Fact]
        public void A_step_the_client_saw_end_is_not_armed_and_the_next_is_active_from_its_end()
        {
            var roster = new ScetAlarmRoster();
            var launch = Above("launch", 1000);
            launch.EndedAtUt = 40;

            roster.ApplyProgram(Upload(1, launch, Delay("fire", 30, group: 1)), "main");

            Assert.Equal(new[] { "fire" }, roster.Snapshot().Select(a => a.Id));
            Assert.Equal(40, Row(roster, "fire").ActiveSinceUt);
            Assert.Empty(roster.Evaluate(69, new FakeReader()).Fired);
            Assert.Single(roster.Evaluate(70, new FakeReader()).Fired);
        }

        [Fact]
        public void A_step_moved_ahead_of_one_that_fired_follows_its_new_leader()
        {
            var roster = new ScetAlarmRoster();
            var reader = new FakeReader { Value = 500 };
            roster.ApplyProgram(Upload(1, Above("a", 100), Above("b", 1000), Delay("c", 5, group: 1)), "main");
            roster.Evaluate(10, reader);

            roster.ApplyProgram(Upload(2, Above("a", 100), Delay("c", 5, group: 1), Above("b", 1000)), "main");

            Assert.Equal("a", Row(roster, "c").After);
            Assert.Equal("c", Row(roster, "b").After);
            Assert.Single(roster.Evaluate(15, reader).Fired);
        }

        /// <summary>A reading of the next apoapsis: the instant until the craft passes it, then the one an orbit later.</summary>
        private sealed class NextApoapsis : IScetStateReader
        {
            public double Now;

            public IDictionary<string, object?>? ReadPayload(string subject, string topic) => null;

            public ScetReading Read(string subject, string topic, string fieldPath) =>
                ScetReading.Observed(Now <= 1000 ? 1000 : 1000 + 3000);
        }

        [Fact]
        public void A_gate_on_an_instant_slows_the_warp_so_the_instant_is_not_stepped_past_and_never_stops_it()
        {
            var roster = new ScetAlarmRoster();
            var gate = Above("ap", 0);
            gate.Condition = new ScetAlarmCondition
            {
                Kind = ScetAlarmConditionKind.TopicInstant,
                Topic = "vessel.orbit",
                FieldPath = "apoapsisUt",
            };
            roster.ApplyProgram(Upload(1, gate), "main");
            var reader = new NextApoapsis();

            var far = roster.Evaluate(0, reader);
            Assert.False(far.StopWarp);
            Assert.NotNull(far.MaxWarpRate);
            Assert.True(far.MaxWarpRate <= 1000.0 / 2.0);

            reader.Now = 1000;
            var due = roster.Evaluate(1000, reader);
            Assert.Equal(new[] { "ap" }, due.Fired.Select(f => f.Id));
            Assert.False(due.StopWarp);
        }

        [Fact]
        public void A_gate_on_a_time_slows_the_warp_toward_it_and_never_stops_it()
        {
            var roster = new ScetAlarmRoster();
            var wait = Above("w", 0);
            wait.Condition = new ScetAlarmCondition { Kind = ScetAlarmConditionKind.Time, Ut = 5000 };
            roster.ApplyProgram(Upload(1, wait), "main");

            var far = roster.Evaluate(0, new FakeReader());
            Assert.False(far.StopWarp);
            Assert.NotNull(far.MaxWarpRate);
            Assert.False(roster.Evaluate(5000, new FakeReader()).StopWarp);
        }

        [Fact]
        public void A_program_survives_a_save_as_its_alarms_do()
        {
            var roster = new ScetAlarmRoster();
            roster.ApplyProgram(Upload(4, Above("launch", 1000)), "main");

            var again = new ScetAlarmRoster();
            again.Restore(roster.Snapshot());

            Assert.False(again.ApplyProgram(Upload(3, Above("x", 1)), "main"));
        }
    }
}
