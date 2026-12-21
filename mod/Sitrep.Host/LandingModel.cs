using System;
using System.Collections.Generic;

namespace Sitrep.Host
{
    /// <summary>
    /// Pure, KSP-free landing maths for the <c>vessel.landing</c> channel: the
    /// source-side relevance gate and the atmosphere-aware terminal-velocity
    /// model. Isolated here (no KSP types) so it is unit-testable; the KSP
    /// capture (<c>Gonogo.KSP.KspHost.BuildLanding</c>) feeds it values read off
    /// the live <c>Vessel</c> / <c>CelestialBody</c> and stores the scalar
    /// results on the snapshot.
    ///
    /// <para>The model treats the descent as a force balance: at terminal
    /// velocity aerodynamic drag equals weight. From the current measured drag
    /// force <c>D</c> at the current speed (an instantaneous read, no
    /// simulation) it derives the effective drag area and projects the terminal
    /// velocity to any air density. It assumes the current configuration holds
    /// (attitude, no pending parachute): accurate near terminal on final
    /// descent (where it matters), least accurate through high-mach transients
    /// (where there is time). It is not a drag simulation.</para>
    /// </summary>
    public static class LandingModel
    {
        /// <summary>
        /// Whether the vessel is over the sea: the body has an ocean and the ground
        /// at the point beneath the vessel is below sea level. The sea's surface is
        /// then what a descent lands on.
        /// </summary>
        /// <param name="terrainAltitude">m, the ground's ASL altitude beneath the vessel, negative under the sea.</param>
        public static bool IsOverSea(bool hasOcean, double terrainAltitude) =>
            hasOcean && terrainAltitude < 0.0;

        /// <summary>
        /// The height of the surface the vessel descends to, at the root part's
        /// origin. Over the sea (<paramref name="overSea"/>) that is the ASL
        /// altitude itself, since the sea surface is at 0 and KSP's ray reads the
        /// floor or misses it. Over land it is KSP's <c>Vessel.heightFromTerrain</c>
        /// when KSP made a raycast against terrain this frame. KSP measures only a
        /// loaded, unpacked vessel (a packed or unloaded one keeps a held value),
        /// and a missed ray leaves the <c>-1</c> sentinel, which KSP's position
        /// update can then overwrite with the ASL altitude itself. A missed ray
        /// falls back to the altitude above KSP's own terrain model at the point
        /// beneath the vessel, and is null only when that is not known either.
        /// </summary>
        /// <param name="heightFromTerrain">KSP's raw field, as the float it holds.</param>
        /// <param name="altitude">m, the vessel's ASL altitude, KSP's <c>Vessel.altitude</c>.</param>
        /// <param name="overSea">See <see cref="IsOverSea"/>.</param>
        /// <param name="terrainAltitude">m, the ground's ASL altitude beneath the vessel from the body's terrain model, or null when it was not read.</param>
        public static double? MeasuredHeightFromTerrain(
            bool loaded,
            bool packed,
            float heightFromTerrain,
            double altitude,
            bool overSea = false,
            double? terrainAltitude = null)
        {
            if (!loaded || packed)
                return null;
            if (overSea)
                return double.IsNaN(altitude) || double.IsInfinity(altitude) || altitude < 0.0 ? (double?)null : altitude;
            if (!(float.IsNaN(heightFromTerrain) || float.IsInfinity(heightFromTerrain) || heightFromTerrain < 0f
                  || heightFromTerrain == (float)altitude))
                return heightFromTerrain;
            if (!terrainAltitude.HasValue)
                return null;
            var modelled = altitude - terrainAltitude.Value;
            return double.IsNaN(modelled) || double.IsInfinity(modelled) || modelled < 0.0 ? (double?)null : modelled;
        }

        /// <summary>
        /// Height of the vessel's lowest point above the terrain, from the height
        /// KSP measured at the root part's origin and each piece of the vessel's
        /// geometry's lowest point along the local up, as a signed offset from
        /// that origin (negative below it). Null when there is no geometry to
        /// place the lowest point from.
        /// </summary>
        public static double? LowestPointHeight(double rootHeight, IReadOnlyList<double> lowestOffsetsAlongUp)
        {
            if (lowestOffsetsAlongUp.Count == 0)
                return null;
            double lowest = double.PositiveInfinity;
            for (int i = 0; i < lowestOffsetsAlongUp.Count; i++)
                lowest = Math.Min(lowest, lowestOffsetsAlongUp[i]);
            if (double.IsNaN(lowest) || double.IsInfinity(lowest))
                return null;
            // A solid vessel cannot sit below the ground: a part reaching under the root's ground point is touching down on a slope.
            return Math.Max(0.0, rootHeight + lowest);
        }

        /// <summary>
        /// Source-side relevance gate: emit the channel only when descending
        /// toward a solid, PQS-backed surface within the closure horizon. When
        /// false the whole channel is absent ("not descending"), so the
        /// expensive terrain sampling never runs from orbit.
        /// </summary>
        /// <param name="verticalSpeed">m/s, KSP sign (negative while descending).</param>
        /// <param name="heightFromTerrain">m, lowest-point AGL.</param>
        /// <param name="horizonSeconds">Seconds-to-terrain cut above which the descent is not yet relevant.</param>
        public static bool IsRelevant(
            bool hasSolidSurface,
            bool hasPqs,
            double verticalSpeed,
            double heightFromTerrain,
            double horizonSeconds)
        {
            if (!hasSolidSurface || !hasPqs)
                return false;
            double descentRate = -verticalSpeed; // down-positive
            if (!(descentRate > 0) || !(heightFromTerrain > 0))
                return false;
            return heightFromTerrain / descentRate < horizonSeconds;
        }

        /// <summary>
        /// Terminal velocity at air density <paramref name="rhoAt"/>, from the
        /// current measured drag <paramref name="dragForce"/> and weight
        /// <paramref name="weight"/> (same force unit, e.g. kN) at the current
        /// speed <paramref name="vNow"/> and current density
        /// <paramref name="rhoNow"/>:
        /// v_t = vNow * sqrt( (W * rhoNow) / (rhoAt * D) ).
        /// Null on non-positive / non-finite inputs.
        /// </summary>
        public static double? TerminalVelocityAt(
            double dragForce,
            double weight,
            double vNow,
            double rhoNow,
            double rhoAt)
        {
            if (!(dragForce > 0) || !(weight > 0) || !(vNow > 0) ||
                !(rhoNow > 0) || !(rhoAt > 0))
                return null;
            double v2 = vNow * vNow * (weight * rhoNow) / (rhoAt * dragForce);
            if (!(v2 > 0) || double.IsNaN(v2) || double.IsInfinity(v2))
                return null;
            return Math.Sqrt(v2);
        }

        /// <summary>
        /// The instantaneous descent regime from the drag/weight balance:
        /// within <paramref name="tolerance"/> of unity is at-terminal, drag
        /// beyond weight is decelerating, below is accelerating.
        /// </summary>
        public static string ClassifyRegime(
            double dragForce,
            double weight,
            double tolerance = 0.05)
        {
            if (!(weight > 0))
                return "accelerating";
            double ratio = dragForce / weight;
            if (Math.Abs(ratio - 1.0) <= tolerance)
                return "at-terminal";
            return ratio > 1.0 ? "decelerating" : "accelerating";
        }

        /// <summary>
        /// Atmosphere-aware time to impact: integrate dt = dh / v_t(alt) down
        /// the density column from the current altitude to the ground, assuming
        /// a quasi-terminal descent. <paramref name="altitudes"/> descend
        /// (current first, ground last) with <paramref name="densities"/>
        /// aligned. Null when the profile is too short or any step's terminal
        /// velocity is invalid.
        /// </summary>
        public static double? AtmosphericTimeToImpact(
            double dragForce,
            double weight,
            double vNow,
            double rhoNow,
            double[] altitudes,
            double[] densities)
        {
            if (altitudes == null || densities == null ||
                altitudes.Length < 2 || altitudes.Length != densities.Length)
                return null;
            double total = 0;
            for (int i = 0; i < altitudes.Length - 1; i++)
            {
                double dh = altitudes[i] - altitudes[i + 1]; // positive descending
                if (dh <= 0)
                    continue;
                double rhoMid = 0.5 * (densities[i] + densities[i + 1]);
                double? vt = TerminalVelocityAt(dragForce, weight, vNow, rhoNow, rhoMid);
                if (vt == null || !(vt.Value > 0))
                    return null;
                total += dh / vt.Value;
            }
            return total > 0 ? total : (double?)null;
        }

        /// <summary>
        /// The whole atmospheric field set for <c>vessel.landing</c>, or null
        /// when it cannot be answered at all.
        ///
        /// <para>Every field here derives from the vessel's parts (the measured
        /// drag force, and the parachute state read off the same walk), so a
        /// <paramref name="dragForce"/> of null, meaning the parts could not be
        /// read, makes all of them unknowable together. Publishing any of them
        /// from a zero produces a plausible terminal velocity, a plausible time
        /// to impact, a descent regime classified from a zero drag-to-weight
        /// ratio, and "no parachutes", in the one place a reader is deciding
        /// whether a landing survives. Null drag is not a craft that cannot slow
        /// down, it is a craft we could not look at.</para>
        ///
        /// <para>This lives here, on the pure side, rather than as a guard in the
        /// KSP capture, because it is a decision rather than a read: the capture
        /// had every number crossing this seam already and kept only the
        /// question of whether to publish them, which is the one that was wrong
        /// (see the commit that added this). "How do I fake a Vessel" is
        /// unanswerable; "what plain value is this decision about" is
        /// <c>double? dragForce</c>.</para>
        /// </summary>
        public static Dictionary<string, object?>? AtmosphericFields(
            double? dragForce,
            string? parachuteState,
            double weight,
            double vNow,
            double rhoNow,
            double rhoGround,
            double[] altitudes,
            double[] densities)
        {
            if (!dragForce.HasValue)
            {
                return null;
            }
            var drag = dragForce.Value;
            return new Dictionary<string, object?>
            {
                ["terminalVelocity"] = TerminalVelocityAt(drag, weight, vNow, rhoNow, rhoNow),
                ["projectedTouchdownSpeed"] = TerminalVelocityAt(drag, weight, vNow, rhoNow, rhoGround),
                ["atmosphericTimeToImpact"] =
                    AtmosphericTimeToImpact(drag, weight, vNow, rhoNow, altitudes, densities),
                ["descentRegime"] = ClassifyRegime(drag, weight),
                // The numeric drag/weight balance behind descentRegime, from the
                // same two forces. Null rather than zero for a weightless craft:
                // the ratio is undefined there, not balanced.
                ["dragToWeightRatio"] = weight > 0 ? drag / weight : (double?)null,
                ["parachuteState"] = parachuteState,
            };
        }

        /// <summary>
        /// The two <c>vessel.landing</c> fields for a craft whose parachutes
        /// have still to open fully: how fast it reaches the ground once they
        /// have, and how long that takes. The fall is in two legs. Down to the
        /// height the first canopy opens at, the craft falls at terminal speed
        /// on the drag measured now. From there each canopy's drag climbs over
        /// its own opening animation, and the craft slows under it.
        /// </summary>
        /// <remarks>
        /// The second leg is stepped through time rather than taken at terminal
        /// speed at once, because a canopy that opens close to the ground can
        /// meet it before the craft has slowed, and the speed given then has to
        /// be the one it hits at.
        /// </remarks>
        /// <param name="dragForce">The measured drag, in kN; null when the parts could not be read.</param>
        /// <param name="mass">The craft's mass, in tonnes.</param>
        /// <param name="gravity">Local gravity, in m/s².</param>
        /// <param name="altitudes">The fall column, in metres above sea level: the craft first, the ground last.</param>
        /// <param name="densities">Air density at each of <paramref name="altitudes"/>, in kg/m³.</param>
        /// <param name="canopies">The parachutes armed, semi-deployed or opening.</param>
        /// <returns>Both fields, each null when no canopy opens above the ground or the fall cannot be worked out.</returns>
        public static Dictionary<string, object?> FullDeployFields(
            double? dragForce,
            double mass,
            double gravity,
            double vNow,
            double rhoNow,
            double[] altitudes,
            double[] densities,
            IReadOnlyList<OpeningCanopy> canopies)
        {
            var fall = dragForce.HasValue
                ? FullDeployFall(dragForce.Value, mass, gravity, vNow, rhoNow, altitudes, densities, canopies)
                : null;
            return new Dictionary<string, object?>
            {
                ["fullDeployTouchdownSpeed"] = fall?.speed,
                ["fullDeployTimeToImpact"] = fall?.seconds,
            };
        }

        private const double OpeningStepSeconds = 0.05;

        private static (double speed, double seconds)? FullDeployFall(
            double dragForce,
            double mass,
            double gravity,
            double vNow,
            double rhoNow,
            double[] altitudes,
            double[] densities,
            IReadOnlyList<OpeningCanopy> canopies)
        {
            if (!(dragForce > 0) || !(mass > 0) || !(gravity > 0) || !(vNow > 0) || !(rhoNow > 0) ||
                altitudes.Length < 2 || altitudes.Length != densities.Length)
            {
                return null;
            }
            double weight = mass * gravity;
            double top = altitudes[0];
            double ground = altitudes[altitudes.Length - 1];
            if (!(top > ground))
            {
                return null;
            }

            double opensAt = ground;
            foreach (var canopy in canopies)
            {
                opensAt = Math.Max(opensAt, Math.Min(top, ground + canopy.Reading.DeployAltitudeM));
            }
            if (!(opensAt > ground))
            {
                return null;
            }

            double seconds = 0.0;
            double speed = vNow;
            if (opensAt < top)
            {
                var (legAltitudes, legDensities) = Column(altitudes, densities, top, opensAt);
                var first = AtmosphericTimeToImpact(dragForce, weight, vNow, rhoNow, legAltitudes, legDensities);
                var opening = TerminalVelocityAt(dragForce, weight, vNow, rhoNow, DensityIn(altitudes, densities, opensAt));
                if (first == null || opening == null)
                {
                    return null;
                }
                seconds = first.Value;
                speed = opening.Value;
            }

            // Everything below works in acceleration per unit of dynamic pressure, the unit the canopies are read in.
            double bare = dragForce / (mass * 0.5 * rhoNow * vNow * vNow);
            var openedAt = new double?[canopies.Count];
            double altitude = opensAt;
            while (true)
            {
                double perPressure = bare;
                bool anyOpen = false;
                bool changing = false;
                for (int i = 0; i < canopies.Count; i++)
                {
                    var canopy = canopies[i].Reading;
                    if (openedAt[i] == null)
                    {
                        bool canOpen = altitude - ground <= canopy.DeployAltitudeM
                            && seconds >= canopy.OpenAfterSeconds
                            && !(speed > canopy.SafeSpeedMs);
                        if (!canOpen)
                        {
                            changing = true;
                            continue;
                        }
                        openedAt[i] = seconds;
                    }
                    anyOpen = true;
                    double share = canopy.OpenShare(canopy.OpenAfterSeconds + seconds - openedAt[i]!.Value);
                    changing |= share < 1.0;
                    double given = canopy.SemiPerPressure + (canopy.FullPerPressure - canopy.SemiPerPressure) * share;
                    perPressure += Math.Max(0.0, given - canopies[i].MeasuredPerPressure);
                }

                double density = DensityIn(altitudes, densities, altitude);
                double drag = perPressure * 0.5 * density;
                double terminal = Math.Sqrt(gravity / drag);
                if (!changing && Math.Abs(speed - terminal) <= 0.01 * terminal)
                {
                    var (restAltitudes, restDensities) = Column(altitudes, densities, altitude, ground);
                    double openForce = drag * mass * speed * speed;
                    var rest = AtmosphericTimeToImpact(openForce, weight, speed, density, restAltitudes, restDensities);
                    var touchdown = TerminalVelocityAt(openForce, weight, speed, density, densities[densities.Length - 1]);
                    return rest == null || touchdown == null ? null : (touchdown.Value, seconds + rest.Value);
                }

                // Drag at the end of the step in the denominator, so a canopy snapping open at speed cannot throw the craft upward.
                double next = (speed + gravity * OpeningStepSeconds) / (1.0 + drag * speed * OpeningStepSeconds);
                double fallen = 0.5 * (speed + next) * OpeningStepSeconds;
                if (!(fallen > 0) || double.IsInfinity(fallen))
                {
                    return null;
                }
                if (altitude - fallen <= ground)
                {
                    double part = (altitude - ground) / fallen;
                    return anyOpen ? (speed + (next - speed) * part, seconds + OpeningStepSeconds * part) : null;
                }
                altitude -= fallen;
                speed = next;
                seconds += OpeningStepSeconds;
            }
        }

        /// <summary>The part of a fall column between two of its altitudes, both ends included.</summary>
        private static (double[] altitudes, double[] densities) Column(double[] altitudes, double[] densities, double from, double to)
        {
            var within = new List<double> { from };
            foreach (var altitude in altitudes)
            {
                if (altitude < from && altitude > to)
                {
                    within.Add(altitude);
                }
            }
            within.Add(to);
            var air = new double[within.Count];
            for (int i = 0; i < air.Length; i++)
            {
                air[i] = DensityIn(altitudes, densities, within[i]);
            }
            return (within.ToArray(), air);
        }

        /// <summary>Air density at an altitude inside a fall column. Density falls off exponentially with height, so it is read off the logarithm between the two samples either side.</summary>
        private static double DensityIn(double[] altitudes, double[] densities, double altitude)
        {
            int below = 1;
            while (below < altitudes.Length - 1 && altitudes[below] > altitude)
            {
                below++;
            }
            double high = altitudes[below - 1];
            double low = altitudes[below];
            double share = high > low ? Math.Max(0.0, Math.Min(1.0, (high - altitude) / (high - low))) : 1.0;
            double thin = densities[below - 1];
            double thick = densities[below];
            return thin > 0 && thick > 0
                ? thin * Math.Pow(thick / thin, share)
                : thin + (thick - thin) * share;
        }
    }
}
