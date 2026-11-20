namespace Sitrep.Contract
{
    /// <summary>
    /// The <c>aerodynamics</c> capability: which model the game flies a craft's
    /// drag and lift with. Resolve it through <see cref="IUplinkHost.Kernel"/> as
    /// an <see cref="IAerodynamicsModel"/>. Useful for a consumer that simulates a
    /// craft's flight and has to know whether the game's own aerodynamics or a
    /// mod's stand behind the figures it reads. Used by <c>editor.physics</c>,
    /// which publishes the elected model's id.
    ///
    /// <para>Gonogo registers the stock provider, id <c>"stock"</c>. An Uplink for
    /// a mod that replaces the game's aerodynamics registers a provider under its
    /// own id and takes the capability.</para>
    /// </summary>
    /// <category>Host and Kernel</category>
    public static class AerodynamicsCapability
    {
        /// <summary>The capability id, <c>"aerodynamics"</c>.</summary>
        public const string Id = "aerodynamics";
    }

    /// <summary>
    /// A provider of the aerodynamics a craft flies with. The provider's
    /// <see cref="ISitrepProvider.ProviderId"/> is the model's id: <c>"stock"</c>
    /// for the game's own.
    /// </summary>
    /// <category>Host and Kernel</category>
    public interface IAerodynamicsModel : ISitrepProvider
    {
    }
}
