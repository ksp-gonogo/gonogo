using System.Runtime.CompilerServices;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class EngineMassFlowTests
    {
        /// <summary>An engine module that is not the game's own: its thrust code never writes requestedMassFlow.</summary>
        private sealed class OtherModsEngine : ModuleEngines
        {
        }

        private static T Engine<T>(float thrust, float isp, float requested = 0f, float met = 100f)
            where T : ModuleEngines
        {
            var engine = (T)RuntimeHelpers.GetUninitializedObject(typeof(T));
            engine.finalThrust = thrust;
            engine.realIsp = isp;
            engine.requestedMassFlow = requested;
            engine.propellantReqMet = met;
            return engine;
        }

        [Fact]
        public void an_engine_with_its_own_thrust_code_draws_what_its_thrust_and_isp_say()
        {
            // The recorded burn: 220 kN, and a craft losing 68.05 kg/s
            var flow = EngineMassFlow.Of(Engine<OtherModsEngine>(220f, 329.6586f), 1, 1);

            Assert.InRange(Assert.IsType<double>(flow), 0.06803, 0.06807);
        }

        [Fact]
        public void the_crafts_own_multipliers_are_taken_off_the_thrust_and_put_on_the_draw()
        {
            var plain = EngineMassFlow.Of(Engine<OtherModsEngine>(220f, 330f), 1, 1);
            var changed = EngineMassFlow.Of(Engine<OtherModsEngine>(440f, 330f), 0.5, 2);

            Assert.True(plain > 0);
            Assert.Equal(plain!.Value * 0.5, changed!.Value, 9);
        }

        [Fact]
        public void an_engine_giving_thrust_with_no_isp_to_work_from_is_unknown_and_not_zero()
        {
            Assert.Null(EngineMassFlow.Of(Engine<OtherModsEngine>(220f, 0f), 1, 1));
        }

        [Fact]
        public void an_engine_giving_no_thrust_draws_nothing()
        {
            Assert.Equal(0.0, EngineMassFlow.Of(Engine<OtherModsEngine>(0f, 0f), 1, 1));
            Assert.Equal(0.0, EngineMassFlow.Of(Engine<ModuleEngines>(0f, 0f), 1, 1));
        }

        [Fact]
        public void the_games_own_engine_draws_its_request_as_far_as_the_tanks_met_it()
        {
            var flow = EngineMassFlow.Of(Engine<ModuleEngines>(215f, 320f, requested: 0.07f, met: 50f), 0.5, 1);

            Assert.Equal(0.07 * 0.5 * 0.5, flow!.Value, 6);
        }

        [Fact]
        public void another_mods_engine_that_does_state_its_request_is_taken_at_its_word()
        {
            var flow = EngineMassFlow.Of(Engine<OtherModsEngine>(215f, 320f, requested: 0.07f), 1, 1);

            Assert.Equal(0.07, flow!.Value, 6);
        }
    }
}
