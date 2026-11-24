namespace Sitrep.Host
{
    /// <summary>
    /// The id <c>editor.physics</c> and <c>vessel.flightModel</c> publish for the
    /// aerodynamics a craft flies with, from the model the kernel elected and
    /// whether the game still applies its own drag.
    /// </summary>
    public static class AerodynamicsReport
    {
        /// <summary>The id the game's own aerodynamics are published under.</summary>
        public const string Stock = "stock";

        /// <summary>
        /// The id published when the game's own drag does not act on the craft and no
        /// model has been given to stand in for it, which a consumer that simulates
        /// the flight reads as having no model to fly the craft by.
        /// </summary>
        public const string Unmodelled = "unmodelled";

        /// <summary>
        /// The id for the elected model. A model other than the game's own is
        /// published as it is; the game's own is published as <c>"stock"</c> only
        /// while the game applies its own drag, and as <c>"unmodelled"</c> when a
        /// mod has switched that off without registering a model.
        /// </summary>
        public static string IdFor(string elected, bool stockDragApplies) =>
            elected == Stock && !stockDragApplies ? Unmodelled : elected;
    }
}
