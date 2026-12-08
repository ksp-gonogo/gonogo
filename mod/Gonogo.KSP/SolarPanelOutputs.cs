using System;
using Sitrep.Contract;

namespace Gonogo.KSP
{
    /// <summary>
    /// Resolves the elected <see cref="ISolarPanelOutputSource"/> for the part walks that sum
    /// solar production, and picks between its figure and the panel's own flow rate. Static
    /// because those walks are static and also run for fleet vessels; the addon installs the
    /// resolver once the capability Kernel has resolved. With none installed, every panel keeps
    /// its own flow rate.
    /// </summary>
    internal static class SolarPanelOutputs
    {
        private static Func<ISolarPanelOutputSource?>? _resolver;

        internal static void Install(Func<ISolarPanelOutputSource?>? resolver)
        {
            _resolver = resolver;
        }

        /// <summary>The elected source's output for <paramref name="part"/>, or null when it has none or cannot be asked.</summary>
        internal static SolarPanelOutput? Of(object part)
        {
            try
            {
                return _resolver?.Invoke()?.OutputOf(part);
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("solar panel output source failed, using the panels' own flow rate", ex);
                return null;
            }
        }

        /// <summary>
        /// The resource, rate and nominal rate to report for one part's panels: the source's figure
        /// when it gave one, otherwise the sum of the panels' own flow rates and rated charge rates.
        /// </summary>
        internal static SolarPanelOutput Choose(SolarPanelOutput? source, string ownResource, double ownRate, double? ownNominal)
        {
            return source ?? new SolarPanelOutput { Resource = ownResource, Rate = ownRate, Nominal = ownNominal };
        }
    }

    /// <summary>The game's own solar accounting: every panel's flow rate stands.</summary>
    internal sealed class StockSolarPanelOutput : ISolarPanelOutputSource
    {
        public string ProviderId => "stock";

        public SolarPanelOutput? OutputOf(object part) => null;
    }
}
