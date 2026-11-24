namespace Gonogo.DevTools
{
    /// <summary>
    /// Whether the active craft can be teleported yet. A craft is held packed for
    /// some seconds after a launch or a scene load, and an orbit set on it then is
    /// overwritten when it unpacks, leaving a wrong or NaN orbit. A request waits,
    /// unstamped, until the craft is loaded and unpacked.
    /// </summary>
    internal static class TeleportReadiness
    {
        /// <summary>Why a teleport must wait, or <c>null</c> once the craft is ready.</summary>
        public static string? Waiting(bool flightReady, bool hasVessel, bool loaded, bool packed)
        {
            if (!flightReady) return "the flight scene is not ready";
            if (!hasVessel) return null;
            if (!loaded) return "the active craft is not loaded";
            if (packed) return "the active craft is still packed";
            return null;
        }
    }
}
