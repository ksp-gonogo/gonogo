using System;
using System.Collections.Generic;
using System.Linq;
using Gonogo.KSP.CurrencyDelay;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// The one place capture passes the game's career-wide lists through
    /// <see cref="HomeNews"/>, so that what a craft did is in no Topic until the
    /// news could have reached home. Holds the ledger of the loaded game, which
    /// <c>HomeNewsScenario</c> keeps in the save.
    ///
    /// <para>While signal delay is on, the lists are null before that scenario
    /// has loaded the game, so nothing is published that may still have to be
    /// held. With it off they are the game's own. Game thread only.</para>
    /// </summary>
    internal static class HomeNewsFeed
    {
        private static HomeNews _news = new HomeNews();
        private static WeakReference? _game;
        private static Dictionary<string, string> _aboardNow = new Dictionary<string, string>();
        private static int _aboardFrame = -1;

        /// <summary>
        /// Whether anything can be held, which is while signal delay is on and
        /// something can say when a craft has been heard from.
        /// </summary>
        internal static bool Delayed => KscDelayPolicy.Enabled(CommsCoreUplink.SignalDelayConfig) && HomeCraftViews.IsBound;

        private static bool Ready => _game?.Target is object game && ReferenceEquals(game, HighLogic.CurrentGame);

        /// <summary>
        /// Takes up <paramref name="game"/>'s ledger. A scene change keeps the one
        /// in memory; a quickload, a revert or another save replaces it with
        /// what that save holds.
        /// </summary>
        internal static void Load(Game game, byte[]? saved)
        {
            if (_game?.Target is object current && ReferenceEquals(current, game))
            {
                return;
            }
            _news = new HomeNews();
            _game = new WeakReference(game);
            if (saved != null)
            {
                _news.Load(saved);
            }
        }

        internal static byte[]? Save() => Ready ? _news.Save(list => GonogoLog.Error("home-news", "the list '" + list + "' holds a value that cannot be saved, so what is held of it is lost on a load")) : null;

        internal static void Recovered(string vesselId) => _news.Recovered(vesselId);

        internal static void ScienceFrom(string subjectId, string vesselId) => _news.ScienceFrom(subjectId, vesselId);

        internal static List<object?>? CrewRoster(List<object?>? rows, double ut) =>
            Through(rows, list => _news.CrewRoster(list, Aboard(), ut, Reach()));

        internal static int ActiveCrew(int gameCount) => Delayed ? _news.ActiveCrew(gameCount) : gameCount;

        internal static List<object?>? ScienceArchive(List<object?>? rows, double ut) =>
            Through(rows, list => _news.ScienceArchive(list, FlownId(), ut, Reach()));

        internal static Dictionary<string, object?>? Mission(Dictionary<string, object?>? mission, double ut) =>
            Through(mission, row => _news.Mission(row, FlownId(), ut, Reach()));

        internal static IReadOnlyList<Dictionary<string, object?>>? List(string listId, IReadOnlyList<HomeNewsRow> rows, double ut)
        {
            if (Ready)
            {
                return _news.List(listId, rows, ut, Reach());
            }
            return Delayed ? null : rows.Select(row => row.Value).ToList();
        }

        /// <summary>The craft a kerbal is aboard, from one walk of the craft each frame however many kerbals are asked about.</summary>
        internal static string? CraftAboard(string kerbalName)
        {
            if (_aboardFrame != Time.frameCount)
            {
                _aboardNow = Aboard();
                _aboardFrame = Time.frameCount;
            }
            return _aboardNow.TryGetValue(kerbalName, out var craft) ? craft : null;
        }

        private static T? Through<T>(T? fromGame, Func<T, T?> hold)
            where T : class
        {
            if (fromGame == null)
            {
                return null;
            }
            if (Ready)
            {
                // Run with delay off too, so that whatever was held is dropped
                return hold(fromGame);
            }
            return Delayed ? null : fromGame;
        }

        private static HomeReach Reach()
        {
            var config = CommsCoreUplink.SignalDelayConfig;
            return new HomeReach(
                vesselId => KscLightTime.ScienceSecondsToHome(vesselId, config),
                HomeCraftViews.Of,
                Delayed);
        }

        /* A mission can fail because the craft was destroyed, so the wreck still answers for what changes until the player leaves it. */
        private static string? FlownId()
        {
            if (!HighLogic.LoadedSceneIsFlight)
            {
                return null;
            }
            var active = ActiveVesselScope.Current;
            return active != null ? active.id.ToString() : ActiveVesselScope.DestroyedActiveId;
        }

        private static Dictionary<string, string> Aboard()
        {
            var aboard = new Dictionary<string, string>(StringComparer.Ordinal);
            var vessels = FlightGlobals.Vessels;
            if (vessels == null)
            {
                return aboard;
            }
            foreach (var vessel in vessels)
            {
                if (vessel == null)
                {
                    continue;
                }
                var id = vessel.id.ToString();
                foreach (var kerbal in vessel.GetVesselCrew())
                {
                    if (kerbal != null)
                    {
                        aboard[kerbal.name] = id;
                    }
                }
            }
            return aboard;
        }
    }
}
