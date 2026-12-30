using System;

namespace Gonogo.KSP
{
    /// <summary>
    /// The contract board while the game is still filling it. After a scene load, such as the one
    /// a switch of craft makes, the game's contract system holds no contracts for a moment, and
    /// reading it then would report an empty board. The board last read stands instead, since
    /// contracts belong to the career and not to the craft.
    /// </summary>
    internal sealed class StandingContracts<T>
        where T : class
    {
        private T? _board;
        private string? _save;
        private double _ut;

        /// <summary>
        /// <paramref name="read"/>'s board once the game has <paramref name="loaded"/> it, and until then
        /// the last one read from <paramref name="save"/> at or before <paramref name="ut"/>. Null where
        /// there is none: another save, or a load back to before it was read.
        /// </summary>
        public T? Answer(bool loaded, string save, double ut, Func<T?> read)
        {
            if (!loaded)
            {
                return save == _save && ut >= _ut ? _board : null;
            }
            _board = read();
            _save = save;
            _ut = ut;
            return _board;
        }
    }
}
