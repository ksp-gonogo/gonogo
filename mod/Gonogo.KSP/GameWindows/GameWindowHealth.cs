using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;

namespace Gonogo.KSP.GameWindows
{
    /// <summary>What the window mirror reports about the hooks that did not fit the game.</summary>
    internal static class GameWindowHealth
    {
        public static UplinkHealth Of(IReadOnlyList<Hook> leftOut)
        {
            if (leftOut.Count == 0) return UplinkHealth.Healthy;
            return UplinkHealth.Degraded(
                Sentence(leftOut) + " on this version of the game",
                leftOut.Select(h => h.Area).Distinct().Select(area => new UplinkHealthFact(area, "Not mirrored")).ToList());
        }

        private static string Sentence(IReadOnlyList<Hook> leftOut)
        {
            if (leftOut.Count(h => h.Reach == HookReach.SomeOpeners) > 1) return "Game windows cannot be mirrored";
            return leftOut.Any(h => h.Reach != HookReach.Control)
                ? "Some game windows cannot be mirrored"
                : "Mirrored game windows may be incomplete";
        }
    }
}
