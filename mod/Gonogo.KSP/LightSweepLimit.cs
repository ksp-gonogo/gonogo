namespace Gonogo.KSP
{
    /// <summary>How far along its orbit a craft's light can be swept.</summary>
    public static class LightSweepLimit
    {
        /// <param name="orbit">The craft's current orbit.</param>
        /// <param name="ut">Now.</param>
        /// <param name="sphereOfInfluence">The radius of the parent body's sphere of influence, metres.</param>
        /// <returns>The last universal time the orbit holds, or null where nothing ends it.</returns>
        public static double? For(Orbit orbit, double ut, double sphereOfInfluence)
        {
            if (orbit.patchEndTransition == Orbit.PatchTransitionType.FINAL)
            {
                return null;
            }

            /* INITIAL is an orbit no patched conic solver has run on, as in a save that has not unlocked patched conics, so its end is unstated and EndUT is zero. A conic inside the sphere of influence holds by itself; one reaching past it ends at a time nothing has worked out. */
            if (orbit.patchEndTransition == Orbit.PatchTransitionType.INITIAL)
            {
                var apoapsis = orbit.semiMajorAxis * (1.0 + orbit.eccentricity);
                return apoapsis < sphereOfInfluence ? (double?)null : ut;
            }

            return orbit.EndUT;
        }
    }
}
