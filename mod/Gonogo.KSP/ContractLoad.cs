namespace Gonogo.KSP
{
    /// <summary>
    /// Whether the game's contract system has finished reading the save. Its <c>loaded</c> flag
    /// alone does not say: a save with no contracts node, as in a new career, ends the load
    /// before the flag is set, and it stays unset until the next change of scene.
    /// </summary>
    internal static class ContractLoad
    {
        /// <summary>The contract system's private field for the version of the game that wrote the save.</summary>
        internal const string VersionField = "version";

        private const string NotYetRead = "-1";

        /// <summary>
        /// True once <paramref name="loaded"/>, or once <paramref name="version"/> has left its starting
        /// value. The load sets the version before it reads any contract, all within one frame, so this
        /// answers only for a caller running between frames: code the load itself calls sees true early.
        /// A null <paramref name="version"/> is one that could not be read.
        /// </summary>
        internal static bool Finished(bool loaded, string? version) =>
            loaded || (version != null && version != NotYetRead);
    }
}
