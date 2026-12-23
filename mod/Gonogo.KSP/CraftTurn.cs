namespace Gonogo.KSP
{
    /// <summary>
    /// A craft's turn as the rates a pilot names: pitch positive with the nose rising toward the
    /// craft's top, yaw positive with the nose going to its right, roll positive banking left.
    /// </summary>
    internal static class CraftTurn
    {
        /// <summary>
        /// The rates, in the unit given, from the game's angular velocity along the control
        /// reference's right, up (the nose) and forward (the belly). The game's axes are left-handed,
        /// so a positive turn about the right brings the nose toward the belly. Null when a component
        /// is not a finite number.
        /// </summary>
        public static (double Pitch, double Yaw, double Roll)? Rates(double right, double up, double forward)
        {
            var sum = right + up + forward;
            if (double.IsNaN(sum) || double.IsInfinity(sum))
            {
                return null;
            }

            return (0 - right, 0 - forward, up);
        }
    }
}
