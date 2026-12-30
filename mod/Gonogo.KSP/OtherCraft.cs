namespace Gonogo.KSP
{
    /// <summary>The craft the lane feeds read: every one the game holds but the flown one.</summary>
    internal static class OtherCraft
    {
        /// <summary>
        /// MAIN-THREAD: whether the other craft can be read now, and
        /// <paramref name="flown"/>, the one craft to leave alone, which is null at the
        /// space centre, at the tracking station and once the flown craft is destroyed.
        /// At the first two the game can still name the craft last flown, and that craft
        /// is on rails like the rest.
        /// </summary>
        public static bool CanBeRead(out Vessel? flown)
        {
            flown = null;
            if (FlightGlobals.fetch == null || FlightGlobals.Vessels == null)
            {
                return false;
            }
            var inFlight = HighLogic.LoadedSceneIsFlight;
            flown = inFlight && FlightGlobals.ready ? ActiveVesselScope.Current : null;
            var scene = HighLogic.LoadedScene.ToString();
            var stands = VesselListWatch.Shared.Stands(
                scene,
                inFlight,
                FlightGlobals.ready,
                FlightGlobals.Vessels.Count,
                HighLogic.CurrentGame?.flightState?.protoVessels?.Count,
                VesselListWatch.RealNow());
            return SystemCapture.ReadsTheOtherCraft(stands, scene, FlightGlobals.ready, flown != null, inFlight && ActiveVesselScope.DestroyedActiveId != null);
        }
    }
}
