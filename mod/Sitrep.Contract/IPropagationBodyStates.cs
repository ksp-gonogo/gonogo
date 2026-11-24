using System.Collections.Generic;

namespace Sitrep.Contract
{
    /// <summary>
    /// Where a body will be, relative to another, by the elected provider's own physics
    /// and not its analytic stand-in. An elected <see cref="IPropagationProvider"/>
    /// implements this so a flight can read the bodies it flies among. When the elected
    /// provider does not, an accurate ask for a body's place is refused.
    /// <internal>
    /// Kept apart from IPropagationProvider so that a provider built before it existed
    /// still loads and keeps every other answer.
    /// </internal>
    /// </summary>
    /// <category>Propagation and models</category>
    public interface IPropagationBodyStates
    {
        /// <summary>
        /// One state of <paramref name="bodyIndex"/> relative to
        /// <paramref name="centreBodyIndex"/> for each of <paramref name="uts"/>, in the
        /// order asked. A path that cannot cover every instant is refused whole, and one
        /// still being worked out is <see cref="PropagatedPath.Working"/>.
        /// </summary>
        /// <param name="bodyIndex">The body to place, by its propagation index.</param>
        /// <param name="centreBodyIndex">The body the states are relative to, by its propagation index.</param>
        /// <param name="uts">The instants, in UT seconds, in rising order.</param>
        /// <returns>The states, or why there are none. Never throws for an unanswerable question.</returns>
        PropagatedPath BodyStatesAt(int bodyIndex, int centreBodyIndex, IReadOnlyList<double> uts);
    }
}
