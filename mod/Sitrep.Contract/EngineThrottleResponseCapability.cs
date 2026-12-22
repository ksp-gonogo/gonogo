namespace Sitrep.Contract
{
    /// <summary>
    /// The <c>engineThrottleResponse</c> capability: how an engine's thrust
    /// builds after it lights, for a mod that replaces the game's own throttle
    /// behaviour. Resolve it through <see cref="IUplinkHost.Kernel"/> as an
    /// <see cref="IEngineThrottleResponseSource"/>. Useful for timing a burn so
    /// it allows for the seconds an engine takes to reach full thrust. Used by
    /// <c>vessel.propulsion</c> and <c>dv.stages</c>.
    ///
    /// <para>Gonogo registers the stock provider, id <c>"stock"</c>, which
    /// states nothing for any engine. An Uplink for a mod that makes thrust
    /// build over time registers a provider under its own id and takes the
    /// capability.</para>
    /// </summary>
    /// <category>Host and Kernel</category>
    public static class EngineThrottleResponseCapability
    {
        /// <summary>The capability id, <c>"engineThrottleResponse"</c>.</summary>
        public const string Id = "engineThrottleResponse";
    }

    /// <summary>
    /// A provider of how engines build thrust after they light. The provider's
    /// <see cref="ISitrepProvider.ProviderId"/> is <c>"stock"</c> for the game's
    /// own engines.
    /// </summary>
    /// <category>Host and Kernel</category>
    public interface IEngineThrottleResponseSource : ISitrepProvider
    {
        /// <summary>
        /// How <paramref name="engine"/>, the game's <c>ModuleEngines</c>, opens
        /// its throttle. Null when this provider does not know the engine, which
        /// leaves its build-up unstated; an engine known to open at once answers
        /// with <see cref="EngineThrottleResponse.Instant"/> set. Called on the
        /// main thread.
        /// </summary>
        EngineThrottleResponse? ResponseOf(object engine);
    }
}
