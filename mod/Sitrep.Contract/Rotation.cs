namespace Sitrep.Contract
{
    /// <summary>
    /// A rotation as a unit quaternion: <see cref="X"/>, <see cref="Y"/> and
    /// <see cref="Z"/> the vector part, <see cref="W"/> the scalar part. A direction
    /// <c>v</c> turns to <c>q v q*</c>, in right-handed axes.
    /// </summary>
    /// <category>Propagation and models</category>
    public readonly struct Rotation
    {
        /// <summary>A rotation from its four parts of a unit quaternion.</summary>
        /// <param name="x">The vector part along x.</param>
        /// <param name="y">The vector part along y.</param>
        /// <param name="z">The vector part along z.</param>
        /// <param name="w">The scalar part.</param>
        public Rotation(double x, double y, double z, double w)
        {
            X = x;
            Y = y;
            Z = z;
            W = w;
        }

        /// <summary>The vector part along x.</summary>
        public double X { get; }

        /// <summary>The vector part along y.</summary>
        public double Y { get; }

        /// <summary>The vector part along z.</summary>
        public double Z { get; }

        /// <summary>The scalar part.</summary>
        public double W { get; }
    }
}
