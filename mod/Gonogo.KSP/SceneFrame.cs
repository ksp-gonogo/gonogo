using System;
using ContractVector = Sitrep.Contract.Vector3d;

namespace Gonogo.KSP
{
    /// <summary>
    /// How the game's scene axes sit against the non-rotating axes its orbits are defined in, as the
    /// one turn about the body's pole that carries a scene vector, with its components laid out
    /// (x, z, y) to make the left-handed scene right-handed, into those axes. Carries no KSP type.
    /// </summary>
    public static class SceneFrame
    {
        /// <summary>
        /// Float rounding in two unit vectors the game's frame turned: how far from an exact turn
        /// about the pole they may read and still be one.
        /// </summary>
        private const double Rounding = 1e-9;

        /// <summary>
        /// The turn, in radians, from where the frame carries the scene's x axis and z axis: the
        /// first reads (cos t, sin t, 0) and the second (-sin t, cos t, 0) in the non-rotating axes
        /// when the frame is a turn about the pole. Null when either leaves the equator or the pair
        /// is not a turn (a reflection, a tilt), never a guess at an angle.
        /// </summary>
        /// <param name="sceneX">The scene's x axis as the game's frame reads it in the non-rotating axes.</param>
        /// <param name="sceneZ">The scene's z axis as the game's frame reads it in the non-rotating axes.</param>
        public static double? TurnAboutPole(ContractVector sceneX, ContractVector sceneZ)
        {
            var angle = Math.Atan2(sceneX.Y, sceneX.X);
            var expectX = new ContractVector(Math.Cos(angle), Math.Sin(angle), 0.0);
            var expectZ = new ContractVector(-Math.Sin(angle), Math.Cos(angle), 0.0);
            var off = Math.Max(
                Distance(sceneX, expectX),
                Distance(sceneZ, expectZ));
            return double.IsNaN(off) || off > Rounding ? (double?)null : angle;
        }

        private static double Distance(ContractVector a, ContractVector b) =>
            Math.Sqrt(
                (a.X - b.X) * (a.X - b.X) + (a.Y - b.Y) * (a.Y - b.Y) + (a.Z - b.Z) * (a.Z - b.Z));
    }
}
