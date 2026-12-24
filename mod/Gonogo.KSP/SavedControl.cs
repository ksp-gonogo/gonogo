using System.Collections.Generic;
using CommNet;

namespace Gonogo.KSP
{
    /// <summary>One part of a craft on rails that can control it, as it was saved.</summary>
    internal struct SavedControlPart
    {
        /// <summary>Whether this is an external seat, which takes its answer from its occupant alone.</summary>
        public bool Seat;
        /// <summary>Whether the craft holds some of everything the part runs on.</summary>
        public bool Supplied;
        public bool Hibernating;
        public int MinimumCrew;
        public int Seats;
        public bool RequiresPilot;
        public bool RemoteControl;
        public bool RequiresTelemetry;
        /// <summary>Those aboard who are not tourists.</summary>
        public int Crew;
        /// <summary>Those of <see cref="Crew"/> who are fit to act.</summary>
        public int ActiveCrew;
        /// <summary>Those aboard who are fit to act and have the skill of full control.</summary>
        public int Pilots;
        /// <summary>Whether whoever is in the seat is fit to act, tourist or not.</summary>
        public bool OccupantActive;
    }

    /// <summary>
    /// The control the game would give a craft on rails if it were loaded. The game
    /// works a craft's control out from its loaded parts alone and saves the last
    /// answer, which says nothing for a craft it has never loaded and does not
    /// follow a link that came or went since. The rule is that of the game's own
    /// <c>ModuleCommand</c> and <c>KerbalSeat</c>.
    /// </summary>
    internal static class SavedControl
    {
        /// <summary>The best control any of <paramref name="parts"/> gives, and none for a craft without such a part.</summary>
        /// <param name="connected">Whether the craft has a link to a command centre or a crewed control point.</param>
        /// <param name="signalRequired">Whether the save gives a probe core no control at all without a link.</param>
        public static VesselControlState Of(IEnumerable<SavedControlPart> parts, bool connected, bool signalRequired)
        {
            var best = VesselControlState.None;
            foreach (var part in parts)
            {
                var state = part.Seat ? OfSeat(part) : OfCommand(part, connected, signalRequired);
                if (state > best)
                {
                    best = state;
                }
            }
            return best;
        }

        private static VesselControlState OfSeat(SavedControlPart seat)
        {
            if (!seat.OccupantActive)
            {
                return VesselControlState.None;
            }
            return seat.Pilots > 0 ? VesselControlState.KerbalFull : VesselControlState.KerbalPartial;
        }

        private static VesselControlState OfCommand(SavedControlPart part, bool connected, bool signalRequired)
        {
            var crewed = part.MinimumCrew > 0;
            if (!part.Supplied)
            {
                return crewed ? VesselControlState.Kerbal : VesselControlState.Probe;
            }
            if (part.ActiveCrew < part.MinimumCrew)
            {
                return VesselControlState.Kerbal;
            }

            var lacksPilot = part.RequiresPilot && part.Pilots == 0 && part.Seats > 0;
            if (lacksPilot && (!connected || !part.RemoteControl))
            {
                return VesselControlState.KerbalPartial;
            }
            if (!connected && part.Crew == 0)
            {
                if (signalRequired || !part.RemoteControl)
                {
                    return VesselControlState.Probe;
                }
                if (part.RequiresTelemetry)
                {
                    return VesselControlState.ProbePartial;
                }
            }
            if (part.Hibernating)
            {
                return crewed ? VesselControlState.KerbalPartial : VesselControlState.ProbePartial;
            }
            return crewed ? VesselControlState.KerbalFull : VesselControlState.ProbeFull;
        }
    }
}
