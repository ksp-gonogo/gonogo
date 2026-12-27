namespace Gonogo.KSP
{
    /// <summary>
    /// What a module moves of a resource now, from figures the game writes only while the module
    /// runs and leaves at their last value once it stops.
    /// </summary>
    internal static class RunningFlow
    {
        /// <summary>
        /// An alternator's output in units a second. <paramref name="lastOutputRate"/> is the
        /// game's own output figure, which it writes only while the engine or rotor the alternator
        /// rides on has an output above zero; <paramref name="normalizedOutput"/> is that engine's
        /// or rotor's output now, as a share of its most. Zero while that is not above zero.
        /// </summary>
        public static double Alternator(float lastOutputRate, float normalizedOutput)
        {
            return normalizedOutput > 0f && lastOutputRate > 0f ? lastOutputRate : 0.0;
        }

        /// <summary>
        /// An engine's use of one propellant in units a second. <paramref name="lastRequirement"/>
        /// is the amount the game last asked for in one physics step, which it writes only on a
        /// step the engine asks for propellant; <paramref name="stepSeconds"/> is the length of
        /// that step. Zero while the engine is not lit, has flamed out or makes no thrust, and
        /// while the step has no length.
        /// </summary>
        public static double Propellant(
            double lastRequirement,
            bool ignited,
            bool flameout,
            float finalThrust,
            float stepSeconds)
        {
            if (!ignited || flameout || !(finalThrust > 0f) || !(stepSeconds > 0f) || !(lastRequirement > 0.0))
            {
                return 0.0;
            }

            return lastRequirement / stepSeconds;
        }

        /// <summary>
        /// A reaction wheel's draw in units a second. <paramref name="lastRate"/> is what the
        /// game last asked for, which it writes only on a step the wheel is steered.
        /// <paramref name="inputSum"/> is how hard it is steered now, which a wheel left to SAS
        /// alone keeps from its last step once SAS is off. Zero while the wheel is not
        /// <paramref name="active"/> or nothing steers it.
        /// </summary>
        public static double ReactionWheel(double lastRate, bool active, bool sasOnly, bool sasOn, float inputSum)
        {
            return active && (!sasOnly || sasOn) && inputSum > 0f ? lastRate : 0.0;
        }
    }
}
