using System;
using System.Collections.Generic;
using Sitrep.Host.Comms;

namespace Gonogo.KSP
{
    /// <summary>
    /// Where each object that has left the game would be now had it gone on as
    /// it was, for <see cref="CraftSighting.GoneSightHorizonSeconds"/> after it
    /// left. Each pass names the objects sight can place and how to place each;
    /// an object named on one pass and missing from the next has gone, and is
    /// placed by its last rule from then on. One named again is no longer gone,
    /// and one last named with no rule is not followed. A pass earlier than the
    /// last is another timeline, so nothing held is carried into it.
    /// </summary>
    internal sealed class GonePlaces
    {
        private Dictionary<string, Func<double, Vector3d?>?> _present =
            new Dictionary<string, Func<double, Vector3d?>?>(StringComparer.Ordinal);

        private readonly Dictionary<string, (Func<double, Vector3d?> Where, double GoneUt)> _gone =
            new Dictionary<string, (Func<double, Vector3d?>, double)>(StringComparer.Ordinal);

        private double _notedUt = double.NegativeInfinity;

        /// <param name="present">Every object in the game this pass, by node id, with how to place it at a given UT, or null for one not to be followed.</param>
        /// <param name="ut">The pass's UT.</param>
        internal void Note(IReadOnlyDictionary<string, Func<double, Vector3d?>?> present, double ut)
        {
            if (ut < _notedUt)
            {
                Clear();
            }
            _notedUt = ut;
            foreach (var kv in _present)
            {
                if (kv.Value != null && !present.ContainsKey(kv.Key) && !_gone.ContainsKey(kv.Key))
                {
                    _gone[kv.Key] = (kv.Value, ut);
                }
            }
            foreach (var key in new List<string>(_gone.Keys))
            {
                if (present.ContainsKey(key) || ut - _gone[key].GoneUt > CraftSighting.GoneSightHorizonSeconds)
                {
                    _gone.Remove(key);
                }
            }
            _present = new Dictionary<string, Func<double, Vector3d?>?>(StringComparer.Ordinal);
            foreach (var kv in present)
            {
                _present[kv.Key] = kv.Value;
            }
        }

        /// <summary>
        /// What <see cref="Note"/> is told of the game's vessels: each one whose
        /// orbit is known, a wreck excepted, with how to place it as it is now.
        /// Only a kind a command centre still lists after its end has a rule.
        /// </summary>
        internal static Dictionary<string, Func<double, Vector3d?>?> RulesOf(IEnumerable<Vessel> vessels)
        {
            var present = new Dictionary<string, Func<double, Vector3d?>?>(StringComparer.Ordinal);
            foreach (var vessel in vessels)
            {
                if (vessel != null && vessel.state != Vessel.State.DEAD && SightLines.OrbitKnown(vessel))
                {
                    present["vessel:" + vessel.id] = ContactPlanSource.ListedAfterItsEnd(vessel.vesselType.ToString()) ? RuleFor(vessel) : null;
                }
            }
            return present;
        }

        /// <summary>
        /// A vessel that is landed, in an atmosphere or on an orbit that meets
        /// the ground is placed where it is over its body, turning with it: it
        /// cannot go on round. Any other goes on along the orbit it was on. The
        /// values are copied, since the game drops the vessel and reuses nothing
        /// of it.
        /// </summary>
        private static Func<double, Vector3d?>? RuleFor(Vessel vessel)
        {
            var orbit = vessel.orbitDriver != null ? vessel.orbitDriver.orbit : null;
            var body = orbit?.referenceBody;
            if (orbit == null || body == null)
            {
                return null;
            }
            if (vessel.LandedOrSplashed || orbit.PeR < body.Radius || (body.atmosphere && vessel.altitude < body.atmosphereDepth))
            {
                double latitude = vessel.latitude, longitude = vessel.longitude, altitude = vessel.altitude;
                return _ => body.GetWorldSurfacePosition(latitude, longitude, altitude);
            }
            double inclination = orbit.inclination, eccentricity = orbit.eccentricity, semiMajorAxis = orbit.semiMajorAxis;
            double node = orbit.LAN, periapsis = orbit.argumentOfPeriapsis, meanAnomaly = orbit.meanAnomalyAtEpoch, epoch = orbit.epoch;
            return ut => new Orbit(inclination, eccentricity, semiMajorAxis, node, periapsis, meanAnomaly, epoch, body).getPositionAtUT(ut);
        }

        /// <summary>Each gone object placed at <paramref name="ut"/>; one its rule cannot place is left out.</summary>
        internal IEnumerable<(string Key, Vector3d At)> At(double ut)
        {
            foreach (var kv in _gone)
            {
                var at = kv.Value.Where(ut);
                if (at.HasValue)
                {
                    yield return (kv.Key, at.Value);
                }
            }
        }

        /// <summary>Forgets every object, as when the timeline is replaced.</summary>
        internal void Clear()
        {
            _present.Clear();
            _gone.Clear();
        }
    }
}
