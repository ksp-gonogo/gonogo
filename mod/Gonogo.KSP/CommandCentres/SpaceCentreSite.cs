using System;
using Sitrep.Host.CommandCentres;

namespace Gonogo.KSP.CommandCentres
{
    /// <summary>
    /// Where the space centre stands, which is the game's own answer to where the
    /// career is run from, or null while nothing in the game says.
    ///
    /// <para>The game's own reading comes first, and the last one is kept for the
    /// times the game has none to give, since the space centre does not move
    /// within a save. Until there has been one, the place is read from where
    /// the space centre's scenery is placed on its body.</para>
    /// </summary>
    internal static class SpaceCentreSite
    {
        private static readonly SpaceCentreLook Shared = new SpaceCentreLook(Started, Placed, VesselListWatch.RealNow);

        /// <summary>Main thread only. Reads the game again on every call, so a caller that got null asks again.</summary>
        public static SurfaceSite? Current() => Shared.Read();

        /// <summary>The position the game's space centre reports, or null while it has not worked one out.</summary>
        internal static SurfaceSite? Started()
        {
            /*
             * SpaceCenter.Awake publishes Instance, and SpaceCenter.Start is what
             * fills in the body and then the coordinates read from it. Until Start
             * has run both coordinates are zero, which is a real place and not the
             * space centre, so the body is the sign that they have been read. A
             * coordinate test would refuse a planet pack whose space centre stands
             * at zero, zero.
             */
            var centre = SpaceCenter.Instance;
            if (centre == null || centre.cb == null)
            {
                return null;
            }

            var latitude = centre.Latitude;
            var longitude = centre.Longitude;
            return IsReal(latitude) && IsReal(longitude) ? new SurfaceSite(latitude, longitude) : (SurfaceSite?)null;
        }

        /// <summary>
        /// Where the space centre's scenery is placed, read off the objects
        /// themselves whether or not they have ever been switched on, or null when
        /// none is found.
        /// </summary>
        private static SurfaceSite? Placed()
        {
            /*
             * The component sits under scenery the game leaves switched off until
             * its planet's surface is first drawn. A game resumed straight into a
             * flight far from that planet has an Instance that never starts, for
             * the whole session. The scenery is still placed, by a direction from
             * the body's centre that is plain data on its PQSCity.
             */
            var bodies = FlightGlobals.Bodies;
            if (bodies == null)
            {
                return null;
            }

            // FindObjectsOfTypeAll also returns objects that are switched off, which FindObjectsOfType does not.
            foreach (var centre in UnityEngine.Resources.FindObjectsOfTypeAll<SpaceCenter>())
            {
                if (centre == null)
                {
                    continue;
                }

                PQSCity? city = null;
                CelestialBody? body = null;
                for (var at = centre.transform; at != null && body == null; at = at.parent)
                {
                    if (city == null)
                    {
                        city = at.GetComponent<PQSCity>();
                    }
                    body = at.GetComponent<CelestialBody>();
                }

                // A prefab copy of the scenery hangs under no body in the game, and is passed over here.
                if (city == null || body == null || !bodies.Contains(body))
                {
                    continue;
                }

                // Scenery not placed by a direction keeps the field's default, which points nowhere meant.
                if (!(city.repositionToSphere || city.repositionToSphereSurface))
                {
                    continue;
                }

                var radial = city.repositionRadial;
                var site = FromRadial(radial.x, radial.y, radial.z);
                if (site.HasValue)
                {
                    return site;
                }
            }

            return null;
        }

        /// <summary>
        /// The place on a body that lies in the direction (<paramref name="x"/>,
        /// <paramref name="y"/>, <paramref name="z"/>) from its centre, in the
        /// body's own frame as the game keeps it: y through the north pole, x
        /// through latitude and longitude zero. Null for a direction of no length
        /// or one that is not a number.
        /// </summary>
        internal static SurfaceSite? FromRadial(double x, double y, double z)
        {
            var length = Math.Sqrt((x * x) + (y * y) + (z * z));
            if (!IsReal(length) || length <= 0.0)
            {
                return null;
            }

            const double degrees = 180.0 / Math.PI;
            return new SurfaceSite(Math.Asin(y / length) * degrees, Math.Atan2(z, x) * degrees);
        }

        private static bool IsReal(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    }

    /// <summary>
    /// One reader's view of where the space centre stands: the last position the
    /// game's space centre reported, else where its scenery is placed, else null.
    /// </summary>
    internal sealed class SpaceCentreLook
    {
        /// <summary>Looking over every loaded object is not a per-tick read, and the scenery is placed once.</summary>
        internal const double SecondsBetweenLooks = 5.0;

        private readonly Func<SurfaceSite?> _started;
        private readonly Func<SurfaceSite?> _placed;
        private readonly Func<double> _now;

        private SurfaceSite? _lastStarted;
        private SurfaceSite? _lastPlaced;
        private double _lookAgainAt = double.NegativeInfinity;

        /// <param name="started">The position the game's space centre reports, or null while it has none.</param>
        /// <param name="placed">Where the space centre's scenery is placed, or null when none is found.</param>
        /// <param name="now">A monotonic clock in seconds.</param>
        public SpaceCentreLook(Func<SurfaceSite?> started, Func<SurfaceSite?> placed, Func<double> now)
        {
            _started = started ?? throw new ArgumentNullException(nameof(started));
            _placed = placed ?? throw new ArgumentNullException(nameof(placed));
            _now = now ?? throw new ArgumentNullException(nameof(now));
        }

        /// <summary>A read that throws counts as no answer, and the next call reads again.</summary>
        public SurfaceSite? Read()
        {
            try
            {
                var started = _started();
                if (started.HasValue)
                {
                    _lastStarted = started;
                }
            }
            catch (Exception)
            {
                // An unreadable space centre keeps the last reading, as an absent one does.
            }

            if (_lastStarted.HasValue)
            {
                return _lastStarted;
            }

            var now = _now();
            if (!_lastPlaced.HasValue && now >= _lookAgainAt)
            {
                _lookAgainAt = now + SecondsBetweenLooks;
                try
                {
                    _lastPlaced = _placed();
                }
                catch (Exception)
                {
                    // Scenery that cannot be read places no space centre, and a later look tries again.
                }
            }

            return _lastPlaced;
        }
    }
}
