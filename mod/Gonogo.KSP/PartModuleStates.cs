using System;
using System.Collections.Generic;
using System.Globalization;

namespace Gonogo.KSP
{
    /// <summary>
    /// The <c>moduleStates</c> rows of a part and the words they use, for a loaded
    /// part from its live modules and for an unloaded one from each module's saved
    /// values. A module that saved no state it can be read from has no row.
    /// </summary>
    internal static class PartModuleStates
    {
        public static Dictionary<string, object?> Row(string type, string state, bool? tracking = null, bool? flameout = null)
        {
            return new Dictionary<string, object?>
            {
                ["type"] = type,
                ["state"] = state,
                ["tracking"] = tracking,
                ["flameout"] = flameout,
            };
        }

        public static string Deploy(ModuleDeployablePart.DeployState state)
        {
            switch (state)
            {
                case ModuleDeployablePart.DeployState.EXTENDED:
                    return "extended";
                case ModuleDeployablePart.DeployState.RETRACTED:
                    return "retracted";
                case ModuleDeployablePart.DeployState.EXTENDING:
                    return "deploying";
                case ModuleDeployablePart.DeployState.RETRACTING:
                    return "retracting";
                default:
                    // BROKEN (and any future enum value): "unknown" is the
                    // documented fallback; this vocabulary bucket has no
                    // "broken" state (only the parachute bucket does).
                    return "unknown";
            }
        }

        public static string Parachute(ModuleParachute.deploymentStates state)
        {
            switch (state)
            {
                case ModuleParachute.deploymentStates.STOWED:
                    return "stowed";
                case ModuleParachute.deploymentStates.ACTIVE:
                    return "armed";
                case ModuleParachute.deploymentStates.SEMIDEPLOYED:
                case ModuleParachute.deploymentStates.DEPLOYED:
                    return "extended";
                case ModuleParachute.deploymentStates.CUT:
                    return "broken";
                default:
                    return "unknown";
            }
        }

        /// <summary>
        /// <c>ModuleWheelDeployment.stateString</c> is a free-form FSM state
        /// name (<c>"Deployed"</c>/<c>"Retracted"</c>/<c>"Deploying"</c>/
        /// <c>"Retracting"</c>/<c>"Broken"</c> per the wheel FSM's own state
        /// setup) rather than a typed enum: decompile confirms the field
        /// but not an enum, so this matches by substring rather than an
        /// exhaustive switch. Order matters: "Deploying"/"Retracting" must
        /// be checked before their "-ed" counterparts since one contains a
        /// prefix of the other's word stem.
        /// </summary>
        public static string LandingGear(string? stateString)
        {
            var value = stateString ?? "";
            if (value.Length == 0)
            {
                return "unknown";
            }

            if (value.IndexOf("Deploying", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                return "deploying";
            }
            if (value.IndexOf("Retracting", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                return "retracting";
            }
            if (value.IndexOf("Retracted", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                return "retracted";
            }
            if (value.IndexOf("Deployed", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                return "extended";
            }

            return "unknown";
        }

        /// <summary>
        /// A cargo bay's doors, <paramref name="position"/> being how far their
        /// animation has run and <paramref name="closed"/> where in it they are shut.
        /// <paramref name="towardsStart"/> is which way a moving animation was last
        /// sent, or null for a module that does not say.
        /// </summary>
        public static string CargoBay(bool moving, bool? towardsStart, float position, float closed)
        {
            if (moving)
            {
                return towardsStart == null ? "unknown" : towardsStart == (closed < 0.5f) ? "retracting" : "deploying";
            }
            if (Math.Abs(position - closed) < 0.01f)
            {
                return "retracted";
            }
            return Math.Abs(position - (1f - closed)) < 0.01f ? "extended" : "unknown";
        }

        /// <summary>A saved panel, radiator or antenna. <paramref name="turnsToSun"/> is whether the part is built to follow the sun, or null for one that has nothing to follow it with.</summary>
        public static Dictionary<string, object?>? SavedDeployable(string type, ConfigNode? saved, bool? turnsToSun) =>
            Enum.TryParse<ModuleDeployablePart.DeployState>(saved?.GetValue("deployState"), out var state)
                ? Row(type, Deploy(state), tracking: turnsToSun == null ? (bool?)null : turnsToSun.Value && state == ModuleDeployablePart.DeployState.EXTENDED)
                : null;

        public static Dictionary<string, object?>? SavedEngine(ConfigNode? saved) =>
            Flag(saved, "EngineIgnited") is { } ignited
                ? Row("engine", ignited ? "active" : "inactive", flameout: Flag(saved, "flameout") == true ? true : (bool?)null)
                : null;

        public static Dictionary<string, object?>? SavedDrill(ConfigNode? saved) =>
            Flag(saved, "IsActivated") is { } running ? Row("drill", running ? "active" : "inactive") : null;

        public static Dictionary<string, object?>? SavedParachute(ConfigNode? saved) =>
            Enum.TryParse<ModuleParachute.deploymentStates>(saved?.GetValue("persistentState"), out var state)
                ? Row("parachute", Parachute(state))
                : null;

        public static Dictionary<string, object?>? SavedLandingGear(ConfigNode? saved)
        {
            var state = saved?.GetValue("stateString");
            return string.IsNullOrEmpty(state) ? null : Row("landingGear", LandingGear(state));
        }

        /// <summary>A bay whose doors the saved <c>ModuleAnimateGeneric</c> <paramref name="doors"/> moves.</summary>
        public static Dictionary<string, object?>? SavedCargoBay(ConfigNode? doors, float closed) =>
            Position(doors) is { } position
                ? Row("cargoBay", CargoBay(Animation(doors) == ModuleAnimateGeneric.animationStates.MOVING, Flag(doors, "animSwitch"), position, closed))
                : null;

        /// <summary>Whether a part that inflates by the saved <c>ModuleAnimateGeneric</c> <paramref name="saved"/> is fully open.</summary>
        public static bool SavedInflated(ConfigNode? saved) =>
            Animation(saved) == ModuleAnimateGeneric.animationStates.FIXED
            || (Position(saved) is { } position && Math.Abs(position - 1f) < 1e-5f);

        /// <summary>The saved flag <paramref name="key"/>, or null when it was not saved.</summary>
        public static bool? Flag(ConfigNode? saved, string key) =>
            bool.TryParse(saved?.GetValue(key), out var value) ? value : (bool?)null;

        private static float? Position(ConfigNode? saved) =>
            float.TryParse(saved?.GetValue("animTime"), NumberStyles.Float, CultureInfo.InvariantCulture, out var value) ? value : (float?)null;

        private static ModuleAnimateGeneric.animationStates? Animation(ConfigNode? saved) =>
            Enum.TryParse<ModuleAnimateGeneric.animationStates>(saved?.GetValue("aniState"), out var state) ? state : (ModuleAnimateGeneric.animationStates?)null;
    }
}
