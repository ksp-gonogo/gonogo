using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text;
using System.Threading;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;

namespace Sitrep.Host
{
    /// <summary>
    /// Connections standing at a command centre that no longer exists, as when the
    /// flight is reverted to before the craft was launched. Nothing is timed to such a
    /// centre, so a connection left there would be sent only the Topics that carry no
    /// delay. Its choice is dropped and it is told so, as if it had chosen a centre that
    /// is not there.
    /// </summary>
    public sealed partial class ChannelEngine
    {
        /// <summary>
        /// How long a chosen centre stays off the list before it is taken as gone, in real
        /// time because the game's clock stands still in the editor. A craft can drop out
        /// for a few ticks while a scene settles.
        /// </summary>
        internal TimeSpan CentreGoneAfter { get; set; } = TimeSpan.FromSeconds(5);

        /// <summary>
        /// How many ticks in a row must also have found it missing, so one long stall of
        /// the game between two ticks is not read as a long absence.
        /// </summary>
        private const int CentreGoneAfterTicks = 5;

        /// <summary>
        /// Courier thread: each chosen centre missing from the list, with the stopwatch
        /// timestamp and the count of ticks since it was first missed, and the loss of the
        /// craft it was, where that is why it is missing. The loss is kept here because the
        /// engine forgets it as soon as another craft is flown.
        /// </summary>
        private readonly Dictionary<string, (long Since, int Ticks, DepartedCraft? Lost)> _missingCentres = new Dictionary<string, (long, int, DepartedCraft?)>(StringComparer.Ordinal);

        /// <summary>
        /// Main thread: every place the game lists now, active or not, or null when that
        /// cannot be known this tick.
        /// </summary>
        private HashSet<string>? CaptureListedCentresOnMain()
        {
            try
            {
                return _homeReadable() ? _commandCentres.ListedIds() : null;
            }
            catch (Exception)
            {
                // The capture of the active centres reads the same sources and reports what they throw.
                return null;
            }
        }

        /// <summary>
        /// Courier thread, once per tick after the ledger is written: releases every
        /// connection whose chosen centre has gone. A centre that is listed but not active
        /// keeps its connections, whose commands still leave from it.
        ///
        /// <para>A connection aboard a craft that was lost has been told so already, and
        /// home has not until the craft's delay has passed. Released before then it would
        /// be shown the craft flying again, so it is released once the loss is due at home.</para>
        /// </summary>
        private void ReleaseSessionsAtGoneCentres(TickJob tick)
        {
            if (tick.GameLoading || _worldWait == WorldWait.Loading)
            {
                _missingCentres.Clear();
                return;
            }
            var listed = tick.ListedCentreIds;
            if (listed == null)
            {
                return;
            }
            // No centre anywhere is a game that is not running, which says nothing about one craft.
            if (listed.Count == 0)
            {
                _missingCentres.Clear();
                return;
            }

            HashSet<string>? missing = null;
            foreach (var session in _sessions.Values)
            {
                var chosen = session.ChosenVantage;
                if (chosen != null && !listed.Contains(chosen))
                {
                    missing ??= new HashSet<string>(StringComparer.Ordinal);
                    missing.Add(chosen);
                }
            }
            foreach (var back in _missingCentres.Keys.Where(id => missing == null || !missing.Contains(id)).ToArray())
            {
                _missingCentres.Remove(back);
            }
            if (missing == null)
            {
                return;
            }

            var now = Stopwatch.GetTimestamp();
            foreach (var centre in missing)
            {
                var (since, ticks, lost) = _missingCentres.TryGetValue(centre, out var held) ? held : (now, 0, null);
                ticks++;
                if (_departedCraft != null && centre == "vessel:" + _departedCraft.VesselId)
                {
                    lost = _departedCraft;
                }
                if (ticks < CentreGoneAfterTicks || Elapsed(since, now) < CentreGoneAfter || IsLossOnItsWayHome(lost))
                {
                    _missingCentres[centre] = (since, ticks, lost);
                    continue;
                }
                _missingCentres.Remove(centre);
                ReleaseSessionsAt(centre);
            }
        }

        /// <summary>Whether home has still to hear of <paramref name="lost"/>. A home that was no centre when the craft was last measured never will, and is sent none of its readings either.</summary>
        private bool IsLossOnItsWayHome(DepartedCraft? lost)
        {
            if (lost == null)
            {
                return false;
            }
            var due = LossDueAt(lost, _freshConnectionVantage);
            return !double.IsInfinity(due) && _clock.Now() < due;
        }

        /// <summary>Courier thread, when the craft just gone turns out to have been recovered, which home knows at once.</summary>
        private void ForgetLossesOnTheirWayHome()
        {
            foreach (var centre in _missingCentres.Keys.ToArray())
            {
                var (since, ticks, _) = _missingCentres[centre];
                _missingCentres[centre] = (since, ticks, null);
            }
        }

        private void ReleaseSessionsAt(string centre)
        {
            foreach (var session in _sessions.Values)
            {
                var chosen = session.ChosenVantage;
                // The exchange leaves alone a choice made on the socket thread since the line above.
                if (chosen != centre || Interlocked.CompareExchange(ref session.ChosenVantage, null, chosen) != chosen)
                {
                    continue;
                }
                SendUnknownVantage(session, centre);
                ResubscribeAll(session);
            }
        }

        /// <summary>Tells a connection that <paramref name="centreId"/> is not a place it can stand.</summary>
        private static void SendUnknownVantage(ClientSession session, string centreId)
        {
            var error = new ErrorMsg
            {
                Code = FaultCode.UnknownVantage,
                Message = $"'{centreId}' is not an active command centre",
            };
            session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteErrorMsg(error)));
        }
    }
}
