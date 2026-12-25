namespace Gonogo.KSP
{
    /// <summary>
    /// Tells a craft the game moved to from one the player chose. As a craft comes apart the game
    /// can move to the new half by itself, in the frame it is made or the next.
    /// </summary>
    internal sealed class Breakaways
    {
        // Too few for a player to have picked the new half by hand.
        private const int FramesToMove = 3;

        private string? _made;
        private string? _madeFrom;
        private int _madeAt;
        private string? _movedTo;
        private string? _movedFrom;

        /// <summary><paramref name="craft"/> has just come apart from <paramref name="from"/>.</summary>
        public void CameApart(string from, string craft, int frame)
        {
            _made = craft;
            _madeFrom = from;
            _madeAt = frame;
        }

        /// <summary>The game now flies <paramref name="craft"/>.</summary>
        public void MovedTo(string craft, int frame)
        {
            _movedTo = craft;
            _movedFrom = craft == _made && frame - _madeAt <= FramesToMove ? _madeFrom : null;
        }

        /// <summary>The craft <paramref name="craft"/> came apart from as the game moved to it, or null where the player chose it.</summary>
        public string? CameApartFrom(string craft) => craft == _movedTo ? _movedFrom : null;
    }
}
