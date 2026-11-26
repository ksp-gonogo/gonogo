using System;
using System.Threading.Tasks;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The craft's own alarms on a channel no snapshot builder makes: approved
    /// from the channel registry, and read as it stands aboard now, ahead of the
    /// signal delay that holds it back from every command centre.
    /// </summary>
    public class AboardJudgeReadTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;

        [Fact]
        public void A_delayed_channel_is_approved_and_a_ground_side_or_unknown_one_is_not()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new FreezeGateTestUplink());
            engine.Start();
            try
            {
                Assert.True(engine.IsJudgeableAboard(FreezeGateTestUplink.DelayedTopic));
                Assert.False(engine.IsJudgeableAboard(FreezeGateTestUplink.TrueNowTopic));
                Assert.False(engine.IsJudgeableAboard("no.such.topic"));
                Assert.False(engine.IsJudgeableAboard(""));
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public void A_delayed_channel_is_read_as_it_stands_aboard_now_ahead_of_the_delay()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 600);
            engine.RegisterUplink(new FreezeGateTestUplink());
            engine.Start();
            try
            {
                engine.OpenStandingSubscription(FreezeGateTestUplink.DelayedTopic, "alarm-roster");
                engine.TickAndWait(
                    100.0,
                    FreezeGateTestUplink.Snapshot(100.0, connected: true, delay: 600.0, delayed: 7.0),
                    Timeout);

                Assert.Equal(7.0, Convert.ToDouble(engine.ReadTopicTrueNow(FreezeGateTestUplink.DelayedTopic, 100.0)));
                Assert.Null(engine.ReadTopicTrueNow(FreezeGateTestUplink.TrueNowTopic, 100.0));
            }
            finally
            {
                engine.Stop();
            }
        }
    }
}
