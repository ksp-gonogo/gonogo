using System.Collections.Generic;
using System.Linq;
using Gonogo.KSP.GameWindows;
using HarmonyLib;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>The game window hooks against the Unity the installed game ships.</summary>
    public class GameHookTests
    {
        /* What each argument a hook reads is called in KSP 1.12.5, which says the position is the one meant. */
        private static readonly Dictionary<string, string> Reads = new Dictionary<string, string>
        {
            ["GUI.DoWindow"] = "id clientRect func title",
            ["GUI.CallWindowDelegate"] = "id",
            ["GUI.Label"] = "content",
            ["GUILayout.DoLabel"] = "content",
            ["GUI.Box"] = "content",
            ["GUI.Button"] = "content",
            ["GUI.Toggle"] = "value content style",
            ["GUI.DoTextField"] = "content multiline",
            ["GUI.Slider"] = "value size start end",
            ["GUI.DoButtonGrid"] = "selected contents xCount",
            ["GUI.DoRepeatButton"] = "content",
            ["GUILayoutUtility.BeginLayoutGroup"] = "layoutType",
            ["GUILayoutUtility.EndLayoutGroup"] = "",
            ["GUILayout.BeginHorizontal"] = "",
        };

        [Fact]
        public void Every_hook_reads_the_argument_it_means_to_by_position()
        {
            var seen = new Dictionary<string, string>();
            foreach (var hook in ImguiCapture.HookGroups().SelectMany(g => g))
            {
                var target = hook.Target()!.GetParameters();
                var names = new SortedDictionary<int, string>();
                foreach (var patch in new[] { hook.Prefix, hook.Postfix }.Where(m => m != null))
                {
                    foreach (var p in patch!.GetParameters())
                    {
                        Assert.StartsWith("__", p.Name);
                        if (int.TryParse(p.Name!.Substring(2), out var at)) names[at] = target[at].Name!;
                    }
                }
                seen[hook.Name] = string.Join(" ", names.Values);
            }

            Assert.Equal(Reads, seen);
        }

        [Fact]
        public void Every_hook_patches_the_installed_Unity()
        {
            var warnings = new List<string>();

            var left = ImguiCapture.Patch(new Harmony("gonogo.tests.imgui"), warnings.Add);

            Assert.Empty(warnings);
            Assert.Empty(left);
        }
    }
}
