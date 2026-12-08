namespace Sitrep.Contract
{
    /// <summary>
    /// The <c>solarPanelOutput</c> capability: what a part's solar panels are
    /// producing right now, for a mod that replaces the game's own panel
    /// accounting. Resolve it through <see cref="IUplinkHost.Kernel"/> as an
    /// <see cref="ISolarPanelOutputSource"/>. Useful for a consumer that lists
    /// each panel as a producer and has to show the figure the craft is
    /// really charged at. Used by <c>vessel.parts</c> and <c>parts.power</c>.
    ///
    /// <para>Gonogo registers the stock provider, id <c>"stock"</c>, which
    /// answers nothing so the panel's own flow rate stands. An Uplink for a mod
    /// that moves the charging off the panel registers a provider under its own
    /// id and takes the capability.</para>
    /// </summary>
    /// <category>Host and Kernel</category>
    public static class SolarPanelOutputCapability
    {
        /// <summary>The capability id, <c>"solarPanelOutput"</c>.</summary>
        public const string Id = "solarPanelOutput";
    }

    /// <summary>
    /// A provider of what the solar panels on one part produce. The provider's
    /// <see cref="ISitrepProvider.ProviderId"/> is <c>"stock"</c> for the game's
    /// own accounting.
    /// </summary>
    /// <category>Host and Kernel</category>
    public interface ISolarPanelOutputSource : ISitrepProvider
    {
        /// <summary>
        /// The output of every solar panel on <paramref name="part"/>, the game's
        /// <c>Part</c>, summed. Null when this provider has no figure for the part,
        /// which leaves the panel's own flow rate standing. Called on the main thread.
        /// </summary>
        SolarPanelOutput? OutputOf(object part);
    }

    /// <summary>
    /// What the solar panels on one part produce: the rate now and the rate they
    /// would make in full sunlight, both in units of <see cref="Resource"/> per second.
    /// </summary>
    /// <category>Host and Kernel</category>
    public sealed class SolarPanelOutput
    {
        /// <summary>The resource the panels charge, <c>"ElectricCharge"</c> for every stock panel.</summary>
        public string Resource { get; set; } = "ElectricCharge";

        /// <summary>The rate the panels are producing now, in units a second.</summary>
        public double Rate { get; set; }

        /// <summary>The rate at full exposure and no wear, in units a second; null when the provider does not state one.</summary>
        public double? Nominal { get; set; }
    }
}
