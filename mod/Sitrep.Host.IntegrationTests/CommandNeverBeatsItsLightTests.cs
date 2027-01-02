using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Sitrep.Propagation.Contacts;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The craft draws away while the centre's plan keeps the delay it last heard.
    /// A command runs no sooner than light leaving at the press can reach the
    /// craft where it has got to, whatever the plan said.
    /// </summary>
    public class CommandNeverBeatsItsLightTests
    {
        private const double Press = 1014.7;
        private const double DelayAtPress = 13.32;
        private const double Growth = 0.4;
        private const double Believed = 8.03;
        private const double Catch = DelayAtPress / (1.0 - Growth);
        private const string Centre = ScriptedContactGame.Home;

        private static double RealDelay(double ut) => DelayAtPress + (Growth * (ut - Press));

        private static ContactPlan PlanBelievingTheLastHeardDelay()
        {
            const double horizon = 100_000.0;
            const double step = 10_000.0;
            var meters = new double[(int)(horizon / step) + 1];
            Array.Fill(meters, Believed * PairPlan.SpeedOfLight / ScriptedContactGame.LightFactor);
            PairPlan To(string craft) => new PairPlan(craft, Centre, horizon, new[] { new ContactWindow(0.0, horizon) }, 0.0, step, meters);
            return new ContactPlan(0.0, horizon, step, new List<PairPlan> { To(ScriptedContactGame.Active), To(ScriptedContactGame.Relay) }, 0, 0);
        }

        /// <summary>Seconds from the press until the command ran, or null when it had not within <paramref name="watched"/> seconds.</summary>
        private static async Task<double?> RanAfter(bool throttle, bool downAtPress, double watched)
        {
            var game = new ScriptedContactGame { ActiveSeconds = RealDelay(1000.0) };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            world.Engine.SetCentrePlans(_ => PlanBelievingTheLastHeardDelay(), () => 1);
            void Step(double ut)
            {
                game.ActiveSeconds = game.RelayFromHomeSeconds = game.RelayFromFarSeconds = RealDelay(ut);
                game.ActiveConnected = game.RelayConnected = !(downAtPress && ut >= Press && ut < Press + 3.0);
                game.ActiveLinkedToHomeSeconds = RealDelay(ut);
                world.Tick(ut);
            }
            for (var ut = 1000.3; ut < Press; ut += 1.04)
            {
                Step(ut);
            }
            Step(Press);

            object args = throttle ? new Dictionary<string, object?> { ["value"] = 0.5 } : (object)"x";
            world.Engine.DispatchCommandAndWait(
                throttle ? ScriptedContactUplink.ThrottleCommand : ScriptedContactUplink.ActiveCommand, args, Centre, _ => { }, TestBudgets.Op);

            for (var after = 0.1; after < watched; after += 0.1)
            {
                Step(Press + after);
                if ((throttle ? world.Uplink.ThrottledCount : world.Uplink.ActiveHandledCount) > 0)
                {
                    return after;
                }
            }
            return null;
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task ACommandRunsWhenItsLightCatchesTheCraftUp(bool throttle)
        {
            var after = await RanAfter(throttle, downAtPress: false, watched: 60.0);

            Assert.NotNull(after);
            Assert.InRange(after!.Value, Catch - 1e-3, Catch + 0.3);
        }

        [Fact]
        public async Task ACommandSentWhileTheLinkIsDownRunsOnlyWhenACopySentAgainGetsThere()
        {
            var after = await RanAfter(throttle: false, downAtPress: true, watched: 200.0);

            Assert.NotNull(after);
            // The centre learns nothing came back at twice the delay it believed, and the craft is further off by then.
            var resentAfter = 2 * Believed;
            Assert.True(after!.Value >= resentAfter + (RealDelay(Press + resentAfter) / (1.0 - Growth)) - 1e-3, $"it ran {after.Value:0.00} s after the press");
        }

        [Fact]
        public async Task AThrottleSentWhileTheLinkIsDownNeverArrives()
        {
            Assert.Null(await RanAfter(throttle: true, downAtPress: true, watched: 60.0));
        }
    }
}
