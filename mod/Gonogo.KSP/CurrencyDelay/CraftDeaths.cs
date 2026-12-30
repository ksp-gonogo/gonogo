using System;
using System.Collections.Generic;

namespace Gonogo.KSP.CurrencyDelay
{
    /// <summary>
    /// Each craft the game has destroyed in this scene, with its route home as it
    /// stood while the craft was whole, and which craft or crew died in the last
    /// moments.
    ///
    /// <para>The game marks a craft dead and takes its link apart before it kills
    /// the crew, fails the contracts and charges for them, so by then neither the
    /// craft being flown nor its route can be read. Everything those last steps
    /// change is news from the craft that died, and is timed by what is kept
    /// here.</para>
    ///
    /// <para>Main thread only.</para>
    /// </summary>
    internal static class CraftDeaths
    {
        /// <summary>
        /// How many ticks a death goes on explaining the failures that follow it:
        /// the game reports some at the end of the frame, and some from a
        /// coroutine one frame later.
        /// </summary>
        private const int TicksExplained = 2;

        private readonly struct Death
        {
            internal Death(string vesselId, bool routed, long tick)
            {
                VesselId = vesselId;
                Routed = routed;
                Tick = tick;
            }

            internal string VesselId { get; }

            internal bool Routed { get; }

            internal long Tick { get; }
        }

        private static readonly Dictionary<string, KscDelay> Destroyed = new Dictionary<string, KscDelay>(StringComparer.Ordinal);
        private static readonly List<Death> Recent = new List<Death>();
        private static long _tick;

        /// <summary>A craft's destruction has begun. Called while the craft is whole.</summary>
        /// <param name="isCraft">False for debris, flags, asteroids and the like, whose end explains no failure.</param>
        internal static void NoteDestroyed(string vesselId, KscDelay delay, bool isCraft)
        {
            Destroyed[vesselId] = delay;
            if (isCraft)
            {
                Recent.Add(new Death(vesselId, !delay.IsUnroutable, _tick));
            }
        }

        /// <summary>A kerbal died aboard a craft that is still standing.</summary>
        internal static void NoteCrewDied(string vesselId, KscDelay delay) =>
            Recent.Add(new Death(vesselId, !delay.IsUnroutable, _tick));

        /// <summary>The route home a destroyed craft had while it was whole, or null for a craft that has not been destroyed.</summary>
        internal static KscDelay? DelayOf(string? vesselId) =>
            vesselId != null && Destroyed.TryGetValue(vesselId, out var delay) ? delay : (KscDelay?)null;

        /// <summary>
        /// The craft whose news a failure made now is: the newest death with a
        /// route home, else the craft being flown, else the newest death. Empty
        /// when nothing has just died and nothing is being flown, which makes the
        /// failure an event at home.
        /// </summary>
        /// <param name="flownId">The craft being flown, or the one the game still holds after destroying it, or empty.</param>
        internal static string SourceOfFailure(string flownId)
        {
            for (var i = Recent.Count - 1; i >= 0; i--)
            {
                if (Recent[i].Routed)
                {
                    return Recent[i].VesselId;
                }
            }
            if (flownId.Length > 0 || Recent.Count == 0)
            {
                return flownId;
            }
            return Recent[Recent.Count - 1].VesselId;
        }

        /// <summary>
        /// As <see cref="SourceOfFailure"/> for a contract that fails itself. Empty
        /// unless something has just died: a contract also ends itself over what it
        /// asks of the space programme, which is an event at home whatever is being
        /// flown.
        /// </summary>
        internal static string SourceOfContractFailure(string flownId) =>
            Recent.Count == 0 ? "" : SourceOfFailure(flownId);

        /// <summary>One frame has passed.</summary>
        internal static void Tick()
        {
            _tick++;
            Recent.RemoveAll(death => _tick - death.Tick > TicksExplained);
        }

        internal static void Clear()
        {
            Destroyed.Clear();
            Recent.Clear();
        }
    }
}
