using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// The <c>comms.delay</c> one command centre is sent: the signal delay of the
    /// active craft's path it is sent on <c>comms.path</c>.
    ///
    /// <para>At a centre the game routes the craft's samples to, that path is
    /// the game's route and the figure is the delay the samples arrive by.
    /// Where the game states no route the plan's path is the only belief the
    /// centre has to state, so that is the honest fallback.</para>
    /// </summary>
    public static class CentreDelay
    {
        /// <summary>
        /// The signal delay of <paramref name="path"/>, or none where the centre
        /// believes there is no path, which a zero would misstate as no distance.
        /// </summary>
        /// <param name="path">The path the centre is sent for the active craft.</param>
        /// <param name="lightFactor">What a real signal delay is multiplied by, greater than zero: see <see cref="DeliveryInputs.LightFactor"/>.</param>
        /// <param name="source">The craft the path is from, or <c>"game"</c>.</param>
        public static CommsDelay Over(CommsPath path, double lightFactor, string source) =>
            SignalDelay.Compute(
                new SignalDelayConfig { Enabled = true, LightSpeedScale = 1.0 / lightFactor },
                path,
                source);

        /// <summary>
        /// The signal delay the craft's readings are reaching the centre by, for a
        /// centre that hears the craft and has not yet learned the path it is
        /// heard over.
        /// </summary>
        /// <param name="seconds">The delay the newest reading to arrive came by.</param>
        /// <param name="source">The craft the readings are of.</param>
        public static CommsDelay OfArrivingReadings(double seconds, string source) =>
            new CommsDelay
            {
                OneWaySeconds = seconds,
                Source = CommsDelaySource.SignalDelay,
                Meta = new PayloadMeta { Source = source },
            };

        /// <summary>
        /// The zero that is applied, not measured: delay is switched off, or the
        /// save has no comms network to cross. Where delay is switched off and
        /// the centre believes there is no path, none, the same as with delay on.
        /// </summary>
        /// <param name="networkModelled">Whether the save models a comms network at all.</param>
        /// <param name="path">The path the centre is sent for the active craft, or null when there is none.</param>
        /// <param name="source">The craft the path is from, or <c>"game"</c>.</param>
        public static CommsDelay NotMeasured(bool networkModelled, CommsPath? path, string source) =>
            SignalDelay.ComputeForCraft(
                new SignalDelayConfig { Enabled = false, CutForNoCommsModel = !networkModelled },
                path,
                source);
    }
}
