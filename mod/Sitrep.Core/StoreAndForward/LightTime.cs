namespace Sitrep.Core.StoreAndForward
{
    /// <summary>A links source that can say how its signal delays are scaled, for telling a craft that moved away from a light speed that was changed.</summary>
    public interface ILightScale
    {
        /// <summary>What a real signal delay is multiplied by to get the delays this source answers with; zero with signal delay off.</summary>
        double LightFactor { get; }
    }

    /// <summary>How much further a command's light has to go, asked as it is due to land.</summary>
    internal static class LightTime
    {
        private const double Tolerance = 1e-6;

        /// <summary>
        /// The seconds light still needs to reach its receiver, having been given
        /// <paramref name="seconds"/> to get there when it left: the signal delay to
        /// where the receiver is now, <paramref name="delayNow"/>, less those. Zero
        /// when it has arrived, or when either delay is not known.
        ///
        /// <para>A light keeps the speed it left at, so <paramref name="delayNow"/> is
        /// read at <paramref name="factor"/>, the light factor the flight was timed
        /// under, and not at <paramref name="factorNow"/>, the one in force.</para>
        /// </summary>
        internal static double StillToGo(double seconds, double factor, double? delayNow, double factorNow)
        {
            if (!(factor > 0.0) || !(factorNow > 0.0) || delayNow == null || double.IsNaN(delayNow.Value) || double.IsInfinity(delayNow.Value))
            {
                return 0.0;
            }
            var more = (delayNow.Value * (factor / factorNow)) - seconds;
            return more > Tolerance ? more : 0.0;
        }
    }
}
