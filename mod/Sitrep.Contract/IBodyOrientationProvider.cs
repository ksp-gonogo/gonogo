namespace Sitrep.Contract
{
    /// <summary>
    /// How a body is turned at a game time, by the elected provider's own model. An
    /// elected <see cref="IPropagationProvider"/> implements this so a place fixed to a
    /// body, such as a ground station, can be put where the body has turned it. When
    /// the elected provider does not, or answers null, such a place is not known.
    /// <internal>
    /// Kept apart from IPropagationProvider because the contract builds for
    /// netstandard2.0 and net472, which have no default interface members, and so that
    /// a provider built before it existed still loads.
    /// </internal>
    /// </summary>
    /// <category>Propagation and models</category>
    public interface IBodyOrientationProvider
    {
        /// <summary>
        /// The rotation at <paramref name="ut"/> that carries a direction fixed to the
        /// body into the axes of <see cref="PropagationFrame.CentredOn"/> that body. The
        /// body's own axes are right-handed and Z-up: x toward latitude 0° longitude 0°,
        /// z toward the north pole, y toward latitude 0° longitude 90° east. A place at
        /// latitude φ, longitude λ and height h above a radius R is
        /// (R + h)(cos φ cos λ, cos φ sin λ, sin φ) in them. Null where this provider does
        /// not model the body's turning.
        /// </summary>
        /// <param name="bodyIndex">The body, by its propagation index.</param>
        /// <param name="ut">The game time, in UT seconds.</param>
        Rotation? BodyOrientation(int bodyIndex, double ut);
    }
}
