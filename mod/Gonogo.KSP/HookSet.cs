using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using HarmonyLib;

namespace Gonogo.KSP
{
    /// <summary>How much of the window mirror is lost when a hook is left out.</summary>
    internal enum HookReach
    {
        /// <summary>Part of what a mirrored window shows.</summary>
        Control,

        /// <summary>Every immediate-mode window, which is what mods draw.</summary>
        ModWindows,

        /// <summary>One of the two ways a part menu button opens a window.</summary>
        SomeOpeners,
    }

    /// <summary>One patch on a method of the game or of Unity.</summary>
    internal sealed class Hook
    {
        public Hook(string name, string loses, Func<MethodBase?> target, MethodInfo? prefix = null, MethodInfo? postfix = null, HookReach reach = HookReach.Control, string area = "")
        {
            Name = name;
            Loses = loses;
            Reach = reach;
            Area = area;
            Target = target;
            Prefix = prefix;
            Postfix = postfix;
        }

        /// <summary>The patched method, as a log line and a health fact name it.</summary>
        public string Name { get; }

        /// <summary>What an operator goes without when this hook is left out.</summary>
        public string Loses { get; }

        public HookReach Reach { get; }


        /// <summary>What the operator calls the part of the windows this hook serves.</summary>

        public string Area { get; }

        public Func<MethodBase?> Target { get; }

        public MethodInfo? Prefix { get; }

        public MethodInfo? Postfix { get; }
    }

    /// <summary>
    /// Applies hooks that only work together, so that a game whose methods differ
    /// loses those hooks and nothing else.
    ///
    /// <para>A patch argument named <c>__0</c>, <c>__1</c> and so on binds by
    /// position, which holds when Unity renames a parameter. Harmony does not
    /// check that the type at that position is the one the patch declares, and a
    /// mismatch corrupts the call at run time, so it is checked here.</para>
    /// </summary>
    internal static class HookSet
    {
        /// <returns>Nothing when every hook applied, otherwise all of them, none left in place.</returns>
        public static IReadOnlyList<Hook> Apply(Harmony harmony, Action<string> warn, params Hook[] together)
        {
            var applied = new List<(MethodBase Target, MethodInfo Patch)>();
            var at = together[0];
            try
            {
                var targets = new List<MethodBase>();
                foreach (var hook in together)
                {
                    at = hook;
                    var target = hook.Target() ?? throw new MissingMethodException("it was not found");
                    var misfit = Misfit(target, hook.Prefix) ?? Misfit(target, hook.Postfix);
                    if (misfit != null) throw new MissingMethodException(misfit);
                    targets.Add(target);
                }

                for (var i = 0; i < together.Length; i++)
                {
                    at = together[i];
                    var prefix = at.Prefix;
                    var postfix = at.Postfix;
                    harmony.Patch(targets[i], prefix == null ? null : new HarmonyMethod(prefix), postfix == null ? null : new HarmonyMethod(postfix));
                    if (prefix != null) applied.Add((targets[i], prefix));
                    if (postfix != null) applied.Add((targets[i], postfix));
                }
                return Array.Empty<Hook>();
            }
            catch (Exception ex)
            {
                foreach (var (target, patch) in applied) harmony.Unpatch(target, patch);
                var why = (at.Name + ": " + ex.Message).Replace('\r', ' ').Replace('\n', ' ');
                warn("left out " + string.Join(" and ", together.Select(h => h.Name)) + ", so " + together[0].Loses + " (" + why + ")");
                return together;
            }
        }

        private static string? Misfit(MethodBase target, MethodInfo? patch)
        {
            if (patch == null) return null;
            var parameters = target.GetParameters();
            foreach (var wanted in patch.GetParameters())
            {
                var name = wanted.Name ?? "";
                if (name == "__result")
                {
                    var returns = target is MethodInfo method ? method.ReturnType : typeof(void);
                    if (!Fits(returns, wanted.ParameterType)) return "it returns " + returns.Name + ", not " + Plain(wanted.ParameterType).Name;
                    continue;
                }
                if (name.StartsWith("__", StringComparison.Ordinal) && int.TryParse(name.Substring(2), out var at))
                {
                    if (at >= parameters.Length) return "it takes " + parameters.Length + " arguments";
                    if (!Fits(parameters[at].ParameterType, wanted.ParameterType))
                        return "argument " + at + " is " + parameters[at].ParameterType.Name + ", not " + Plain(wanted.ParameterType).Name;
                }
            }
            return null;
        }

        private static Type Plain(Type type) => type.IsByRef ? type.GetElementType()! : type;

        /* A by-reference or value argument has to be the same type; a reference one only has to be assignable. */
        private static bool Fits(Type given, Type wanted)
        {
            var from = Plain(given);
            var to = Plain(wanted);
            if (from == to) return true;
            return !wanted.IsByRef && !from.IsValueType && to.IsAssignableFrom(from);
        }
    }
}
