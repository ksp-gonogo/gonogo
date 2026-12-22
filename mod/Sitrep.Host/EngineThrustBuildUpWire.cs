using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// Reads and writes the list of <see cref="EngineThrustBuildUp"/> that
    /// <c>vessel.propulsion</c> and <c>dv.stages</c> both carry.
    /// </summary>
    internal static class EngineThrustBuildUpWire
    {
        /// <summary>The raw key the capture writes the list under.</summary>
        internal const string Key = "thrustBuildUp";

        /// <summary>
        /// The list in <paramref name="raw"/>, or null when there is none. An entry
        /// missing any figure is left out, since a build-up with a guessed figure
        /// times a burn wrongly; with none left the answer is null, never empty.
        /// </summary>
        internal static List<EngineThrustBuildUp>? Read(IDictionary<string, object?> raw)
        {
            if (!raw.TryGetValue(Key, out var rawList) || rawList is not IEnumerable<object?> list)
            {
                return null;
            }

            var entries = list
                .OfType<IDictionary<string, object?>>()
                .Select(ReadEntry)
                .OfType<EngineThrustBuildUp>()
                .ToList();
            return entries.Count > 0 ? entries : null;
        }

        internal static List<object?>? ToWire(List<EngineThrustBuildUp>? entries) =>
            entries?.Select(e => (object?)ToWire(e)).ToList();

        private static EngineThrustBuildUp? ReadEntry(IDictionary<string, object?> raw)
        {
            var share = SnapshotDict.GetDouble(raw, "thrustShare");
            var responseRate = SnapshotDict.GetDouble(raw, "responseRate");
            var igniteLevel = SnapshotDict.GetDouble(raw, "igniteLevelMultiplier");
            var startup = SnapshotDict.GetDouble(raw, "startupMultiplier");
            var started = SnapshotDict.GetDouble(raw, "startedMultiplier");
            var clamp = SnapshotDict.GetDouble(raw, "clamp");
            var pressureFedStartup = SnapshotDict.GetDouble(raw, "pressureFedStartupMultiplier");
            var pressureFed = SnapshotDict.GetBool(raw, "pressureFed");
            var instant = SnapshotDict.GetBool(raw, "instant");
            if (!share.HasValue || !responseRate.HasValue || !igniteLevel.HasValue || !startup.HasValue
                || !started.HasValue || !clamp.HasValue || !pressureFedStartup.HasValue
                || !pressureFed.HasValue || !instant.HasValue)
            {
                return null;
            }

            return new EngineThrustBuildUp
            {
                ThrustShare = share.Value,
                Response = new EngineThrottleResponse
                {
                    ResponseRate = responseRate.Value,
                    IgniteLevelMultiplier = igniteLevel.Value,
                    StartupMultiplier = startup.Value,
                    StartedMultiplier = started.Value,
                    Clamp = clamp.Value,
                    PressureFedStartupMultiplier = pressureFedStartup.Value,
                    PressureFed = pressureFed.Value,
                    Instant = instant.Value,
                },
            };
        }

        private static Dictionary<string, object?> ToWire(EngineThrustBuildUp entry) => new Dictionary<string, object?>
        {
            ["thrustShare"] = entry.ThrustShare,
            ["response"] = ToWire(entry.Response),
        };

        private static Dictionary<string, object?> ToWire(EngineThrottleResponse response) => new Dictionary<string, object?>
        {
            ["responseRate"] = response.ResponseRate,
            ["igniteLevelMultiplier"] = response.IgniteLevelMultiplier,
            ["startupMultiplier"] = response.StartupMultiplier,
            ["startedMultiplier"] = response.StartedMultiplier,
            ["clamp"] = response.Clamp,
            ["pressureFedStartupMultiplier"] = response.PressureFedStartupMultiplier,
            ["pressureFed"] = response.PressureFed,
            ["instant"] = response.Instant,
        };
    }
}
