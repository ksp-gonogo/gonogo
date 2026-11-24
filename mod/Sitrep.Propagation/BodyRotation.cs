using Sitrep.Contract;

namespace Sitrep.Propagation
{
    /// <summary>Turning a direction by a <see cref="Rotation"/>, for the places a provider's body orientation is applied.</summary>
    public static class BodyRotation
    {
        /// <summary>The rotation that undoes <paramref name="q"/>: a unit quaternion's conjugate.</summary>
        public static Rotation Inverse(Rotation q) => new Rotation(-q.X, -q.Y, -q.Z, q.W);

        /// <summary><paramref name="v"/> turned to <c>q v q*</c>.</summary>
        public static Vector3d Turn(Rotation q, Vector3d v)
        {
            var tx = 2.0 * ((q.Y * v.Z) - (q.Z * v.Y));
            var ty = 2.0 * ((q.Z * v.X) - (q.X * v.Z));
            var tz = 2.0 * ((q.X * v.Y) - (q.Y * v.X));
            return new Vector3d(
                v.X + (q.W * tx) + ((q.Y * tz) - (q.Z * ty)),
                v.Y + (q.W * ty) + ((q.Z * tx) - (q.X * tz)),
                v.Z + (q.W * tz) + ((q.X * ty) - (q.Y * tx)));
        }
    }
}
