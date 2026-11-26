using System;

namespace Gonogo.KSP
{
    /// <summary>Where a part-window field's current value sits in the list of entries its control offers.</summary>
    internal static class OptionPosition
    {
        /// <summary>The zero-based position of <paramref name="value"/> among <paramref name="entries"/>, or null when it is not one of them.</summary>
        public static double? Of(string[]? entries, string? value)
        {
            if (entries == null || value == null)
            {
                return null;
            }
            var index = Array.IndexOf(entries, value);
            return index < 0 ? (double?)null : index;
        }
    }
}
