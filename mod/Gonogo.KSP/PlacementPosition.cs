using System;
using Sitrep.Contract;

namespace Gonogo.KSP
{
    /// <summary>
    /// Where a craft on an orbit is at the instant a route is stamped with. The game reads
    /// a loaded craft's position from the last physics step, which is earlier than the
    /// time it is read at by up to a step, and a craft on rails by the time CommNet last
    /// rebuilt, which is earlier still under warp. Both trail the stamp by the distance
    /// the craft covers in between, so the position is taken from the craft's own orbit
    /// at the stamp, which is where it is at that instant by definition. Deliberately
    /// KSP-free so the rule is run without a game.
    /// </summary>
    public static class PlacementPosition
    {
        /// <summary>
        /// The craft's position at <paramref name="stampUt"/>: the orbit's, where the position
        /// the game reported lies within what the craft covers in one step of the game's own
        /// clock of it, and the position the game reported otherwise. The game moves a craft
        /// once a step, so a reported position that is a step behind the stamp, at most, is the
        /// step's lag. One further from the orbit than that is not this craft's state at all.
        /// </summary>
        /// <param name="reported">The position the game gave, in world axes.</param>
        /// <param name="orbitAt">The craft's orbit as a position at a game time, in the same axes.</param>
        /// <param name="stampUt">The game time the route is stamped with.</param>
        /// <param name="speed">The craft's speed on the orbit at the stamp, in metres per second.</param>
        /// <param name="stepSeconds">The game time one step of the game's clock covers: the physics step times the time scale.</param>
        public static Sitrep.Contract.Vector3d At(
            Sitrep.Contract.Vector3d reported,
            Func<double, Sitrep.Contract.Vector3d> orbitAt,
            double stampUt,
            double speed,
            double stepSeconds)
        {
            return GapTo(reported, orbitAt, stampUt) <= speed * stepSeconds ? orbitAt(stampUt) : reported;
        }

        /// <summary>The distance, in metres, between a position and the orbit's at the stamp.</summary>
        public static double GapTo(Sitrep.Contract.Vector3d reported, Func<double, Sitrep.Contract.Vector3d> orbitAt, double stampUt)
        {
            var onOrbit = orbitAt(stampUt);
            var dx = reported.X - onOrbit.X;
            var dy = reported.Y - onOrbit.Y;
            var dz = reported.Z - onOrbit.Z;
            return Math.Sqrt((dx * dx) + (dy * dy) + (dz * dz));
        }
    }
}
