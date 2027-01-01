using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using Gonogo.KSP.GameWindows;
using HarmonyLib;
using Sitrep.Contract;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class HookSetTests
    {
        /* Each test patches its own stand-in: a Harmony patch stays on a method for the life of the process. */
        private static class Renamed
        {
            [MethodImpl(MethodImplOptions.NoInlining)]
            public static int DoButtonGrid(object position, int selected, string[] contents, string[] controlNames, int itemsPerRow) => selected;
        }

        private static class Beside
        {
            [MethodImpl(MethodImplOptions.NoInlining)]
            public static int Call(int value) => value;
        }

        private static class Retyped
        {
            [MethodImpl(MethodImplOptions.NoInlining)]
            public static int Call(string value) => 1;
        }

        private static class Short
        {
            [MethodImpl(MethodImplOptions.NoInlining)]
            public static int Call() => 1;
        }

        private static class Paired
        {
            [MethodImpl(MethodImplOptions.NoInlining)]
            public static int Call(int value) => value;
        }

        private static (int Selected, string[]? Contents, int PerRow) _seen;

        private static void ReadGrid(int __1, string[] __2, int __4, ref int __result)
        {
            _seen = (__1, __2, __4);
            __result = 99;
        }

        private static void AddOne(int __0, ref int __result) => __result = __0 + 1;

        private static MethodInfo Own(string name) =>
            typeof(HookSetTests).GetMethod(name, BindingFlags.NonPublic | BindingFlags.Static)!;

        private static Hook Postfix(string name, Type type, string method, string patch = nameof(AddOne)) =>
            new Hook(name, "a control is missing", () => AccessTools.Method(type, method), postfix: Own(patch));

        private static IReadOnlyList<Hook> Apply(List<string> warnings, params Hook[] together) =>
            HookSet.Apply(new Harmony("gonogo.tests"), warnings.Add, together);

        [Fact]
        public void A_renamed_parameter_still_patches_and_reads_the_right_values()
        {
            var warnings = new List<string>();

            var left = Apply(warnings, Postfix("Grid", typeof(Renamed), "DoButtonGrid", nameof(ReadGrid)));
            var answer = Renamed.DoButtonGrid(new object(), 2, new[] { "a", "b" }, new string[0], 3);

            Assert.Empty(left);
            Assert.Empty(warnings);
            Assert.Equal(99, answer);
            Assert.Equal(2, _seen.Selected);
            Assert.Equal(new[] { "a", "b" }, _seen.Contents);
            Assert.Equal(3, _seen.PerRow);
        }

        [Fact]
        public void A_missing_method_leaves_the_rest_patched()
        {
            var warnings = new List<string>();

            var left = Apply(warnings, Postfix("GUI.Gone", typeof(Beside), "Gone"));
            var applied = Apply(warnings, Postfix("GUI.Call", typeof(Beside), "Call"));

            Assert.Equal("GUI.Gone", Assert.Single(left).Name);
            Assert.Empty(applied);
            Assert.Equal(6, Beside.Call(5));
            Assert.Contains("GUI.Gone", Assert.Single(warnings));
        }

        [Theory]
        [InlineData(typeof(Retyped))]
        [InlineData(typeof(Short))]
        public void A_method_whose_arguments_do_not_fit_is_left_alone(Type type)
        {
            var warnings = new List<string>();

            var left = Apply(warnings, Postfix("GUI.Call", type, "Call"));

            Assert.Single(left);
            Assert.DoesNotContain('\n', Assert.Single(warnings));
            Assert.Null(Harmony.GetPatchInfo(AccessTools.Method(type, "Call")));
        }

        [Fact]
        public void A_lookup_that_throws_is_left_out_like_a_missing_method()
        {
            var warnings = new List<string>();
            var hook = new Hook("GUI.Two", "a control is missing", () => throw new AmbiguousMatchException("two\nmatches"), postfix: Own(nameof(AddOne)));

            Assert.Single(Apply(warnings, hook));
            Assert.DoesNotContain('\n', Assert.Single(warnings));
        }

        [Fact]
        public void Hooks_that_belong_together_are_applied_both_or_neither()
        {
            var warnings = new List<string>();

            var left = Apply(warnings, Postfix("GUI.First", typeof(Paired), "Call"), Postfix("GUI.Second", typeof(Paired), "Gone"));

            Assert.Equal(new[] { "GUI.First", "GUI.Second" }, left.Select(h => h.Name));
            Assert.Equal(5, Paired.Call(5));
            var line = Assert.Single(warnings);
            Assert.Contains("GUI.First", line);
            Assert.Contains("GUI.Second", line);
        }

        private static Hook Lost(HookReach reach, string name) => new Hook(name, name + " lost", () => null, reach: reach, area: name + " area");

        [Fact]
        public void Nothing_left_out_is_healthy() =>
            Assert.Equal(UplinkHealthState.Healthy, GameWindowHealth.Of(new Hook[0]).State);

        [Fact]
        public void The_facts_are_plain_areas_listed_once_each()
        {
            Hook In(string name, string area) => new Hook(name, "lost", () => null, area: area);

            var facts = GameWindowHealth.Of(new[] { In("GUI.Label", "Labels"), In("GUILayout.DoLabel", "Labels"), In("GUI.Button", "Buttons") }).Facts;

            Assert.Equal(new[] { "Labels", "Buttons" }, facts.Select(f => f.Label));
            Assert.All(facts, f => Assert.Equal("Not mirrored", f.Value));
        }

        [Theory]
        [InlineData("Mirrored game windows may be incomplete on this version of the game", new[] { HookReach.Control })]
        [InlineData("Some game windows cannot be mirrored on this version of the game", new[] { HookReach.ModWindows })]
        [InlineData("Some game windows cannot be mirrored on this version of the game", new[] { HookReach.SomeOpeners })]
        [InlineData("Game windows cannot be mirrored on this version of the game", new[] { HookReach.SomeOpeners, HookReach.SomeOpeners })]
        internal void A_hook_left_out_is_degraded_in_one_sentence(string summary, HookReach[] reaches)
        {
            var health = GameWindowHealth.Of(reaches.Select((r, i) => Lost(r, "hook" + i)).ToList());

            Assert.Equal(UplinkHealthState.Degraded, health.State);
            Assert.Equal(summary, health.Detail);
            Assert.Equal(reaches.Length, health.Facts.Count);
        }
    }
}
