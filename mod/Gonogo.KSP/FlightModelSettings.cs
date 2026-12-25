namespace Gonogo.KSP
{
    /// <summary>
    /// The settings of a part the operator can change from its own menu in
    /// flight and that its row of the flight model states, added to the
    /// fingerprint that decides whether the model is read again. Allocates
    /// nothing, since it runs for every part on every sample.
    /// </summary>
    internal static class FlightModelSettings
    {
        /// <summary>Adds whether fuel crosses <paramref name="part"/>, which a decoupler or docking port switches.</summary>
        public static void AddPart(ref FlightModelKey key, Part part) => key.Add(part.fuelCrossFeed);

        /// <summary>
        /// Adds when a parachute opens and whether it opens itself, whether a
        /// control surface answers pitch, and whether an airbrake is out, how far
        /// and which way. Nothing for any other module.
        /// </summary>
        public static void AddModule(ref FlightModelKey key, PartModule module)
        {
            switch (module)
            {
                case ModuleParachute chute:
                    key.Add((double)chute.minAirPressureToOpen);
                    key.Add((double)chute.deployAltitude);
                    key.Add((double)chute.automateSafeDeploy);
                    break;
                case ModuleControlSurface surface:
                    key.Add(surface.ignorePitch);
                    if (surface is ModuleAeroSurface brake)
                    {
                        key.Add(brake.deploy);
                        key.Add((double)brake.aeroDeployAngle);
                        key.Add(brake.brakeDeployInvert);
                    }
                    break;
            }
        }
    }
}
