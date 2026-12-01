using System.Collections.Generic;

namespace Sitrep.Contract
{
    /// <summary>
    /// The path a craft follows from a state the caller supplies while its engines
    /// push it, window after window, under the provider's own gravity. An elected
    /// <see cref="IPropagationProvider"/> implements this beside
    /// <see cref="IPropagationFromState"/> to fly burns with the same physics as its
    /// coasts. When the elected provider does not, a burn is refused, and a flight that
    /// asked for it ends there with the refusal as its reason.
    /// <internal>
    /// Kept apart from IPropagationFromState so that a provider built before it existed
    /// still loads and keeps every other answer.
    /// </internal>
    /// </summary>
    /// <category>Propagation and models</category>
    public interface IPropagationUnderThrust
    {
        /// <summary>
        /// The path from <paramref name="seed"/> through <paramref name="burn"/>'s
        /// windows, sampled up to <paramref name="toUt"/>, each point relative to the
        /// body <paramref name="centreBodyIndex"/>. Refuses rather than answering a
        /// coast in its place. A burn with no windows, null or empty, is refused with
        /// a reason.
        /// </summary>
        /// <param name="seed">The state the burn starts from, at its first window's start.</param>
        /// <param name="centreBodyIndex">The body the points are relative to, by its propagation index.</param>
        /// <param name="burn">The windows, in rising time, each held from its own start to the next's.</param>
        /// <param name="toUt">Where the last window ends, in UT seconds.</param>
        /// <param name="maxPoints">The most points to return. Zero takes <see cref="PropagatedPath.DefaultPoints"/>.</param>
        /// <returns>The path, or why there is none. Never throws for an unanswerable question.</returns>
        PropagatedPath PropagateUnderThrust(
            PropagationSeed seed,
            int centreBodyIndex,
            IReadOnlyList<ThrustWindow> burn,
            double toUt,
            int maxPoints);
    }
}
