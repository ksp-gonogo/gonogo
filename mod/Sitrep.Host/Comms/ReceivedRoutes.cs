using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// The route the active craft's samples were taking when the newest of them
    /// to reach each command centre was sent: the game's route as that centre
    /// has learned it.
    ///
    /// <para>A centre learns which route the craft's signal takes from the
    /// signal itself, so a route the game took at UT <c>t</c> reaches the centre
    /// at <c>t</c> plus that route's own signal delay, the same time the first
    /// sample sent over it arrives. A relay destroyed far from the centre, or a
    /// reroute, is not known there any sooner. When the game has no route, the
    /// craft's last samples are still arriving over the one it had, so the loss
    /// reaches the centre when the last of them does.</para>
    ///
    /// <para>Bounded by one signal delay of looks per centre: once a route has
    /// reached a centre, everything taken before it is dropped.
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

        private sealed class Centre
        {
            public string? Craft;
            public readonly List<Taken> Taken = new List<Taken>();
            public IReadOnlyList<CommsHop>? Latest;
            public PlacedRoute? LatestPlaced;
            public bool LatestRadioRead;
            public double LatestSeconds;
            public bool Heard;
            public bool Routed;
        }

        private readonly Dictionary<string, Centre> _centres = new Dictionary<string, Centre>(StringComparer.Ordinal);

        /// <summary>
        /// Notes the route the game has from <paramref name="craft"/> to
        /// <paramref name="centre"/> at <paramref name="ut"/>, or null for none,
        /// and returns the route that has reached the centre by then, or null
        /// when none has.
        /// </summary>
        /// <param name="lightFactor">What a real signal delay is multiplied by, or zero or less where no delay is applied: see <see cref="DeliveryInputs.LightFactor"/>.</param>
        /// <param name="placed">The route with where its hops' ends were, when the same route is known with positions. Its hops are the ones <paramref name="route"/> lists.</param>
        /// <param name="radioRead">Whether the game had a radio aboard the craft to read at <paramref name="ut"/>, which a destroyed craft has not.</param>
        public IReadOnlyList<CommsHop>? Note(string centre, string craft, double ut, IReadOnlyList<CommsHop>? route, double lightFactor, PlacedRoute? placed = null, bool radioRead = true)
        {
            if (!_centres.TryGetValue(centre, out var held))
            {
                held = new Centre();
                _centres[centre] = held;
            }
            if (held.Craft != craft)
            {
                // Another craft's route says nothing of this one's.
                held.Craft = craft;
                held.Taken.Clear();
                held.Latest = null;
                held.LatestPlaced = null;
                held.LatestRadioRead = false;
                held.LatestSeconds = 0.0;
                held.Heard = false;
                held.Routed = false;
            }

            // Every look, not every change: the hops lengthen and shorten as the craft moves, and the centre is owed the lengths its samples were sent over.
            var seconds = route == null ? held.LatestSeconds : SecondsOver(route, lightFactor, held.LatestSeconds);
            held.LatestSeconds = seconds;
            held.Taken.Add(new Taken(ut + seconds, route, placed != null && ReferenceEquals(placed.Hops, route) ? placed : null, radioRead));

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
                held.Heard = true;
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
            _centres.TryGetValue(centre, out var held) && held.Craft == craft ? held.LatestPlaced : null;

        /// <summary>
        /// The signal delay in seconds of the route the game has from
        /// <paramref name="craft"/> that has reached <paramref name="centre"/>,
        /// or null when no route has reached it, the newest news is that the game
        /// has none, or the centre was last told of another craft.
        /// </summary>
        public double? OpenSeconds(string centre, string craft) =>
            _centres.TryGetValue(centre, out var held) && held.Craft == craft && held.Latest != null ? held.LatestSeconds : (double?)null;

        /// <summary>
        /// Whether nothing of the craft has yet reached <paramref name="centre"/>
        /// over any route, so a null from <see cref="Note"/> means the news is
        /// still crossing and not that the craft has no route.
        /// </summary>
        public bool AwaitingFirst(string centre) => _centres.TryGetValue(centre, out var held) && !held.Heard;

        /// <summary>
        /// Whether the first route of the craft's is still crossing to
        /// <paramref name="centre"/>, whatever else has been noted of it: a look
        /// that found no route just before says nothing the centre can have
        /// heard either.
        /// </summary>
        public bool FirstRouteCrossing(string centre) =>
            _centres.TryGetValue(centre, out var held) && !held.Routed && held.Taken.Exists(taken => taken.Route != null);

        /// <summary>
        /// Whether a route of the craft's has reached <paramref name="centre"/>
        /// and the newest news to reach it since is that the game has none: the
        /// centre has learned that the route it was hearing the craft over is
        /// gone.
        /// </summary>
        public bool Lost(string centre) => _centres.TryGetValue(centre, out var held) && held.Routed && held.Latest == null;

        /// <summary>
        /// Whether the route is <see cref="Lost"/> and the craft had no radio to
        /// read either by the newest news to reach <paramref name="centre"/>, as
        /// when it was destroyed: no later reading of its link will come.
        /// </summary>
        public bool LostWithItsRadio(string centre) => Lost(centre) && !_centres[centre].LatestRadioRead;

        /// <summary>Forgets every route, for a timeline the routes were not taken on.</summary>
        public void Clear() => _centres.Clear();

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
