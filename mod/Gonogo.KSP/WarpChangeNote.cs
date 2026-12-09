using System.Collections.Generic;
using System.Globalization;

namespace Gonogo.KSP
{
    /// <summary>
    /// The log line for a change to the game's warp that this mod issued itself,
    /// naming what asked for it, so a drop in the game's log reads as ours and
    /// says which alarm or command did it.
    /// </summary>
    internal static class WarpChangeNote
    {
        /// <summary>A stop to 1x because the alarms named in <paramref name="alarmIds"/> fired; with none named, an alarm's step-down.</summary>
        public static string AlarmStop(IReadOnlyCollection<string> alarmIds, int fromIndex)
        {
            var named = alarmIds.Count > 0
                ? "alarm " + string.Join(", ", alarmIds) + " fired"
                : "an alarm's step-down";
            return "warp stopped from rung " + fromIndex.ToString(CultureInfo.InvariantCulture) + ": " + named;
        }

        /// <summary>A slowdown from rung <paramref name="fromIndex"/> to <paramref name="toIndex"/> so an alarm's lead instant is not overshot.</summary>
        public static string AlarmSlowdown(double maxRate, int fromIndex, int toIndex)
        {
            return "warp slowed from rung " + fromIndex.ToString(CultureInfo.InvariantCulture)
                + " to rung " + toIndex.ToString(CultureInfo.InvariantCulture)
                + ": an alarm's lead instant allows at most "
                + maxRate.ToString("0.###", CultureInfo.InvariantCulture) + "x";
        }

        /// <summary>A warp change asked for by the command <paramref name="command"/>.</summary>
        public static string Command(string command, int requestedIndex)
        {
            return "warp set to rung " + requestedIndex.ToString(CultureInfo.InvariantCulture)
                + " by command " + command;
        }
    }
}
