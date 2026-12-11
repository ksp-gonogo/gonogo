using System;
using System.Globalization;

namespace Gonogo.KSP
{
    /// <summary>
    /// The box of a B9 Procedural Wing from the values its <c>WingProcedural</c>
    /// module saved, where the part's prefab only holds the wing at its default
    /// size. Names no KSP type.
    ///
    /// <para>The wing's span runs along the part's local X from the root at the
    /// origin, its chord along local Y (each chord centred on the negative of its
    /// saved offset, so a positive tip offset sweeps the tip toward local -Y) and its thickness along local
    /// Z. The box is the wing's outline, so a wing swept back or forward is
    /// measured by its outer corners.</para>
    /// </summary>
    internal static class SavedProceduralWing
    {
        public const string ModuleName = "WingProcedural";

        public struct Box
        {
            public double[] Size;
            public double[] Center;
        }

        /// <summary>
        /// The wing's box in its own frame, or null when the module saved no
        /// span or no chord, which leaves the prefab's box to stand.
        /// </summary>
        public static Box? Measure(Func<string, string?> saved)
        {
            var length = Value(saved, "sharedBaseLength");
            var rootWidth = Value(saved, "sharedBaseWidthRoot");
            var tipWidth = Value(saved, "sharedBaseWidthTip");
            if (length is not > 0 || rootWidth is not > 0 || tipWidth is not > 0)
            {
                return null;
            }

            var rootOffset = Value(saved, "sharedBaseOffsetRoot") ?? 0;
            var tipOffset = Value(saved, "sharedBaseOffsetTip") ?? 0;
            var thickness = Math.Max(Value(saved, "sharedBaseThicknessRoot") ?? 0, Value(saved, "sharedBaseThicknessTip") ?? 0);

            var low = Math.Min(-rootOffset - rootWidth.Value / 2, -tipOffset - tipWidth.Value / 2);
            var high = Math.Max(-rootOffset + rootWidth.Value / 2, -tipOffset + tipWidth.Value / 2);
            return new Box
            {
                Size = new[] { length.Value, high - low, thickness },
                Center = new[] { length.Value / 2, (high + low) / 2, 0 },
            };
        }

        internal static double? Value(Func<string, string?> saved, string key) =>
            double.TryParse(saved(key), NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && !double.IsNaN(v) && !double.IsInfinity(v)
                ? v
                : (double?)null;
    }
}
