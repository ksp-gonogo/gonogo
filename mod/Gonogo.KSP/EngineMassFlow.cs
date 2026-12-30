namespace Gonogo.KSP
{
    /// <summary>What a firing engine draws from its tanks.</summary>
    internal static class EngineMassFlow
    {
        public const double StandardGravity = 9.80665;

        /// <summary>Whether the engine is a module from outside the game, which can have thrust code of its own.</summary>
        public static bool IsReplaced(ModuleEngines engine) =>
            engine.GetType().Assembly != typeof(ModuleEngines).Assembly;

        /// <summary>
        /// The propellant an ignited engine draws now, in tonnes a second, or null when it gives
        /// thrust and says nothing its draw can be worked out from. <paramref name="fuelUsage"/>
        /// and <paramref name="enginePower"/> are the craft's own multipliers of draw and thrust.
        /// </summary>
        public static double? Of(ModuleEngines engine, double fuelUsage, double enginePower)
        {
            if (engine.requestedMassFlow > 0f || !(engine.finalThrust > 0f) || !IsReplaced(engine))
            {
                // What CalculateThrust draws: the request, scaled by the craft's fuel usage and by the percentage of it the tanks met
                return engine.requestedMassFlow * fuelUsage * engine.propellantReqMet / 100.0;
            }

            // Thrust code from outside the game need not write the request. Its thrust is already cut to what the tanks met
            return engine.realIsp > 0f && enginePower > 0
                ? engine.finalThrust / enginePower / (engine.realIsp * StandardGravity) * fuelUsage
                : (double?)null;
        }
    }
}
