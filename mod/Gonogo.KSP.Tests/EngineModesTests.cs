using System.Reflection;
using System.Runtime.CompilerServices;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class EngineModesTests
    {
        private static T Blank<T>() => (T)RuntimeHelpers.GetUninitializedObject(typeof(T));

        private static MultiModeEngine Modes(ModuleEnginesFX? primary, ModuleEnginesFX? secondary, bool runningPrimary, bool autoSwitch)
        {
            var modes = Blank<MultiModeEngine>();
            void Set(string field, object? value) =>
                typeof(MultiModeEngine).GetField(field, BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(modes, value);
            Set("primaryEngine", primary);
            Set("secondaryEngine", secondary);
            modes.runningPrimary = runningPrimary;
            modes.autoSwitch = autoSwitch;
            return modes;
        }

        [Fact]
        public void the_mode_the_engine_is_in_is_named_by_its_place_among_the_parts_engines()
        {
            var jet = Blank<ModuleEnginesFX>();
            var rocket = Blank<ModuleEnginesFX>();
            var engines = new ModuleEngines[] { rocket, Blank<ModuleEngines>(), jet };

            var breathing = EngineModesRow.Of(engines, Modes(jet, rocket, runningPrimary: true, autoSwitch: true));
            Assert.Equal(2, breathing!["selected"]);
            Assert.Equal(0, breathing["other"]);
            Assert.Equal(true, breathing["switchesItself"]);

            var closed = EngineModesRow.Of(engines, Modes(jet, rocket, runningPrimary: false, autoSwitch: false));
            Assert.Equal(0, closed!["selected"]);
            Assert.Equal(2, closed["other"]);
            Assert.Equal(false, closed["switchesItself"]);
        }

        [Fact]
        public void a_part_with_one_mode_or_with_modes_the_game_has_not_found_has_none()
        {
            var engine = Blank<ModuleEnginesFX>();
            var engines = new ModuleEngines[] { engine };

            Assert.Null(EngineModesRow.Of(engines, null));
            Assert.Null(EngineModesRow.Of(engines, Modes(engine, null, runningPrimary: true, autoSwitch: true)));
        }
    }
}
