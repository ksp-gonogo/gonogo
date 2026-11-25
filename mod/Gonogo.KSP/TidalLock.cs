namespace Gonogo.KSP
{
    /// <summary>
    /// Whether a body is tidally locked to its parent, decided from the solar system's
    /// definition of the body and the flag on the body as it stands in the game.
    /// </summary>
    internal static class TidalLock
    {
        /// <summary>
        /// The definition's value wherever the definition holds the body. The flag on
        /// the live body is a switch for the game's own rotation code as well as a fact
        /// about the body, and a mod that turns bodies itself clears it on every body to
        /// stop that code, so a cleared live flag says nothing about the body. A set one
        /// does. Null when the definition does not hold the body and the live flag is clear.
        /// </summary>
        /// <param name="definition">The flag on the body in the solar system's definition, or null when the definition does not hold the body.</param>
        /// <param name="live">The flag on the body as it stands in the game.</param>
        public static bool? Of(bool? definition, bool live)
        {
            if (definition.HasValue)
            {
                return definition.Value;
            }
            return live ? true : (bool?)null;
        }
    }
}
