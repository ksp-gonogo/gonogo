using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// The route each craft's samples were taking when the newest of them to
    /// reach each command centre was sent: the game's route as that centre has
    /// learned it. Kept for every craft, so the route of one put on screen is
    /// known as it was one delay before.
    ///
    /// <para>A centre learns which route the craft's signal takes from the
    /// signal itself, so a route the game took at UT <c>t</c> reaches the centre
    /// at <c>t</c> plus that route's own signal delay, the same time the first
    /// sample sent over it arrives. A relay destroyed far from the centre, or a
    /// reroute, is not known there any sooner. When the game has no route, the
    /// craft's last samples are still arriving over the one it had, so the loss
    /// reaches the centre when the last of them does.</para>
    ///
    /// <para>What is asked of a centre alone is asked of the craft
    /// <see cref="Note"/> last named there, which is the active one.</para>
    ///
    /// <para>Bounded by one signal delay of notes per centre and craft: once a
    /// route has reached a centre, everything taken before it is dropped.
    /// Courier-thread-only.</para>
    /// </summary>
    internal sealed class ReceivedRoutes
    {
        private readonly struct Taken
        {
            public Taken(double revealUt, IReadOnlyList<CommsHop>? route, PlacedRoute? placed, bool radioRead)
            {
                RevealUt = revealUt;
                Route = route;
                Placed = placed;
                RadioRead = radioRead;
            }

            public double RevealUt { get; }

            public IReadOnlyList<CommsHop>? Route { get; }

            public PlacedRoute? Placed { get; }

            public bool RadioRead { get; }
        }

        private sealed class Heard
        {
            public readonly List<Taken> Taken = new List<Taken>();
            public IReadOnlyList<CommsHop>? Latest;
            public PlacedRoute? LatestPlaced;
            public bool LatestRadioRead;
            public double LatestSeconds;
            public bool Any;
            public bool Routed;

            /// <summary>How many looks found no route before one ever did.</summary>
            public int LooksBeforeAnyRoute;
        }

        private readonly Dictionary<(string Centre, string Craft), Heard> _heard = new Dictionary<(string Centre, string Craft), Heard>();

        /// <summary>The craft last noted as the active one, by centre.</summary>
        private readonly Dictionary<string, string> _active = new Dictionary<string, string>(StringComparer.Ordinal);

        private Heard? OfActive(string centre) =>
            _active.TryGetValue(centre, out var craft) && _heard.TryGetValue((centre, craft), out var held) ? held : null;

        /// <summary>
        /// Notes the route the game has from the active craft, <paramref name="craft"/>, to
        /// <paramref name="centre"/> at <paramref name="ut"/>, or null for none,
        /// and returns the route that has reached the centre by then, or null
        /// when none has.
        /// </summary>
        /// <param name="lightFactor">What a real signal delay is multiplied by, or zero or less where no delay is applied: see <see cref="DeliveryInputs.LightFactor"/>.</param>
        /// <param name="placed">The route with where its hops' ends were, when the same route is known with positions. Its hops are the ones <paramref name="route"/> lists.</param>
        /// <param name="radioRead">Whether the game had a radio aboard the craft to read at <paramref name="ut"/>, which a destroyed craft has not.</param>
        /// <param name="settling">Whether the game's links are still coming up after a load, when a craft with no route has not lost it: what was noted before stands.</param>
        public IReadOnlyList<CommsHop>? Note(string centre, string craft, double ut, IReadOnlyList<CommsHop>? route, double lightFactor, PlacedRoute? placed = null, bool radioRead = true, bool settling = false)
        {
            _active[centre] = craft;
            return Take(centre, craft, ut, route, lightFactor, placed, radioRead, settling, false);
        }

        /// <summary>Notes the route the game has from a craft that is not the active one, or null for none.</summary>
        public void NoteOther(string centre, string craft, double ut, PlacedRoute? placed, double lightFactor) =>
            Take(centre, craft, ut, placed?.Hops, lightFactor, placed, true, false, true);

        /// <summary>Forgets every craft <paramref name="present"/> does not hold.</summary>
        public void KeepOnly(Predicate<string> present)
        {
            var gone = new List<(string, string)>();
            foreach (var key in _heard.Keys)
            {
                if (!present(key.Craft))
                {
                    gone.Add(key);
                }
            }
            foreach (var key in gone)
            {
                _heard.Remove(key);
            }
        }

        private IReadOnlyList<CommsHop>? Take(
            string centre, string craft, double ut, IReadOnlyList<CommsHop>? route, double lightFactor, PlacedRoute? placed, bool radioRead, bool settling, bool others)
        {
            if (!_heard.TryGetValue((centre, craft), out var held))
            {
                held = new Heard();
                _heard[(centre, craft)] = held;
            }

            if (KnownFromTheLoad(held, ut, placed, others))
            {
                // Reaches the centre at once and also as its samples will, so the first look after it finds it there.
                held.Taken.Clear();
                held.Taken.Add(new Taken(ut, route, placed, radioRead));
            }
            if (route != null || !settling || !(held.Any || held.Taken.Count > 0))
            {
                // Every look, not every change: the hops lengthen and shorten as the craft moves, and the centre is owed the lengths its samples were sent over.
                var seconds = route == null ? held.LatestSeconds : SecondsOver(route, lightFactor, held.LatestSeconds);
                held.LatestSeconds = seconds;
                held.Taken.Add(new Taken(ut + seconds, route, placed != null && ReferenceEquals(placed.Hops, route) ? placed : null, radioRead));
            }

            if (route == null && !settling && !held.Routed && !held.Taken.Exists(taken => taken.Route != null))
            {
                held.LooksBeforeAnyRoute++;
            }

            var reached = -1;
            for (var i = 0; i < held.Taken.Count; i++)
            {
                if (held.Taken[i].RevealUt <= ut)
                {
                    reached = i;
                }
            }
            if (reached >= 0)
            {
                held.Latest = held.Taken[reached].Route;
                held.LatestPlaced = held.Taken[reached].Placed;
                held.LatestRadioRead = held.Taken[reached].RadioRead;
                held.Any = true;
                held.Routed |= held.Latest != null;
                held.Taken.RemoveRange(0, reached);
            }
            return held.Latest;
        }

        /// <summary>
        /// The route that has reached <paramref name="centre"/> with where its hops' ends were
        /// when it was taken, or null when none has or its positions were not given.
        /// </summary>
        public PlacedRoute? PlacedOf(string centre, string craft) =>
            _heard.TryGetValue((centre, craft), out var held) ? held.LatestPlaced : null;

        /// <summary>
        /// The signal delay in seconds of the route the game has from
        /// <paramref name="craft"/> that has reached <paramref name="centre"/>,
        /// or null when no route has reached it or the newest news is that the game
        /// has none.
        /// </summary>
        public double? OpenSeconds(string centre, string craft) =>
            _heard.TryGetValue((centre, craft), out var held) && held.Latest != null ? held.LatestSeconds : (double?)null;

        /// <summary>
        /// The route the game has from <paramref name="craft"/> that has reached
        /// <paramref name="centre"/>, or null when none has or the newest news is
        /// that the game has none.
        /// </summary>
        public IReadOnlyList<CommsHop>? OpenRoute(string centre, string craft) =>
            _heard.TryGetValue((centre, craft), out var held) ? held.Latest : null;

        /// <summary>
        /// Whether <paramref name="centre"/> knows that <paramref name="craft"/> has
        /// no route to it, or null when the game has never been seen to have one,
        /// which only the game itself can answer. A lost route is known when the loss
        /// reaches the centre, and a regained one when the route does. While the first
        /// route is crossing, a craft that had been without one is still known to have
        /// none. One look without a route is not enough to say so: a craft just put on
        /// screen can be read before its radio is up.
        /// </summary>
        public bool? KnownToHaveNone(string centre, string craft)
        {
            if (!_heard.TryGetValue((centre, craft), out var held))
            {
                return null;
            }
            if (held.Routed)
            {
                return held.Latest == null;
            }
            return held.Taken.Exists(taken => taken.Route != null) ? held.LooksBeforeAnyRoute > 1 : (bool?)null;
        }

        /// <summary>
        /// Whether nothing of the craft has yet reached <paramref name="centre"/>
        /// over any route, so a null from <see cref="Note"/> means the news is
        /// still crossing and not that the craft has no route.
        /// </summary>
        public bool AwaitingFirst(string centre) => OfActive(centre) is { Any: false };

        /// <summary>
        /// Whether the first route of the craft's is still crossing to
        /// <paramref name="centre"/>, whatever else has been noted of it: a look
        /// that found no route just before says nothing the centre can have
        /// heard either.
        /// </summary>
        public bool FirstRouteCrossing(string centre) =>
            OfActive(centre) is { Routed: false } held && held.Taken.Exists(taken => taken.Route != null);

        /// <summary>
        /// Whether a route of the craft's has reached <paramref name="centre"/>
        /// and the newest news to reach it since is that the game has none: the
        /// centre has learned that the route it was hearing the craft over is
        /// gone.
        /// </summary>
        public bool Lost(string centre) => OfActive(centre) is { Routed: true, Latest: null };

        /// <summary>
        /// Whether the route is <see cref="Lost"/> and the craft had no radio to
        /// read either by the newest news to reach <paramref name="centre"/>, as
        /// when it was destroyed: no later reading of its link will come.
        /// </summary>
        public bool LostWithItsRadio(string centre) => Lost(centre) && OfActive(centre) is { LatestRadioRead: false };

        /// <summary>When the game being played was loaded, or null where its past is here.</summary>
        private double? _loadedUt;
        private int _settledLooks;
        private bool _othersOfThisGame;
        private bool _othersTaken;

        /// <summary>
        /// Forgets every route and every save, for a game loaded at
        /// <paramref name="ut"/> with none of its past here. How far away its craft are
        /// can be worked out from the game itself, so the route each is first found
        /// with counts as known to every centre at once. The craft's own readings
        /// still have to cross.
        /// </summary>
        public void StartAfresh(double ut)
        {
            Clear();
            _loadedUt = ut;
            _settledLooks = 0;
            _othersOfThisGame = false;
            _othersTaken = false;
        }

        /// <summary>
        /// Notes that a look has been taken of every centre. The routes the loaded
        /// game had are those found by the second look after its links have come up,
        /// since the first can come before the game's routes have been read. A route
        /// found later is one the craft has gained since.
        /// </summary>
        public void EndLook(bool settling)
        {
            if (!settling)
            {
                _settledLooks++;
            }
        }

        /// <summary>
        /// Notes that a whole set of routes of every craft but the active one has been
        /// taken. Those are read less often than the active craft's, so the first set
        /// with a route read since the load is the loaded game's.
        /// </summary>
        public void EndOthers() => _othersTaken |= _othersOfThisGame;

        /// <summary>Whether <paramref name="placed"/> is the first route found for a craft of the game just loaded. One read before the load is the last game's.</summary>
        private bool KnownFromTheLoad(Heard held, double ut, PlacedRoute? placed, bool others)
        {
            if (placed == null || !(_loadedUt is double loaded) || placed.Ut < loaded || placed.Ut > ut)
            {
                return false;
            }
            _othersOfThisGame |= others;
            return !held.Routed && (others ? !_othersTaken : _settledLooks < 2);
        }

        private sealed class Kept
        {
            public Kept(string save, Dictionary<(string Centre, string Craft), Heard> heard)
            {
                Save = save;
                Heard = heard;
            }

            public string Save { get; }

            public Dictionary<(string Centre, string Craft), Heard> Heard { get; }
        }

        /*
           Every autosave, quicksave and scene change keeps a copy of every
           craft's routes. 100 is over eight hours of five-minute autosaves, so
           the save a flight reverts to is still here after a long one.
        */
        internal const int MostSavesKept = 100;

        /// <summary>The routes as they stood at each of the newest <see cref="MostSavesKept"/> saves of the timeline being played, oldest first.</summary>
        private readonly List<Kept> _kept = new List<Kept>();

        /// <summary>Keeps every route as it stands now, for <see cref="GoBackTo"/> to put back when the save named <paramref name="save"/> is loaded.</summary>
        public void KeepFor(string save)
        {
            if (HasKept(save))
            {
                return;
            }
            var heard = new Dictionary<(string Centre, string Craft), Heard>();
            foreach (var entry in _heard)
            {
                heard[entry.Key] = CopyOf(entry.Value, WhereTheRouteChanges(entry.Value.Taken));
            }
            _kept.Add(new Kept(save, heard));
            if (_kept.Count > MostSavesKept)
            {
                _kept.RemoveAt(0);
            }
        }

        /// <summary>
        /// Puts back the routes as they stood at the save named
        /// <paramref name="save"/>, those still crossing included, and forgets
        /// every save made after it. Does nothing for a save nothing was kept for.
        /// </summary>
        public void GoBackTo(string? save)
        {
            var at = _kept.FindIndex(kept => kept.Save == save);
            if (at < 0)
            {
                return;
            }
            _heard.Clear();
            _active.Clear();
            _loadedUt = null;
            foreach (var entry in _kept[at].Heard)
            {
                _heard[entry.Key] = CopyOf(entry.Value, entry.Value.Taken);
            }
            _kept.RemoveRange(at + 1, _kept.Count - at - 1);
        }

        /// <summary>Whether the routes were kept for the save named <paramref name="save"/>.</summary>
        public bool HasKept(string? save) => _kept.Exists(kept => kept.Save == save);

        private static Heard CopyOf(Heard held, List<Taken> taken)
        {
            var copy = new Heard
            {
                Latest = held.Latest,
                LatestPlaced = held.LatestPlaced,
                LatestRadioRead = held.LatestRadioRead,
                LatestSeconds = held.LatestSeconds,
                Any = held.Any,
                Routed = held.Routed,
                LooksBeforeAnyRoute = held.LooksBeforeAnyRoute,
            };
            copy.Taken.AddRange(taken);
            return copy;
        }

        /// <summary>The notes that start a different route, and the newest: a look is noted every half second, too many to keep whole for each save.</summary>
        private static List<Taken> WhereTheRouteChanges(List<Taken> taken)
        {
            var changes = new List<Taken>();
            for (var i = 0; i < taken.Count; i++)
            {
                if (i == 0 || i == taken.Count - 1 || !SameRoute(taken[i - 1], taken[i]))
                {
                    changes.Add(taken[i]);
                }
            }
            return changes;
        }

        private static bool SameRoute(Taken a, Taken b)
        {
            if (a.RadioRead != b.RadioRead || a.Route?.Count != b.Route?.Count)
            {
                return false;
            }
            for (var i = 0; i < (a.Route?.Count ?? 0); i++)
            {
                if (a.Route![i].From != b.Route![i].From || a.Route[i].To != b.Route[i].To)
                {
                    return false;
                }
            }
            return true;
        }

        /// <summary>Forgets every route, and every one kept for a save, for a timeline the routes were not taken on.</summary>
        public void Clear()
        {
            _heard.Clear();
            _active.Clear();
            _kept.Clear();
            _loadedUt = null;
        }

        /// <summary>
        /// The signal delay of <paramref name="route"/>, or
        /// <paramref name="fallback"/> where its geometry is incomplete. Zero
        /// where no delay is applied.
        /// </summary>
        private static double SecondsOver(IReadOnlyList<CommsHop> route, double lightFactor, double fallback)
        {
            if (!(lightFactor > 0.0))
            {
                return 0.0;
            }
            var seconds = CentreDelay.Over(new CommsPath { Hops = new List<CommsHop>(route) }, lightFactor, "").OneWaySeconds;
            return seconds ?? fallback;
        }
    }
}
