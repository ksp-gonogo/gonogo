using System;
using System.Collections.Generic;
using System.Linq;
using HarmonyLib;
using UnityEngine;

namespace Gonogo.KSP.GameWindows
{
    /// <summary>
    /// Records what an immediate-mode window draws by patching the Unity <c>GUI</c> calls
    /// every GUILayout control ends up in, and drives a control by returning a
    /// chosen value from that call.
    ///
    /// <para>The patches read Unity's arguments by position (<c>__0</c> and up),
    /// never by name, because Unity renames the parameters of its own methods
    /// between versions.</para>
    ///
    /// <para>A window's content runs inside <c>GUI.CallWindowDelegate</c> once per <c>GUI</c>
    /// event. Controls are recorded on the Repaint pass only. To deliver a press,
    /// one Repaint pass is turned into a MouseUp pass: the preceding Layout pass
    /// has already reset the layout cursors, so the content runs against a valid
    /// layout, no control draws, and the handler for the pressed control runs at
    /// the point in the event cycle where a real click would run it, so it can
    /// change what the next Layout pass emits without a layout mismatch.</para>
    /// </summary>
    internal static class ImguiCapture
    {
        internal sealed class Window
        {
            public int Id;
            public string Title = "";
            public string Owner = "";
            public Rect Rect;
            public int LastSeenFrame = -1;
            public bool Tracked;
            public WindowOpenedBy? OpenedBy;
            public CapturedNode? Tree;
            public float NextRecordAt;
            public readonly Queue<Press> Presses = new Queue<Press>();
        }

        private const float RecordIntervalSeconds = 0.25f;
        private const int ClosedAfterFrames = 30;

        internal static readonly Dictionary<int, Window> Windows = new Dictionary<int, Window>();

        private static Window? _recording;
        private static CapturedNode? _root;
        private static readonly Stack<CapturedNode> Groups = new Stack<CapturedNode>();
        private static Press? _drive;
        private static Window? _driveWindow;

        /// <summary>
        /// Every hook on Unity's immediate-mode interface, in sets that are applied whole or not at
        /// all. The first set is the window hooks, without which no other records
        /// anything.
        /// </summary>
        internal static IReadOnlyList<Hook[]> HookGroups()
        {
            var gui = typeof(GUI);
            var layout = typeof(GUILayout);
            var util = typeof(GUILayoutUtility);
            const string windows = "windows drawn by mods are not mirrored";
            const string labels = "text labels are missing";
            const string grouping = "controls are listed without their grouping";

            return new[]
            {
                new[]
                {
                    new Hook("GUI.DoWindow", windows,
                        () => AccessTools.Method(gui, "DoWindow",
                            new[] { typeof(int), typeof(Rect), typeof(GUI.WindowFunction), typeof(GUIContent), typeof(GUIStyle), typeof(GUISkin), typeof(bool) }),
                        prefix: Own(nameof(DoWindowPrefix)), reach: HookReach.ModWindows, area: "Mod windows"),
                    new Hook("GUI.CallWindowDelegate", windows,
                        () => AccessTools.Method(gui, "CallWindowDelegate"),
                        Own(nameof(CallWindowPrefix)), Own(nameof(CallWindowPostfix)), reach: HookReach.ModWindows, area: "Mod windows"),
                },
                /*
                 * GUI.Label is 17 IL bytes, under Mono's inline limit, so a caller compiled
                 * after inlining it never reaches this patch. GUILayout.DoLabel is the
                 * funnel for every layout label and is patched as well; it suppresses the
                 * inner GUI.Label so a label is recorded once whichever of the two runs.
                 */
                new[]
                {
                    new Hook("GUI.Label", labels,
                        () => AccessTools.Method(gui, "Label", new[] { typeof(Rect), typeof(GUIContent), typeof(GUIStyle) }),
                        prefix: Own(nameof(LabelPrefix)), area: "Labels"),
                    new Hook("GUILayout.DoLabel", labels,
                        () => AccessTools.Method(layout, "DoLabel"),
                        Own(nameof(DoLabelPrefix)), Own(nameof(DoLabelPostfix)), area: "Labels"),
                },
                new[]
                {
                    new Hook("GUI.Box", "boxed text is missing",
                        () => AccessTools.Method(gui, "Box", new[] { typeof(Rect), typeof(GUIContent), typeof(GUIStyle) }),
                        prefix: Own(nameof(BoxPrefix)), area: "Boxed text"),
                },
                new[]
                {
                    new Hook("GUI.Button", "buttons are missing",
                        () => AccessTools.Method(gui, "Button", new[] { typeof(Rect), typeof(GUIContent), typeof(GUIStyle) }),
                        postfix: Own(nameof(ButtonPostfix)), area: "Buttons"),
                },
                new[]
                {
                    new Hook("GUI.Toggle", "tick boxes are missing",
                        () => AccessTools.Method(gui, "Toggle", new[] { typeof(Rect), typeof(bool), typeof(GUIContent), typeof(GUIStyle) }),
                        postfix: Own(nameof(TogglePostfix)), area: "Tick boxes"),
                },
                new[]
                {
                    new Hook("GUI.DoTextField", "text fields are missing",
                        () => AccessTools.Method(gui, "DoTextField",
                            new[] { typeof(Rect), typeof(int), typeof(GUIContent), typeof(bool), typeof(int), typeof(GUIStyle), typeof(string), typeof(char) }),
                        postfix: Own(nameof(TextFieldPostfix)), area: "Text fields"),
                },
                new[]
                {
                    new Hook("GUI.Slider", "sliders are missing",
                        () => AccessTools.Method(gui, "Slider",
                            new[] { typeof(Rect), typeof(float), typeof(float), typeof(float), typeof(float), typeof(GUIStyle), typeof(GUIStyle), typeof(bool), typeof(int), typeof(GUIStyle) }),
                        postfix: Own(nameof(SliderPostfix)), area: "Sliders"),
                },
                new[]
                {
                    new Hook("GUI.DoButtonGrid", "button grids are missing",
                        () => AccessTools.Method(gui, "DoButtonGrid"),
                        postfix: Own(nameof(GridPostfix)), area: "Button grids"),
                },
                new[]
                {
                    new Hook("GUI.DoRepeatButton", "hold-down buttons are missing",
                        () => AccessTools.Method(gui, "DoRepeatButton"),
                        postfix: Own(nameof(ButtonPostfix)), area: "Buttons"),
                },
                new[]
                {
                    new Hook("GUILayoutUtility.BeginLayoutGroup", grouping,
                        () => AccessTools.Method(util, "BeginLayoutGroup"),
                        prefix: Own(nameof(BeginGroupPrefix)), area: "Grouping"),
                    new Hook("GUILayoutUtility.EndLayoutGroup", grouping,
                        () => AccessTools.Method(util, "EndLayoutGroup"),
                        prefix: Own(nameof(EndGroupPrefix)), area: "Grouping"),
                },
                new[]
                {
                    new Hook("GUILayout.BeginHorizontal", "controls in a row are listed one under another",
                        () => AccessTools.Method(layout, "BeginHorizontal", new[] { typeof(GUIContent), typeof(GUIStyle), typeof(GUILayoutOption[]) }),
                        postfix: Own(nameof(HorizontalPostfix)), area: "Rows"),
                },
            };
        }

        private static System.Reflection.MethodInfo Own(string patch) => AccessTools.Method(typeof(ImguiCapture), patch);

        /// <returns>The hooks that did not fit this game's Unity.</returns>
        internal static IReadOnlyList<Hook> Patch(Harmony harmony, Action<string> warn)
        {
            var groups = HookGroups();
            var leftOut = new List<Hook>(HookSet.Apply(harmony, warn, groups[0]));
            if (leftOut.Count > 0) return leftOut;
            foreach (var group in groups.Skip(1)) leftOut.AddRange(HookSet.Apply(harmony, warn, group));
            return leftOut;
        }

        private static Window Get(int id)
        {
            if (!Windows.TryGetValue(id, out var w))
            {
                w = new Window { Id = id };
                Windows[id] = w;
            }
            return w;
        }

        public static void DoWindowPrefix(int __0, Rect __1, GUI.WindowFunction __2, GUIContent __3)
        {
            var w = Get(__0);
            w.Title = __3?.text ?? "";
            w.Rect = __1;
            if (w.Owner.Length == 0)
            {
                w.Owner = OwnerName(__2);
            }
        }

        private static string OwnerName(GUI.WindowFunction func)
        {
            // GUILayout.Window wraps the caller's function; the wrapper's field holds the real one.
            var target = func.Target;
            if (target != null && target.GetType().Name == "LayoutedWindow")
            {
                var inner = Traverse.Create(target).Field("m_Func").GetValue() as GUI.WindowFunction;
                if (inner != null) func = inner;
            }
            return func.Method.DeclaringType?.FullName ?? func.Method.Name;
        }

        public static void CallWindowPrefix(int __1, out bool __state)
        {
            __state = false;
            var ev = Event.current;
            if (ev == null || ev.type != EventType.Repaint) return;

            var w = Get(__1);
            bool wasAway = w.LastSeenFrame < Time.frameCount - ClosedAfterFrames;
            w.LastSeenFrame = Time.frameCount;
            if (wasAway && !w.Tracked)
            {
                var opener = OpenerWatch.Claim();
                if (opener != null)
                {
                    w.Tracked = true;
                    w.OpenedBy = opener;
                    GonogoLog.Info("game-windows", $"imgui window {__1} '{w.Title}' ({w.Owner}) opened by {opener.Module}.{opener.Event} on part {opener.PartId}");
                }
            }
            if (!w.Tracked) return;

            if (w.Presses.Count > 0)
            {
                _drive = w.Presses.Dequeue();
                _driveWindow = w;
                ev.type = EventType.MouseUp;
                __state = true;
            }

            if (__state || Time.realtimeSinceStartup >= w.NextRecordAt)
            {
                _recording = w;
                _root = new CapturedNode { Id = "w", Kind = "group", Dir = "v" };
                Groups.Clear();
                Groups.Push(_root);
            }
        }

        public static void CallWindowPostfix(int __1, bool __state)
        {
            if (__state && Event.current != null)
            {
                Event.current.type = EventType.Repaint;
            }
            if (_recording != null && _recording.Id == __1)
            {
                if (!__state)
                {
                    _recording.Tree = _root;
                    _recording.NextRecordAt = Time.realtimeSinceStartup + RecordIntervalSeconds;
                }
                _recording = null;
                _root = null;
                Groups.Clear();
            }
            if (__state)
            {
                if (_drive != null)
                {
                    GonogoLog.Warn("game-windows", $"press for {_drive.ControlId} matched no control this pass");
                    _drive = null;
                }
                _driveWindow = null;
            }
        }

        private static CapturedNode? AddControl(string kind, string? text, bool keyByText, GUIContent? content = null)
        {
            if (_recording == null) return null;
            var parent = Groups.Peek();
            var key = keyByText ? kind + "|" + text : kind;
            var ordinal = parent.NextOrdinal(key);
            var node = new CapturedNode
            {
                Id = parent.Id + "/" + kind + ordinal + (keyByText ? ":" + (text ?? content?.image?.name) : ""),
                Kind = kind,
                Text = text,
                Enabled = GUI.enabled,
                Tooltip = string.IsNullOrEmpty(content?.tooltip) ? null : content!.tooltip,
                Image = content?.image != null ? content.image.name : null,
                Tone = ToneOf(GUI.color) ?? ToneOf(GUI.contentColor),
            };
            parent.Add(node);
            return node;
        }

        /* A window that sets GUI.color is saying something about the state of the control; the game's own skin colours are not read. */
        private static string? ToneOf(Color c)
        {
            if (c.r > 0.85f && c.g > 0.85f && c.b > 0.85f) return null;
            if (c.r > c.g * 1.4f && c.r > c.b * 1.4f) return c.g > 0.5f ? "warn" : "nogo";
            if (c.g > c.r * 1.2f && c.g > c.b * 1.2f) return "go";
            return null;
        }

        private static string? Text(GUIContent? content) =>
            content == null || string.IsNullOrEmpty(content.text) ? null : content.text;

        private static bool TakeDrive(CapturedNode? node, out Press press)
        {
            press = null!;
            if (node == null || _drive == null || _drive.ControlId != node.Id) return false;
            press = _drive;
            _drive = null;
            if (!node.Enabled) return false;
            /* A real control consumes its event, so the rest of the pass skips layout even if the press changes what the window draws. */
            Event.current.Use();
            return true;
        }

        private static bool _inDoLabel;

        public static void DoLabelPrefix(GUIContent __0)
        {
            _inDoLabel = true;
            AddLabel(__0);
        }

        private static void AddLabel(GUIContent content)
        {
            if (Text(content) != null || content?.image != null) AddControl("label", Text(content), false, content);
        }

        public static void DoLabelPostfix() => _inDoLabel = false;

        public static void LabelPrefix(GUIContent __1)
        {
            if (_inDoLabel) return;
            AddLabel(__1);
        }

        public static void BoxPrefix(GUIContent __1)
        {
            var t = Text(__1);
            if (t != null) AddControl("box", t, false);
        }

        public static void ButtonPostfix(GUIContent __1, ref bool __result)
        {
            if (Text(__1) == null && __1?.image == null) return;
            var node = AddControl("button", Text(__1), true, __1);
            if (node != null) node.Tone = node.Tone ?? ToneOf(GUI.backgroundColor);
            if (TakeDrive(node, out _)) __result = true;
        }

        public static void TogglePostfix(bool __1, GUIContent __2, GUIStyle __3, ref bool __result)
        {
            if (Text(__2) == null && __2?.image == null) return;
            var node = AddControl("toggle", Text(__2), true, __2);
            if (node == null) return;
            node.Bool = __1;
            if (__3 == GUI.skin.button || __3.name.IndexOf("button", StringComparison.OrdinalIgnoreCase) >= 0) node.Variant = "button";
            if (TakeDrive(node, out var press)) __result = press.Bool;
        }

        public static void TextFieldPostfix(GUIContent __2, bool __3)
        {
            var node = AddControl(__3 ? "textarea" : "textfield", __2.text, false);
            if (node == null) return;
            if (TakeDrive(node, out var press))
            {
                __2.text = press.Text ?? "";
                GUI.changed = true;
            }
        }

        public static void SliderPostfix(float __1, float __2, float __3, float __4, ref float __result)
        {
            if (__2 != 0f) return;
            var node = AddControl("slider", null, false);
            if (node == null) return;
            node.Num = __1;
            node.Min = Math.Min(__3, __4);
            node.Max = Math.Max(__3, __4);
            if (TakeDrive(node, out var press)) __result = (float)press.Num;
        }

        public static void GridPostfix(int __1, GUIContent[] __2, int __4, ref int __result)
        {
            var node = AddControl("grid", null, false);
            if (node == null) return;
            node.Num = __1;
            node.Columns = __4;
            node.Options = __2.Select(c => Text(c) ?? c.tooltip ?? c.image?.name ?? "").ToList();
            if (TakeDrive(node, out var press)) __result = (int)press.Num;
        }

        public static void BeginGroupPrefix(Type __2)
        {
            var node = AddControl(__2.Name.Contains("Scroll") ? "scroll" : "group", null, false);
            if (node == null) return;
            node.Dir = "v";
            Groups.Push(node);
        }

        public static void EndGroupPrefix()
        {
            if (_recording != null && Groups.Count > 1) Groups.Pop();
        }

        public static void HorizontalPostfix()
        {
            if (_recording != null && Groups.Count > 1) Groups.Peek().Dir = "h";
        }

        internal static IEnumerable<Dictionary<string, object?>> Wire()
        {
            var cutoff = Time.frameCount - ClosedAfterFrames;
            foreach (var w in Windows.Values.ToList())
            {
                if (!w.Tracked) continue;
                if (w.LastSeenFrame < cutoff)
                {
                    w.Tracked = false;
                    w.Tree = null;
                    w.OpenedBy = null;
                    continue;
                }
                if (w.Tree == null) continue;
                yield return new Dictionary<string, object?>
                {
                    ["id"] = "imgui:" + w.Id,
                    ["technology"] = "imgui",
                    ["title"] = w.Title,
                    ["openedBy"] = w.OpenedBy?.ToWire(),
                    ["root"] = w.Tree.ToWire(),
                };
            }
        }

        internal static string? Enqueue(int id, Press press)
        {
            if (!Windows.TryGetValue(id, out var w) || !w.Tracked) return PressRefusal.WindowClosed;
            var refusal = PressRefusal.For(w.Tree, press.ControlId);
            if (refusal == null) w.Presses.Enqueue(press);
            return refusal;
        }
    }
}
