using System.Collections.Generic;

namespace Sitrep.Contract
{
    /// <summary>
    /// The states a craft passes through from a state the caller supplies, at
    /// instants the caller chooses. An elected <see cref="IPropagationProvider"/>
    /// implements this beside <see cref="IPropagationFromState"/> so a path can be
    /// asked with its points where a drawing needs them, such as close together
    /// round a periapsis. When the elected provider does not, a path asked with
    /// <see cref="StateSeed.FromUt"/> or <see cref="StateSeed.Spacing"/> is answered
    /// with the provider's own points, from the last one at or before the start.
    /// <internal>
    /// Kept apart from IPropagationProvider so that a provider built before it existed
    /// still loads and keeps every other answer.
    /// </internal>
    /// </summary>
    /// <category>Propagation and models</category>
    public interface IPropagationStatesAt
    {
        /// <summary>
        /// One state for each of <paramref name="uts"/>, in the order asked, relative to
        /// <paramref name="centreBodyIndex"/>, as <see cref="IPropagationFromState"/>
        /// would answer under the same <paramref name="certification"/>. A path that
        /// cannot reach every instant is refused whole, and one still being worked out
        /// is <see cref="PropagatedPath.Working"/>.
        /// </summary>
        /// <param name="seed">The state to start from.</param>
        /// <param name="centreBodyIndex">The body the states are relative to, by its propagation index.</param>
        /// <param name="uts">The instants, in UT seconds, rising, none before the seed's.</param>
        /// <param name="certification">Whether the analytic answer will do.</param>
        /// <returns>The states, or why there are none. Never throws for an unanswerable question.</returns>
        PropagatedPath StatesAt(
            PropagationSeed seed,
            int centreBodyIndex,
            IReadOnlyList<double> uts,
            PropagationCertification certification);
    }
}
