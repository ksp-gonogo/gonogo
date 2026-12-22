using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Gonogo.KSP
{
    /// <summary>
    /// Resolves the elected <see cref="IEngineThrottleResponseSource"/> for the engine walks that
    /// report thrust, and lists what it says of a set of engines. Static because those walks are
    /// static; the addon installs the resolver once the capability Kernel has resolved. With none
    /// installed, no engine has a stated response.
    /// </summary>
    internal static class EngineThrottleResponses
    {
        private static Func<IEngineThrottleResponseSource?>? _resolver;

        internal static void Install(Func<IEngineThrottleResponseSource?>? resolver)
        {
            _resolver = resolver;
        }

        /// <summary>
        /// One raw row for each of <paramref name="engines"/> the elected source states a response
        /// for, with that engine's share of <paramref name="totalThrust"/>. Null when it states none.
        /// </summary>
        internal static List<object?>? Rows(IEnumerable<KeyValuePair<object, double>> engines, double totalThrust)
        {
            if (!(totalThrust > 0))
            {
                return null;
            }

            List<object?>? rows = null;
            foreach (var engine in engines)
            {
                var response = engine.Value > 0 ? Of(engine.Key) : null;
                if (response == null)
                {
                    continue;
                }

                rows ??= new List<object?>();
                rows.Add(new Dictionary<string, object?>
                {
                    ["thrustShare"] = engine.Value / totalThrust,
                    ["responseRate"] = response.ResponseRate,
                    ["igniteLevelMultiplier"] = response.IgniteLevelMultiplier,
                    ["startupMultiplier"] = response.StartupMultiplier,
                    ["startedMultiplier"] = response.StartedMultiplier,
                    ["clamp"] = response.Clamp,
                    ["pressureFedStartupMultiplier"] = response.PressureFedStartupMultiplier,
                    ["pressureFed"] = response.PressureFed,
                    ["instant"] = response.Instant,
                });
            }

            return rows;
        }

        private static EngineThrottleResponse? Of(object engine)
        {
            try
            {
                return _resolver?.Invoke()?.ResponseOf(engine);
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("engine throttle response source failed, reporting no thrust build-up", ex);
                return null;
            }
        }
    }

    /// <summary>The game's own engines: states no response for any of them.</summary>
    internal sealed class StockEngineThrottleResponse : IEngineThrottleResponseSource
    {
        public string ProviderId => "stock";

        public EngineThrottleResponse? ResponseOf(object engine) => null;
    }
}
