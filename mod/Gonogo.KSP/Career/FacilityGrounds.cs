using UnityEngine;

namespace Gonogo.KSP.Career
{
    /// <summary>
    /// The root of one space centre building's grounds, whose children's tags are
    /// the places a parked craft counts as being on that building.
    /// </summary>
    internal static class FacilityGrounds
    {
        /*
         * The building component hangs under its facility's own transform, so
         * its parent is that one facility. BuildingTransform is that transform
         * itself, and going up from there takes in every other facility.
         */
        public static Transform? Root(SpaceCenterBuilding building) => building.transform.parent;
    }
}
