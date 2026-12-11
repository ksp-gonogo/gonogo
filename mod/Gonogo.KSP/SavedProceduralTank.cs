using System;

namespace Gonogo.KSP
{
    /// <summary>
    /// The box of a ProceduralParts tank from the values its
    /// <c>ProceduralShape*</c> module saved, where the part's prefab only holds
    /// the default tank. Names no KSP type.
    ///
    /// <para>The tank is centred on the part's origin with its length along local
    /// Y, and is as wide as its widest diameter: <c>diameter</c> for a cylinder,
    /// pill or polygon, the larger of <c>topDiameter</c> and
    /// <c>bottomDiameter</c> for a cone.</para>
    /// </summary>
    internal static class SavedProceduralTank
    {
        public const string ModulePrefix = "ProceduralShape";

        /// <summary>The tank's size, or null when the module saved no length or no diameter, which leaves the prefab's box to stand.</summary>
        public static double[]? Size(Func<string, string?> saved)
        {
            var length = SavedProceduralWing.Value(saved, "length");
            var width = Math.Max(
                SavedProceduralWing.Value(saved, "diameter") ?? 0,
                Math.Max(SavedProceduralWing.Value(saved, "topDiameter") ?? 0, SavedProceduralWing.Value(saved, "bottomDiameter") ?? 0));
            return length is > 0 && width > 0 ? new[] { width, length.Value, width } : null;
        }
    }
}
