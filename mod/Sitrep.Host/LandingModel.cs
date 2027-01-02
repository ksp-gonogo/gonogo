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
        /// The vessel's height above the surface it would land on, from KSP's
        /// <c>Vessel.radarAltitude</c>. KSP reads that from the sea's surface while
        /// the vessel is above sea level and from the sea floor once it is below, so
        /// a splashdown that dips under for one frame jumps by the depth of the
        /// water. Where the body has an ocean nothing is further above the surface
        /// than it is above sea level, so the lower of the two is the height, and it
        /// is negative for a vessel that is under water.
        /// </summary>
        /// <param name="altitude">m, the vessel's ASL altitude, KSP's <c>Vessel.altitude</c>.</param>
        /// <param name="radarAltitude">m, KSP's <c>Vessel.radarAltitude</c>.</param>
        public static double HeightAboveSurface(bool hasOcean, double altitude, double radarAltitude) =>
            hasOcean && altitude < radarAltitude ? altitude : radarAltitude;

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

        /// <summary>Metres within which two parts count as meeting the ground together.</summary>
        private const double SameHeight = 0.05;

        /// <summary>
        /// The speed over the ground a vessel survives touching down at in the
        /// attitude it has: KSP destroys a part that meets the ground faster than
        /// its crash tolerance, so it is the smallest tolerance among the lowest
        /// part and any part whose lowest point is at the same height. Null when
        /// there is no geometry to tell which part that is.
        /// </summary>
        /// <param name="parts">Each part's lowest point along the local up, as in <see cref="LowestPointHeight"/>, and its crash tolerance in m/s.</param>
        public static double? TouchdownLimit(IReadOnlyList<(double lowestOffset, double crashTolerance)> parts)
        {
            double floor = double.PositiveInfinity;
            foreach (var part in parts)
            {
                floor = Math.Min(floor, part.lowestOffset);
            }
            if (double.IsNaN(floor) || double.IsInfinity(floor))
            {
                return null;
            }
            double limit = double.PositiveInfinity;
            foreach (var part in parts)
            {
                if (part.lowestOffset <= floor + SameHeight)
                {
                    limit = Math.Min(limit, part.crashTolerance);
                }
            }
            return double.IsNaN(limit) || double.IsInfinity(limit) ? (double?)null : limit;
        }

        /// <summary>
        /// Which way is up for a craft hanging under its canopies: the unit
        /// vector from its centre of mass to the middle of the parts that carry
        /// them. Null with no such part, or where they sit too close to the
        /// centre of mass to say which way the craft would hang.
        /// </summary>
        /// <param name="canopies">Each carrying part's position from the centre of mass, in metres.</param>
        public static (double x, double y, double z)? HangingUp(IReadOnlyList<(double x, double y, double z)> canopies)
        {
            double x = 0.0, y = 0.0, z = 0.0;
            foreach (var canopy in canopies)
            {
                x += canopy.x;
                y += canopy.y;
                z += canopy.z;
            }
            double length = Math.Sqrt(x * x + y * y + z * z);
            if (canopies.Count == 0 || !(length / canopies.Count >= LeastHangingArm))
            {
                return null;
            }
            return (x / length, y / length, z / length);
        }

        /* A canopy nearer the centre of mass than this holds the craft at no attitude in particular */
        private const double LeastHangingArm = 0.1;

        /// <summary>
        /// The sink rate a vessel survives touching down at when its tyres meet the
        /// ground before anything solid does. A tyre is not a collider that KSP
        /// tests against a crash tolerance: it rolls whatever the speed over the
        /// ground, and only the speed into the ground loads it. Null when a solid
        /// piece is as low as the lowest tyre, which is a landing
        /// <see cref="TouchdownLimit"/> describes.
        ///
        /// <para>An estimate on the safe side. KSP states no sink rate at which a
        /// sprung wheel gives way, so the limit is the smallest crash tolerance of
        /// the airframe the wheels hold off the ground, or the speed that damages
        /// the tyres that touch, whichever is less.</para>
        /// </summary>
        /// <param name="pieces">Each solid piece and tyre: its lowest point along the local up, as in <see cref="LowestPointHeight"/>, whether it is a tyre, and the speed in m/s it survives: an airframe part's crash tolerance, the speed into the ground that damages a tyre, or null where the piece sets no limit.</param>
        public static double? TouchdownSinkLimit(IReadOnlyList<(double lowestOffset, bool tyre, double? limit)> pieces)
        {
            double floor = double.PositiveInfinity;
            foreach (var piece in pieces)
            {
                floor = Math.Min(floor, piece.lowestOffset);
            }
            if (double.IsNaN(floor) || double.IsInfinity(floor))
            {
                return null;
            }
            double limit = double.PositiveInfinity;
            foreach (var piece in pieces)
            {
                bool touches = piece.lowestOffset <= floor + SameHeight;
                if (touches && !piece.tyre)
                {
                    return null;
                }
                if (piece.limit.HasValue && (touches || !piece.tyre))
                {
                    limit = Math.Min(limit, piece.limit.Value);
                }
            }
            return double.IsNaN(limit) || double.IsInfinity(limit) ? (double?)null : limit;
        }

        /// <summary>
        /// Source-side relevance gate: emit the channel only when descending
        /// toward a solid, PQS-backed surface within the closure horizon. When
        /// false the whole channel is absent ("not descending"), so the
        /// expensive terrain sampling never runs from orbit.
        ///
        /// <para>A craft that is down is not descending, however its speed reads:
        /// while it settles, a small sink over a smaller height still falls
        /// inside the horizon, and a fall predicted from there counts without
        /// the parachute the craft has since cut.</para>
        /// </summary>
        /// <param name="verticalSpeed">m/s, KSP sign (negative while descending).</param>
        /// <param name="heightFromTerrain">m, lowest-point AGL.</param>
        /// <param name="horizonSeconds">Seconds-to-terrain cut above which the descent is not yet relevant.</param>
        /// <param name="landedOrSplashed">True while the craft is down: the game holds it landed or splashed, which a craft waiting to launch is too, or it is between two small bounces on the ground (<see cref="GroundStanding"/>).</param>
        public static bool IsRelevant(
            bool hasSolidSurface,
            bool hasPqs,
            double verticalSpeed,
            double heightFromTerrain,
            double horizonSeconds,
            bool landedOrSplashed)
        {
            if (landedOrSplashed || !hasSolidSurface || !hasPqs)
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
        /// The craft's whole drag, in kN: what the game measured for its parts
        /// and what each canopy that pulls on it outside those parts' drag gives.
        /// Null when either is not known, since the rest would read as a craft
        /// falling with no canopy.
        /// </summary>
        public static double? DragWithCanopies(double? dragForce, IReadOnlyList<AreaCanopy> canopies, double density, double speed)
        {
            var whole = dragForce;
            foreach (var canopy in canopies)
            {
                whole += canopy.ForceKn(density, speed);
            }
            return whole;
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
        /// aligned. <paramref name="sinkShare"/> is the part of that speed
        /// that is downward: 1 for a craft falling, the sine of the path's
        /// angle below the level for one gliding. Null when the profile is too
        /// short, any step's terminal velocity is invalid, or the craft is not
        /// going down.
        /// </summary>
        public static double? AtmosphericTimeToImpact(
            double dragForce,
            double weight,
            double vNow,
            double rhoNow,
            double[] altitudes,
            double[] densities,
            double sinkShare = 1.0)
        {
            if (!(sinkShare > 0))
                return null;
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
                total += dh / (vt.Value * sinkShare);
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
        /// <para>A craft whose <paramref name="liftForce"/> is greater than its drag
        /// is gliding. Its lift and drag together take the place of the drag in
        /// every field, and it goes on down at the angle it has now, given by
        /// <paramref name="verticalSpeed"/> (negative while descending). Any
        /// other craft is read as falling on its drag alone.</para>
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
            double[] densities,
            double liftForce = 0.0,
            double verticalSpeed = 0.0)
        {
            if (!dragForce.HasValue)
            {
                return null;
            }
            // A craft that makes more lift than drag is gliding: the two together hold it up, and it goes down only as fast as its path is steep.
            var gliding = liftForce > dragForce.Value;
            var drag = gliding
                ? Math.Sqrt(dragForce.Value * dragForce.Value + liftForce * liftForce)
                : dragForce.Value;
            var sinkShare = gliding && vNow > 0 ? Math.Min(1.0, -verticalSpeed / vNow) : 1.0;
            var touchdown = TerminalVelocityAt(drag, weight, vNow, rhoNow, rhoGround);
            return new Dictionary<string, object?>
            {
                ["terminalVelocity"] = TerminalVelocityAt(drag, weight, vNow, rhoNow, rhoNow),
                ["projectedTouchdownSpeed"] = touchdown,
                ["touchdownSinkSpeed"] = sinkShare > 0 ? touchdown * sinkShare : null,
                ["atmosphericTimeToImpact"] =
                    AtmosphericTimeToImpact(drag, weight, vNow, rhoNow, altitudes, densities, sinkShare),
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
            var fields = new Dictionary<string, object?>
            {
                ["fullDeployTouchdownSpeed"] = fall?.speed,
                ["fullDeployTimeToImpact"] = fall?.seconds,
            };
            // Under a canopy the craft comes straight down, so all of its speed is sink.
            if (fall != null)
            {
                fields["touchdownSinkSpeed"] = fall.Value.speed;
            }
            return fields;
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
                var openingSpeed = TerminalVelocityAt(dragForce, weight, vNow, rhoNow, DensityIn(altitudes, densities, opensAt));
                if (first == null || openingSpeed == null)
                {
                    return null;
                }
                seconds = first.Value;
                speed = openingSpeed.Value;
            }

            // Everything below works in acceleration per unit of dynamic pressure, the unit the canopies are read in.
            double bare = dragForce / (mass * 0.5 * rhoNow * vNow * vNow);
            var opening = new CanopyDrag(canopies, bare);
            double altitude = opensAt;
            while (true)
            {
                double perPressure = opening.PerPressure(altitude - ground, seconds, speed);

                double density = DensityIn(altitudes, densities, altitude);
                double drag = perPressure * 0.5 * density;
                double terminal = Math.Sqrt(gravity / drag);
                if (!opening.Changing && drag > 0.0 && Math.Abs(speed - terminal) <= 0.01 * terminal)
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
                    return opening.AnyOpen ? (speed + (next - speed) * part, seconds + OpeningStepSeconds * part) : null;
                }
                altitude -= fallen;
                speed = next;
                seconds += OpeningStepSeconds;
            }
        }

        /// <summary>
        /// A craft's drag as its parachutes open on the way down, in acceleration
        /// per unit of half the air density times the speed squared.
        /// </summary>
        private sealed class CanopyDrag
        {
            private readonly IReadOnlyList<OpeningCanopy> _canopies;
            private readonly double _bare;
            private readonly double?[] _openedAt;

            public CanopyDrag(IReadOnlyList<OpeningCanopy> canopies, double bare)
            {
                _canopies = canopies;
                _bare = bare;
                _openedAt = new double?[canopies.Count];
            }

            /// <summary>Whether any canopy had begun to open when last asked.</summary>
            public bool AnyOpen { get; private set; }

            /// <summary>Whether any canopy had still to open fully when last asked.</summary>
            public bool Changing { get; private set; }

            /// <summary>The drag at a height above the ground, this long into the fall, at this speed. Asked in the order of the fall.</summary>
            public double PerPressure(double height, double seconds, double speed)
            {
                double perPressure = _bare;
                AnyOpen = false;
                Changing = false;
                for (int i = 0; i < _canopies.Count; i++)
                {
                    var canopy = _canopies[i].Reading;
                    if (height <= canopy.CutAltitudeM)
                    {
                        AnyOpen = true;
                        perPressure -= _canopies[i].MeasuredPerPressure;
                        continue;
                    }
                    Changing |= canopy.CutAltitudeM > 0.0;
                    if (_openedAt[i] == null)
                    {
                        bool canOpen = height <= canopy.DeployAltitudeM
                            && seconds >= canopy.OpenAfterSeconds
                            && !(speed > canopy.SafeSpeedMs);
                        if (!canOpen)
                        {
                            Changing = true;
                            continue;
                        }
                        _openedAt[i] = seconds;
                    }
                    AnyOpen = true;
                    double share = canopy.OpenShare(canopy.OpenAfterSeconds + seconds - _openedAt[i]!.Value);
                    Changing |= share < 1.0;
                    double given = canopy.SemiPerPressure + (canopy.FullPerPressure - canopy.SemiPerPressure) * share;
                    perPressure += Math.Max(0.0, given - _canopies[i].MeasuredPerPressure);
                }
                return Math.Max(0.0, perPressure);
            }
        }

        /// <summary>
        /// The three <c>vessel.landing</c> fields for a craft coming down with its
        /// engines burning: the upward thrust against the weight, and the speed and
        /// time it reaches the ground at if it holds that thrust, pointing as it
        /// does now. The fall is stepped from the speed the craft has now, under
        /// its weight, its thrust and its drag, with any parachute opening on the
        /// way.
        ///
        /// <para>All three are null with no thrust, when the parts could not be read,
        /// and for a craft carried more by its wings than its engines, whose descent
        /// is a glide (see <see cref="AtmosphericFields"/>). The speed and the time
        /// are null together where the thrust stops the craft above the ground.</para>
        /// </summary>
        /// <param name="dragForce">The measured drag, in kN; null when the parts could not be read.</param>
        /// <param name="liftForce">The measured lift, in kN.</param>
        /// <param name="upThrust">The thrust along the local up, in kN; negative when it pushes the craft down.</param>
        /// <param name="alongThrust">The thrust along the direction the craft moves over the ground, in kN.</param>
        /// <param name="mass">The craft's mass, in tonnes.</param>
        /// <param name="gravity">Local gravity, in m/s².</param>
        /// <param name="verticalSpeed">m/s, negative while descending.</param>
        /// <param name="horizontalSpeed">m/s over the ground.</param>
        /// <param name="altitudes">The fall column, in metres above sea level: the craft first, the ground last.</param>
        /// <param name="densities">Air density at each of <paramref name="altitudes"/>, in kg/m³.</param>
        /// <param name="canopies">The parachutes armed, semi-deployed or opening.</param>
        public static Dictionary<string, object?> PoweredFields(
            double? dragForce,
            double liftForce,
            double upThrust,
            double alongThrust,
            double mass,
            double gravity,
            double verticalSpeed,
            double horizontalSpeed,
            double rhoNow,
            double[] altitudes,
            double[] densities,
            IReadOnlyList<OpeningCanopy> canopies)
        {
            bool gliding = liftForce > dragForce && liftForce > Math.Abs(upThrust);
            bool powered = dragForce.HasValue && !gliding && (upThrust != 0 || alongThrust != 0)
                && mass > 0 && gravity > 0;
            var fall = powered
                ? PoweredFall(
                    dragForce!.Value, upThrust / mass, alongThrust / mass, mass, gravity,
                    -verticalSpeed, horizontalSpeed, rhoNow, altitudes, densities, canopies)
                : null;
            var fields = new Dictionary<string, object?>
            {
                ["upwardThrustToWeight"] = powered ? upThrust / (mass * gravity) : (double?)null,
                ["poweredTouchdownSpeed"] = fall?.speed,
                ["poweredTimeToImpact"] = fall?.seconds,
            };
            if (powered)
            {
                fields["touchdownSinkSpeed"] = fall?.sink;
            }
            return fields;
        }

        /// <summary>A craft still in the air after this long under its present thrust is as good as hovering.</summary>
        private const double HoverSeconds = 600.0;

        private static (double speed, double sink, double seconds)? PoweredFall(
            double dragForce,
            double upThrust,
            double alongThrust,
            double mass,
            double gravity,
            double sink,
            double along,
            double rhoNow,
            double[] altitudes,
            double[] densities,
            IReadOnlyList<OpeningCanopy> canopies)
        {
            if (!(sink > 0) || !(along >= 0) || altitudes.Length < 2 || altitudes.Length != densities.Length)
            {
                return null;
            }
            double altitude = altitudes[0];
            double ground = altitudes[altitudes.Length - 1];
            double pressureNow = 0.5 * rhoNow * (sink * sink + along * along);
            var drag = new CanopyDrag(canopies, pressureNow > 0 ? dragForce / (mass * pressureNow) : 0.0);
            double seconds = 0.0;
            while (altitude > ground && seconds < HoverSeconds)
            {
                double speed = Math.Sqrt(sink * sink + along * along);
                double slowing = drag.PerPressure(altitude - ground, seconds, speed)
                    * 0.5 * DensityIn(altitudes, densities, altitude) * speed;
                // A hundredth of the time left at this rate, kept fine enough to follow a canopy opening.
                double step = Math.Max(0.02, Math.Min(drag.Changing ? OpeningStepSeconds : 0.5, (altitude - ground) / sink / 100.0));
                double nextSink = (sink + (gravity - upThrust) * step) / (1.0 + slowing * step);
                double nextAlong = (along + alongThrust * step) / (1.0 + slowing * step);
                if (!(nextSink > 0) || double.IsInfinity(nextSink))
                {
                    return null;
                }
                double fallen = 0.5 * (sink + nextSink) * step;
                if (altitude - fallen <= ground)
                {
                    double part = (altitude - ground) / fallen;
                    double landingSink = sink + (nextSink - sink) * part;
                    double landingAlong = along + (nextAlong - along) * part;
                    return (Math.Sqrt(landingSink * landingSink + landingAlong * landingAlong), landingSink, seconds + step * part);
                }
                altitude -= fallen;
                seconds += step;
                sink = nextSink;
                along = nextAlong;
            }
            return null;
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
