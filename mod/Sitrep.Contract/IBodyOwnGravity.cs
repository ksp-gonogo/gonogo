namespace Sitrep.Contract
{
    /// <summary>
    /// A propagation provider that states a body's own gravitational parameter, so
    /// that the body's published orbit can include its own mass.
    ///
    /// <para>The game's elements for a body are a conic about its parent's mass
    /// alone. Under mutual gravity a body goes round about both masses, so that
    /// conic drifts from the path by an amount that grows with the body's mass: a
    /// large moon is the case that shows it. When the elected provider also marks
    /// itself as integrating and answers here, Gonogo restates the orbit about the
    /// two masses together, keeping the body's position, velocity and orbital plane
    /// at the instant it was read, and publishes the total as
    /// <see cref="OrbitEntry.OrbitGravParameter"/>.</para>
    ///
    /// <para>A provider that does not implement it leaves every body's orbit as the
    /// game states it.</para>
    /// </summary>
    /// <category>Propagation and models</category>
    public interface IBodyOwnGravity
    {
        /// <summary>
        /// The body's own gravitational parameter in m³/s², or <c>null</c> when the
        /// provider does not know it.
        /// </summary>
        /// <param name="bodyIndex">The body's index in the provider's body table, as in <see cref="PropagationTarget.BodyIndex"/>.</param>
        double? BodyOwnGravParameter(int bodyIndex);
    }
}
