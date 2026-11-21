namespace Sitrep.Contract
{
    /// <summary>
    /// The path followed from a state the caller supplies, with its points relative to a
    /// body the caller names rather than the one the state is relative to: a craft's
    /// coast from about Kerbin read about the Mun, for one. An elected
    /// <see cref="IPropagationProvider"/> implements this beside
    /// <see cref="IPropagationFromState"/> to answer it with its own physics. When the
    /// elected provider does not, an ask about any body but the seed's own is refused.
    /// <internal>
    /// Kept apart from IPropagationFromState so that a provider built before it existed
    /// still loads and keeps every other answer.
    /// </internal>
    /// </summary>
    /// <category>Propagation and models</category>
    public interface IPropagationFromStateAbout
    {
        /// <summary>
        /// The path from <paramref name="seed"/>, sampled up to <paramref name="toUt"/>,
        /// each point relative to the body <paramref name="centreBodyIndex"/>. Answers
        /// and refuses under the same rules as
        /// <see cref="IPropagationFromState.PropagateFromState"/>, and the returned
        /// <see cref="PropagatedPath.CentreBodyIndex"/> is the body asked for.
        /// </summary>
        /// <param name="seed">The state to start from.</param>
        /// <param name="centreBodyIndex">The body the points are relative to, by its propagation index.</param>
        /// <param name="toUt">Where to stop, in UT seconds. At or before the seed's instant is refused.</param>
        /// <param name="maxPoints">The most points to return. Zero takes <see cref="PropagatedPath.DefaultPoints"/>.</param>
        /// <param name="certification">Whether the analytic answer will do.</param>
        /// <returns>The path, or why there is none. Never throws for an unanswerable question.</returns>
        PropagatedPath PropagateFromState(
            PropagationSeed seed,
            int centreBodyIndex,
            double toUt,
            int maxPoints,
            PropagationCertification certification);
    }
}
