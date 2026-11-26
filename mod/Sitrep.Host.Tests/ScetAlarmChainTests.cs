using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Alarms;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// Alarms chained with <see cref="ScetAlarmArmArgs.After"/>: each is judged
    /// only once the alarm it follows has fired, and a delay of
    /// <see cref="ScetAlarmArmArgs.AfterSeconds"/> is counted on the craft's
    /// clock from that fire.
    /// </summary>
    public class ScetAlarmChainTests
    {
        private sealed class FakeReader : IScetStateReader
        {
            public double? Value;

            public IDictionary<string, object?>? ReadPayload(string subject, string topic) => null;

            public ScetReading Read(string subject, string topic, string fieldPath) =>
                Value.HasValue ? ScetReading.Observed(Value.Value) : ScetReading.NotObservable;
        }

        private static ScetAlarmArmArgs Above(string id, double limit, string after = "", double afterSeconds = 0, double sustain = 0) =>
            new ScetAlarmArmArgs
            {
                Id = id,
                Name = id,
                Subject = "vessel:abc",
                After = after,
                AfterSeconds = afterSeconds,
                StopsWarp = false,
                Condition = new ScetAlarmCondition
                {
                    Kind = ScetAlarmConditionKind.Threshold,
                    Topic = "vessel.flight",
                    FieldPath = "altitudeAsl",
                    Op = ScetAlarmThresholdOp.GreaterThanOrEqual,
                    Threshold = limit,
                    SustainSeconds = sustain,
                },
            };

        private static ScetAlarmArmArgs Now(string id, string after = "", double afterSeconds = 0, bool stopsWarp = false) =>
            new ScetAlarmArmArgs
            {
                Id = id,
                Name = id,
                Subject = "vessel:abc",
                After = after,
                AfterSeconds = afterSeconds,
                StopsWarp = stopsWarp,
                Condition = new ScetAlarmCondition { Kind = ScetAlarmConditionKind.Time, Ut = 0 },
            };

        private static ScetAlarm Row(ScetAlarmRoster roster, string id) =>
            roster.Snapshot().Single(a => a.Id == id);

        [Fact]
        public void An_alarm_whose_condition_already_holds_waits_for_the_one_it_follows()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Above("launch", 1000), "main");
            roster.Arm(Above("landed", 0, after: "launch"), "main");
            var reader = new FakeReader { Value = 10 };

            var tick = roster.Evaluate(100, reader);

            Assert.Empty(tick.Fired);
            Assert.Null(Row(roster, "landed").ActiveSinceUt);
            Assert.Equal(100, Row(roster, "launch").ActiveSinceUt);
        }

        [Fact]
        public void A_follower_is_judged_on_the_tick_its_leader_fires()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Above("launch", 1000), "main");
            roster.Arm(Above("stage", 500, after: "launch"), "main");
            var reader = new FakeReader { Value = 1200 };

            var tick = roster.Evaluate(100, reader);

            Assert.Equal(new[] { "launch", "stage" }, tick.Fired.Select(f => f.Id));
            Assert.Equal(100, Row(roster, "stage").ActiveSinceUt);
        }

        [Fact]
        public void A_follower_listed_before_its_leader_is_still_active_from_the_leaders_fire()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Above("stage", 500, after: "launch"), "main");
            roster.Arm(Above("launch", 1000), "main");
            var reader = new FakeReader { Value = 1200 };

            roster.Evaluate(100, reader);
            Assert.Equal(100, Row(roster, "stage").ActiveSinceUt);

            var next = roster.Evaluate(101, reader);
            Assert.Equal(new[] { "stage" }, next.Fired.Select(f => f.Id));
        }

        [Fact]
        public void A_delay_is_counted_on_the_craft_clock_from_the_leaders_fire()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Above("launch", 1000), "main");
            roster.Arm(Now("fairing", after: "launch", afterSeconds: 30), "main");
            var reader = new FakeReader { Value = 1200 };

            roster.Evaluate(100, reader);
            Assert.Empty(roster.Evaluate(129, reader).Fired);

            var due = roster.Evaluate(130, reader);
            Assert.Equal(new[] { "fairing" }, due.Fired.Select(f => f.Id));
            Assert.Equal(130, due.Fired[0].FiredAtUt);
        }

        [Fact]
        public void The_first_alarm_is_active_from_the_first_tick_it_is_judged()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Now("first", afterSeconds: 10), "main");

            Assert.Empty(roster.Evaluate(500, new FakeReader()).Fired);
            Assert.Equal(500, Row(roster, "first").ActiveSinceUt);
            Assert.Single(roster.Evaluate(510, new FakeReader()).Fired);
        }

        [Fact]
        public void A_sustain_counts_only_from_activation()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Now("launch", afterSeconds: 20), "main");
            roster.Arm(Above("high", 1000, after: "launch", sustain: 5), "main");
            var reader = new FakeReader { Value = 2000 };

            roster.Evaluate(0, reader);
            roster.Evaluate(20, reader);
            Assert.Empty(roster.Evaluate(24, reader).Fired);
            Assert.Equal(new[] { "high" }, roster.Evaluate(25, reader).Fired.Select(f => f.Id));
        }

        [Fact]
        public void A_waiting_alarm_does_not_stop_the_warp()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Above("launch", 1000), "main");
            roster.Arm(Now("fire", after: "launch", stopsWarp: true), "main");

            var tick = roster.Evaluate(100, new FakeReader { Value = 10 });

            Assert.False(tick.StopWarp);
            Assert.Null(tick.MaxWarpRate);
        }

        [Fact]
        public void A_delay_that_stops_the_warp_slows_it_on_the_way_in()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Now("launch"), "main");
            roster.Arm(Now("fire", after: "launch", afterSeconds: 1000, stopsWarp: true), "main");

            roster.Evaluate(0, new FakeReader());
            var tick = roster.Evaluate(10, new FakeReader());

            Assert.Empty(tick.Fired);
            Assert.NotNull(tick.MaxWarpRate);
        }

        [Fact]
        public void A_follower_of_an_alarm_that_can_never_fire_can_never_fire()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Above("launch", 1000), "main");
            roster.Arm(Now("fire", after: "launch"), "main");
            roster.ObserveFlownCraft("vessel:abc");
            roster.ObserveFlownCraft("vessel:other");

            roster.Evaluate(100, new FakeReader());

            Assert.NotEqual(ScetAlarmState.Armed, Row(roster, "fire").State);
        }

        [Fact]
        public void Rearming_the_active_alarm_with_the_same_leader_keeps_its_activation()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Now("launch"), "main");
            roster.Arm(Now("fire", after: "launch", afterSeconds: 100), "main");
            roster.Evaluate(0, new FakeReader());

            roster.Arm(Now("fire", after: "launch", afterSeconds: 50), "main");

            Assert.Equal(0, Row(roster, "fire").ActiveSinceUt);
            Assert.Single(roster.Evaluate(50, new FakeReader()).Fired);
        }

        [Fact]
        public void Rearming_with_another_leader_waits_again()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Now("launch"), "main");
            roster.Arm(Above("orbit", 70_000), "main");
            roster.Arm(Now("fire", after: "launch"), "main");
            roster.Evaluate(0, new FakeReader { Value = 10 });

            roster.Arm(Now("fire", after: "orbit"), "main");

            Assert.Null(Row(roster, "fire").ActiveSinceUt);
        }

        [Fact]
        public void An_alarm_cannot_follow_itself()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Now("loop", after: "loop"), "main");

            Assert.Single(roster.Evaluate(0, new FakeReader()).Fired);
        }

        private sealed class FlagReader : IScetStateReader
        {
            public bool? Lit;

            public IDictionary<string, object?>? ReadPayload(string subject, string topic) => null;

            public ScetReading Read(string subject, string topic, string fieldPath) =>
                Lit.HasValue ? ScetReading.Flag(Lit.Value) : ScetReading.NotObservable;
        }

        private static ScetAlarmArmArgs Sunlit(string id, ScetAlarmThresholdOp op, double value) =>
            new ScetAlarmArmArgs
            {
                Id = id,
                Subject = "vessel:abc",
                StopsWarp = false,
                Condition = new ScetAlarmCondition
                {
                    Kind = ScetAlarmConditionKind.Threshold,
                    Topic = "vessel.light",
                    FieldPath = "sunlit",
                    Op = op,
                    Threshold = value,
                },
            };

        [Fact]
        public void A_flag_is_judged_for_equality_and_never_by_size_or_while_unknown()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Sunlit("lit", ScetAlarmThresholdOp.Equal, 1), "main");
            roster.Arm(Sunlit("half", ScetAlarmThresholdOp.GreaterThan, 0.5), "main");
            var reader = new FlagReader();

            Assert.Empty(roster.Evaluate(0, reader).Fired);
            reader.Lit = false;
            Assert.Empty(roster.Evaluate(1, reader).Fired);
            reader.Lit = true;
            Assert.Equal(new[] { "lit" }, roster.Evaluate(2, reader).Fired.Select(f => f.Id));
            Assert.Equal(ScetAlarmState.Armed, Row(roster, "half").State);
        }

        [Fact]
        public void The_chain_is_published_on_the_roster()
        {
            var roster = new ScetAlarmRoster();
            roster.Arm(Now("fire", after: "launch", afterSeconds: 12), "main");

            var row = Row(roster, "fire");
            Assert.Equal("launch", row.After);
            Assert.Equal(12, row.AfterSeconds);
            Assert.Null(row.ActiveSinceUt);
        }
    }
}
