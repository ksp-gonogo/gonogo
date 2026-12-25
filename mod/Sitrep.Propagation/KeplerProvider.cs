using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Propagation
{
    /// <summary>
    /// Analytic two-body (Keplerian) propagator: solves Kepler's equation
    /// for the eccentric anomaly via Newton-Raphson, then reconstructs the
    /// parent-body-relative state vector by rotating the perifocal-frame
    /// position/velocity into the inertial frame using the standard 3-1-3
    /// Euler rotation (argument of periapsis, then inclination, then
    /// longitude of ascending node -- the Vallado/AIAA convention).
    ///
    /// Deterministic and side-effect-free: no wall-clock, no RNG. Only
    /// elliptical orbits (0 &lt;= ecc &lt; 1) and escape hyperbolas (ecc &gt; 1,
    /// negative semi-major axis) are solved from elements; a parabola is declined
    /// there, and answered from a state by <see cref="PropagateFromState"/>. Period,
    /// radius extremes and closest approach stay questions about closed orbits.
    ///
    /// <para><b>Reaching another body's frame is done here, by summing conics up and
    /// down the body tree.</b> That sum used to be the visibility geometry's, which
    /// left it outside the seam entirely: the caller held a list of conics and a
    /// direction flag per link, so swapping the propagator swapped only part of the
    /// arithmetic. Under a provider that already knows where everything is, the walk
    /// is redundant rather than broken, which is why it belongs to the one
    /// implementation that has no other way to get there.</para>
    ///
    /// <para>Constructed without a system table it can still answer in a target's
    /// own parent frame, which is what the overwhelming majority of callers want and
    /// what the elements alone describe. Asked for any other frame it refuses.</para>
    /// </summary>
    public class KeplerProvider : IPropagationProvider, IPropagationFromState, IPropagationFromStateAbout, IPropagationBodyStates, IPropagationStatesAt, IPropagationUnderThrust, IBodyOrientationProvider
    {
        private const int MaxNewtonIterations = 50;
        private const double NewtonTolerance = 1e-12;

        private readonly Func<IReadOnlyList<SystemBody>>? _bodies;

        /*
         * The path between two bodies, filled again by each solve and never held past it. A
         * contact plan solves tens of thousands of positions, and lists made for each one
         * are most of the garbage it leaves. One pair to a thread, since a provider is
         * asked from several at once.
         */
        [ThreadStatic]
        private static List<int>? _climb;

        [ThreadStatic]
        private static List<int>? _descend;

        /// <summary>A provider with no map of the system: parent frames only.</summary>
        public KeplerProvider()
            : this((Func<IReadOnlyList<SystemBody>>?)null)
        {
        }

        /// <summary>A provider over a fixed body table.</summary>
        public KeplerProvider(IReadOnlyList<SystemBody>? bodies)
            : this(bodies == null ? (Func<IReadOnlyList<SystemBody>>?)null : () => bodies)
        {
        }

        /// <param name="bodies">
        /// The body table, read on demand. A callback rather than a list because the
        /// provider is elected at bootstrap, before the game has a body list to hand
        /// over; the source is free to build it on first ask and hold it after.
        /// </param>
        public KeplerProvider(Func<IReadOnlyList<SystemBody>>? bodies)
        {
            _bodies = bodies;
        }

        /// <summary>
        /// The stock analytic solver's id, as a constant so the wire can state it
        /// rather than a second literal drifting from this one (see
        /// <c>PropagationHorizon.ProviderId</c>).
        /// </summary>
        public const string ProviderIdValue = "kepler";

        public string ProviderId => ProviderIdValue;

        /// <summary>True while the body table this provider was given lists no body, as before the game has loaded its bodies. False for a provider given no table.</summary>
        internal bool AwaitingBodies => _bodies != null && _bodies().Count == 0;

        public StateVector Solve(PropagationTarget target, PropagationFrame frame, double ut)
        {
            if (!CanPropagate(target, frame, ut, ut))
            {
                throw new NotSupportedException(
                    "KeplerProvider cannot propagate this target in the requested frame: it solves "
                    + "bound two-body conics, and reaching a frame centred on index "
                    + frame.CentreBodyIndex + " from index "
                    + (target.Kind == PropagationTargetKind.Body ? target.BodyIndex : target.ParentBodyIndex)
                    + " needs a body table in which every link on the path is one.");
            }

            var origin = target.Kind == PropagationTargetKind.Body
                ? target.BodyIndex
                : target.ParentBodyIndex;
            var state = OffsetTo(frame.CentreBodyIndex, origin, ut);

            if (target.Kind == PropagationTargetKind.Body)
            {
                return state;
            }

            var own = Solve(target.Osculating!.Value, ut);
            return new StateVector(state.Position + own.Position, state.Velocity + own.Velocity);
        }

        /// <summary>
        /// Where <paramref name="bodyIndex"/> is relative to
        /// <paramref name="centreIndex"/>, by summing each body's own conic along
        /// the path between them.
        ///
        /// <para>A climb subtracts: the frame sits on the far side of the body being
        /// climbed past, so its orbit is walked backwards. Getting that sign wrong is
        /// wrong by twice an orbital radius and still looks like a position.</para>
        /// </summary>
        private StateVector OffsetTo(int centreIndex, int bodyIndex, double ut)
        {
            var position = new Vector3d(0.0, 0.0, 0.0);
            var velocity = new Vector3d(0.0, 0.0, 0.0);
            if (centreIndex == bodyIndex)
            {
                return new StateVector(position, velocity);
            }

            // CanPropagate has already established that the table exists and that
            // every link on the path is a bound conic, so the walk below does not
            // re-check either.
            var bodies = _bodies!();
            var climb = _climb ??= new List<int>();
            var descend = _descend ??= new List<int>();
            BodyHierarchy.TryFillPathBetween(centreIndex, bodyIndex, bodies, climb, descend);

            foreach (var index in climb)
            {
                var step = Solve(bodies[index].Orbit!.Value, ut);
                position = position - step.Position;
                velocity = velocity - step.Velocity;
            }
            foreach (var index in descend)
            {
                var step = Solve(bodies[index].Orbit!.Value, ut);
                position = position + step.Position;
                velocity = velocity + step.Velocity;
            }

            return new StateVector(position, velocity);
        }

        public void SolveMany(
            PropagationTarget target,
            PropagationFrame frame,
            IReadOnlyList<double> uts,
            StateVector[] into)
        {
            if (uts == null) throw new ArgumentNullException(nameof(uts));
            if (into == null) throw new ArgumentNullException(nameof(into));
            if (into.Length < uts.Count)
            {
                // Filling only part of the caller's buffer would leave stale samples
                // in the tail, which a sweep reads as extra crossings rather than as
                // an error.
                throw new ArgumentException(
                    "The destination holds " + into.Length + " slots for " + uts.Count + " sample times.",
                    nameof(into));
            }

            for (var i = 0; i < uts.Count; i++)
            {
                into[i] = Solve(target, frame, uts[i]);
            }
        }

        /// <summary>
        /// The orbital period implied by the elements, or null when they do not
        /// imply one. Every inline <c>2*pi*sqrt(a^3/mu)</c> in this codebase is a
        /// call to this.
        /// </summary>
        public double? CharacteristicCycleSeconds(PropagationTarget target)
        {
            var elements = target.Kind == PropagationTargetKind.Body
                ? OrbitOfBody(target.BodyIndex)
                : target.Osculating;
            if (!IsBoundConic(elements))
            {
                return null;
            }

            var orbit = elements!.Value;
            return 2.0 * Math.PI * Math.Sqrt(orbit.Sma * orbit.Sma * orbit.Sma / orbit.Mu);
        }

        /// <summary>
        /// The analytic solution has no horizon, so the window is ignored: a
        /// two-body conic is as valid a year out as a second out. What this does
        /// check is that the target can be described at all, and that the requested
        /// frame can be reached from it, which for anything but the target's own
        /// parent frame means walking the body table and finding a bound conic at
        /// every link.
        /// </summary>
        public bool CanPropagate(PropagationTarget target, PropagationFrame frame, double fromUt, double toUt)
        {
            if (target.Kind == PropagationTargetKind.Vessel && !IsSolvableConic(target.Osculating))
            {
                return false;
            }

            var origin = target.Kind == PropagationTargetKind.Body
                ? target.BodyIndex
                : target.ParentBodyIndex;
            if (frame.CentreBodyIndex == origin)
            {
                // The elements already describe the answer, and a body sits on its
                // own centre. Neither needs a map of the system, which is why a
                // provider constructed with nothing still serves the common case.
                return target.Kind == PropagationTargetKind.Vessel || _bodies != null;
            }

            var bodies = _bodies == null ? null : _bodies();
            var climb = _climb ??= new List<int>();
            var descend = _descend ??= new List<int>();
            if (!BodyHierarchy.TryFillPathBetween(frame.CentreBodyIndex, origin, bodies, climb, descend))
            {
                return false;
            }

            foreach (var index in climb)
            {
                if (!IsBoundConic(bodies[index].Orbit)) return false;
            }
            foreach (var index in descend)
            {
                if (!IsBoundConic(bodies[index].Orbit)) return false;
            }
            return true;
        }

        /// <summary>
        /// Periapsis and apoapsis, which for a bound conic are exactly
        /// <c>sma * (1 -/+ ecc)</c>. Answered in closed form rather than by flying the
        /// orbit and taking extremes, because a sampled answer would put a resolution
        /// error into a number a report prints as a fact.
        /// </summary>
        public RadiusExtremes? RadiusExtremesOf(PropagationTarget target)
        {
            var elements = target.Kind == PropagationTargetKind.Body
                ? OrbitOfBody(target.BodyIndex)
                : target.Osculating;
            if (!IsBoundConic(elements))
            {
                return null;
            }

            var orbit = elements!.Value;
            return new RadiusExtremes(
                orbit.Sma * (1.0 - orbit.Ecc),
                orbit.Sma * (1.0 + orbit.Ecc));
        }

        /// <summary>
        /// The next approach, found by walking the separation's rate of change
        /// until it turns from shrinking to growing and then bisecting for the
        /// turn.
        ///
        /// <para>The quantity scanned is <c>dr.dv</c>, not the separation itself.
        /// They have the same zero, and the dot product's sign says which side of
        /// the minimum a sample is on, so a bracket is one sign change rather than
        /// three samples that happen to dip. Scanning the separation directly
        /// means recognising a minimum from its shape, which a coarse step reads
        /// wrong in both directions: it invents one on a flat stretch and steps
        /// over a sharp one.</para>
        ///
        /// <para>The scan is lazy, stopping at the first turn rather than
        /// sampling the window. What it costs is therefore set by how soon the
        /// approach happens, not by how long a window the caller was willing to
        /// accept, which is what lets a caller ask about a week without paying for
        /// a week on every capture tick.</para>
        ///
        /// <para>Step size comes from the faster of the two objects, because that
        /// is what sets how quickly the separation can turn. Deriving it from the
        /// arguments rather than fixing it is what keeps this deterministic while
        /// still resolving a low orbit and a moon transfer with the same
        /// code.</para>
        /// </summary>
        public ClosestApproach? SolveClosestApproach(
            PropagationTarget subject,
            PropagationTarget other,
            PropagationFrame frame,
            double fromUt,
            double toUt)
        {
            if (!(toUt > fromUt))
            {
                return null;
            }
            if (!CanPropagate(subject, frame, fromUt, toUt) || !CanPropagate(other, frame, fromUt, toUt))
            {
                return null;
            }

            var step = ScanStep(subject, other, toUt - fromUt);
            var previousUt = fromUt;
            var previousRate = SeparationRate(subject, other, frame, fromUt);

            for (var i = 1; i <= MaxScanSteps; i++)
            {
                var ut = fromUt + i * step;
                if (ut > toUt)
                {
                    ut = toUt;
                }

                var rate = SeparationRate(subject, other, frame, ut);
                if (previousRate < 0.0 && rate >= 0.0)
                {
                    var turn = BisectSeparationTurn(subject, other, frame, previousUt, ut);
                    var separation = SeparationAt(subject, other, frame, turn);
                    if (double.IsNaN(separation) || double.IsInfinity(separation))
                    {
                        return null;
                    }
                    return new ClosestApproach
                    {
                        Time = turn,
                        Distance = separation,
                        TrajectoryKind = TrajectoryKind.Analytic,
                    };
                }

                if (ut >= toUt)
                {
                    break;
                }
                previousUt = ut;
                previousRate = rate;
            }

            return null;
        }

        /// <summary>
        /// How many steps the scan above may take before giving up. It exists so
        /// that "these two never approach" costs a bounded amount rather than the
        /// whole window at full resolution, and <see cref="ScanStep"/> widens the
        /// step to fit rather than letting the cap truncate the window: a scan
        /// that stopped early would report "no approach" having looked at part of
        /// what it was asked about.
        /// </summary>
        private const int MaxScanSteps = 4000;

        /// <summary>Steps per cycle of the faster object, fine enough that a turn cannot hide between two samples.</summary>
        private const int ScanStepsPerCycle = 32;

        private double ScanStep(PropagationTarget subject, PropagationTarget other, double span)
        {
            var step = CycleStep(CharacteristicCycleSeconds(subject), CharacteristicCycleSeconds(other), span);
            if (!(step > 0.0))
            {
                step = span / ScanStepsPerCycle;
            }
            return Math.Max(step, span / MaxScanSteps);
        }

        private static double CycleStep(double? subjectCycle, double? otherCycle, double span)
        {
            if (subjectCycle.HasValue && otherCycle.HasValue)
                return Math.Min(subjectCycle.Value, otherCycle.Value) / ScanStepsPerCycle;
            if (subjectCycle.HasValue) return subjectCycle.Value / ScanStepsPerCycle;
            if (otherCycle.HasValue) return otherCycle.Value / ScanStepsPerCycle;

            // Neither repeats, so there is no natural timescale to take one
            // from and the window itself is the only thing left to divide.
            return span / ScanStepsPerCycle;
        }

        /// <summary>
        /// <c>d(|dr|^2)/dt / 2</c>, i.e. <c>dr.dv</c>: negative while the two are
        /// closing, positive once they are opening. Zero at the turn, which is the
        /// root the bisection below is looking for.
        /// </summary>
        private double SeparationRate(
            PropagationTarget subject, PropagationTarget other, PropagationFrame frame, double ut)
        {
            var a = Solve(subject, frame, ut);
            var b = Solve(other, frame, ut);
            var dp = a.Position - b.Position;
            var dv = a.Velocity - b.Velocity;
            return dp.X * dv.X + dp.Y * dv.Y + dp.Z * dv.Z;
        }

        private double SeparationAt(
            PropagationTarget subject, PropagationTarget other, PropagationFrame frame, double ut)
        {
            var a = Solve(subject, frame, ut);
            var b = Solve(other, frame, ut);
            return (a.Position - b.Position).Magnitude();
        }

        /// <summary>
        /// Bisection rather than Newton: the bracket is already known to hold a
        /// sign change, so every iteration halves it and none can wander off, and
        /// the fixed iteration count keeps the answer a pure function of the
        /// bracket. Sixty halvings take any bracket this scan can produce below
        /// the precision a double can express in UT seconds.
        /// </summary>
        private double BisectSeparationTurn(
            PropagationTarget subject,
            PropagationTarget other,
            PropagationFrame frame,
            double closingUt,
            double openingUt)
        {
            for (var i = 0; i < 60; i++)
            {
                var midUt = 0.5 * (closingUt + openingUt);
                if (midUt <= closingUt || midUt >= openingUt)
                {
                    break;
                }
                if (SeparationRate(subject, other, frame, midUt) < 0.0)
                {
                    closingUt = midUt;
                }
                else
                {
                    openingUt = midUt;
                }
            }
            return 0.5 * (closingUt + openingUt);
        }

        private OrbitElements? OrbitOfBody(int bodyIndex)
        {
            var bodies = _bodies == null ? null : _bodies();
            if (bodies == null || bodyIndex < 0 || bodyIndex >= bodies.Count)
            {
                return null;
            }
            return bodies[bodyIndex].Orbit;
        }

        /// <summary>A bound conic, or an escape hyperbola (ecc above 1 with a negative semi-major axis) a craft follows until its patch ends.</summary>
        private static bool IsSolvableConic(OrbitElements? elements)
        {
            if (IsBoundConic(elements))
            {
                return true;
            }
            if (elements == null)
            {
                return false;
            }
            var orbit = elements.Value;
            return orbit.Ecc > 1.0
                && !double.IsInfinity(orbit.Ecc)
                && orbit.Sma < 0.0
                && orbit.Mu > 0.0;
        }

        private static bool IsBoundConic(OrbitElements? elements)
        {
            if (elements == null)
            {
                return false;
            }

            var orbit = elements.Value;
            return orbit.Ecc >= 0.0
                && orbit.Ecc < 1.0
                && orbit.Sma > 0.0
                && orbit.Mu > 0.0;
        }

        /// <summary>
        /// The two-body path through the seed, sampled evenly, for any conic: closed,
        /// parabolic, hyperbolic or radial. Under two-body physics there is one answer,
        /// so the certification changes nothing. A radial path that falls to the body's
        /// centre ends just short of it, with <see cref="PropagatedPath.ReachedUt"/>
        /// saying where.
        /// </summary>
        public PropagatedPath PropagateFromState(
            PropagationSeed seed,
            double toUt,
            int maxPoints,
            PropagationCertification certification)
        {
            if (!(toUt > seed.Ut) || double.IsInfinity(toUt))
            {
                return PropagatedPath.Refused("The path has to end after the state it starts from.");
            }
            if (!IsFlyableSeed(seed))
            {
                return PropagatedPath.Refused("That state has no finite place and velocity about a body with gravity.");
            }

            var reached = Math.Min(toUt, seed.Ut + SecondsToCentre(seed.State, seed.Mu) * ShortOfCentre);
            var count = PointCount(maxPoints);
            var path = SolvedPath(seed.ParentBodyIndex, TrajectoryKind.Analytic, reached, count);
            for (var i = 0; i < count; i++)
            {
                var ut = i == count - 1 ? reached : seed.Ut + ((reached - seed.Ut) * i / (count - 1));
                path.States.Add(ToBodyState(ut, Coast(seed.State, seed.Mu, ut - seed.Ut)));
            }
            return path;
        }

        /// <summary>
        /// The two-body path from <paramref name="seed"/>, each point relative to
        /// <paramref name="centreBodyIndex"/> on the bodies' own conics. Refused when the
        /// body table has no bound conic at every link between the two.
        /// </summary>
        PropagatedPath IPropagationFromStateAbout.PropagateFromState(
            PropagationSeed seed,
            int centreBodyIndex,
            double toUt,
            int maxPoints,
            PropagationCertification certification)
        {
            var own = ((IPropagationFromState)this).PropagateFromState(seed, toUt, maxPoints, certification);
            if (centreBodyIndex == seed.ParentBodyIndex || !own.Solved)
            {
                return own;
            }
            var seedBody = PropagationTarget.Body(seed.ParentBodyIndex);
            if (!CanPropagate(seedBody, PropagationFrame.CentredOn(centreBodyIndex), seed.Ut, toUt))
            {
                return PropagatedPath.Refused(
                    "The body table has no conic between the craft's body and the one asked about.");
            }

            var path = SolvedPath(centreBodyIndex, TrajectoryKind.Analytic, own.States[own.States.Count - 1].Ut, own.States.Count);
            foreach (var point in own.States)
            {
                var offset = OffsetTo(centreBodyIndex, seed.ParentBodyIndex, point.Ut);
                path.States.Add(ToBodyState(point.Ut, new StateVector(
                    new Vector3d(point.X, point.Y, point.Z) + offset.Position,
                    new Vector3d(point.Vx, point.Vy, point.Vz) + offset.Velocity)));
            }
            return path;
        }

        /// <summary>
        /// The two-body state at each instant from <paramref name="seed"/>, relative to
        /// <paramref name="centreBodyIndex"/> on the bodies' own conics. Under two-body
        /// physics there is one answer, so the certification changes nothing.
        /// </summary>
        PropagatedPath IPropagationStatesAt.StatesAt(
            PropagationSeed seed,
            int centreBodyIndex,
            IReadOnlyList<double> uts,
            PropagationCertification certification)
        {
            if (uts == null || uts.Count == 0)
            {
                return PropagatedPath.Refused("No instants were asked for.");
            }
            if (!IsFlyableSeed(seed))
            {
                return PropagatedPath.Refused("That state has no finite place and velocity about a body with gravity.");
            }
            var last = uts[uts.Count - 1];
            if (uts[0] < seed.Ut || double.IsInfinity(last))
            {
                return PropagatedPath.Refused("The instants have to run on from the state they start from.");
            }
            if (last > seed.Ut + (SecondsToCentre(seed.State, seed.Mu) * ShortOfCentre))
            {
                return PropagatedPath.Refused("The craft reaches the body's centre before the last instant asked.");
            }
            var about = centreBodyIndex != seed.ParentBodyIndex;
            if (about && !CanPropagate(
                    PropagationTarget.Body(seed.ParentBodyIndex),
                    PropagationFrame.CentredOn(centreBodyIndex),
                    seed.Ut,
                    last))
            {
                return PropagatedPath.Refused(
                    "The body table has no conic between the craft's body and the one asked about.");
            }

            var path = SolvedPath(centreBodyIndex, TrajectoryKind.Analytic, last, uts.Count);
            foreach (var ut in uts)
            {
                var state = Coast(seed.State, seed.Mu, ut - seed.Ut);
                if (about)
                {
                    var offset = OffsetTo(centreBodyIndex, seed.ParentBodyIndex, ut);
                    state = new StateVector(state.Position + offset.Position, state.Velocity + offset.Velocity);
                }
                path.States.Add(ToBodyState(ut, state));
            }
            return path;
        }

        /// <summary>
        /// The body on its rails at each instant, which is where the game puts it. Refused
        /// when the body table has no bound conic between the two.
        /// </summary>
        PropagatedPath IPropagationBodyStates.BodyStatesAt(int bodyIndex, int centreBodyIndex, IReadOnlyList<double> uts)
        {
            if (uts == null || uts.Count == 0)
            {
                return PropagatedPath.Refused("No instants were asked for.");
            }
            var target = PropagationTarget.Body(bodyIndex);
            var frame = PropagationFrame.CentredOn(centreBodyIndex);
            if (!CanPropagate(target, frame, uts[0], uts[uts.Count - 1]))
            {
                return PropagatedPath.Refused("The body table has no conic between these two bodies.");
            }
            var path = SolvedPath(centreBodyIndex, TrajectoryKind.Analytic, uts[uts.Count - 1], uts.Count);
            foreach (var ut in uts)
            {
                path.States.Add(ToBodyState(ut, Solve(target, frame, ut)));
            }
            return path;
        }

        /// <summary>
        /// The body turned about its pole, the frame's +Z, by its rotation angle at
        /// <paramref name="ut"/>: <c>initialRotation + 360 · ut / rotationPeriod</c>
        /// degrees, as the game turns it. Null for a body the table does not list, one
        /// that does not turn, and one whose turning figures were not read.
        /// </summary>
        Rotation? IBodyOrientationProvider.BodyOrientation(int bodyIndex, double ut)
        {
            var bodies = _bodies == null ? null : _bodies();
            if (bodies == null || bodyIndex < 0 || bodyIndex >= bodies.Count)
            {
                return null;
            }
            var body = bodies[bodyIndex];
            if (!(body.RotationPeriod is double period)
                || !(body.InitialRotation is double initial)
                || period == 0.0
                || double.IsNaN(period)
                || double.IsInfinity(period)
                || double.IsNaN(initial)
                || double.IsInfinity(initial)
                || double.IsNaN(ut)
                || double.IsInfinity(ut))
            {
                return null;
            }
            /* Reduced to one turn before the half angle is taken, so a far UT keeps its digits. */
            var degrees = (initial + (360.0 * ut / period)) % 360.0;
            var half = degrees * Math.PI / 360.0;
            return new Rotation(0.0, 0.0, Math.Sin(half), Math.Cos(half));
        }

        /// <summary>
        /// The path through <paramref name="burn"/>'s windows under the one body's
        /// gravity, stepped with fourth-order Runge-Kutta. Before the first window the
        /// craft coasts. A path that reaches the body's centre ends there.
        /// </summary>
        public PropagatedPath PropagateUnderThrust(
            PropagationSeed seed,
            int centreBodyIndex,
            IReadOnlyList<ThrustWindow> burn,
            double toUt,
            int maxPoints)
        {
            if (!(toUt > seed.Ut) || double.IsInfinity(toUt))
            {
                return PropagatedPath.Refused("The path has to end after the state it starts from.");
            }
            if (!IsFlyableSeed(seed))
            {
                return PropagatedPath.Refused("That state has no finite place and velocity about a body with gravity.");
            }
            if (centreBodyIndex != seed.ParentBodyIndex)
            {
                return PropagatedPath.Refused("Two-body gravity cannot read a burn about another body.");
            }
            if (burn == null || burn.Count == 0)
            {
                return PropagatedPath.Refused("A burn needs at least one window of thrust.");
            }

            var count = PointCount(maxPoints);
            var span = toUt - seed.Ut;
            var states = new List<BodyState>(count) { ToBodyState(seed.Ut, seed.State) };
            var position = seed.State.Position;
            var velocity = seed.State.Velocity;
            var t = seed.Ut;
            var at = 0;
            for (var i = 1; i < count; i++)
            {
                var sampleUt = i == count - 1 ? toUt : seed.Ut + (span * i / (count - 1));
                while (t < sampleUt)
                {
                    while (at + 1 < burn.Count && burn[at + 1].Ut <= t)
                    {
                        at++;
                    }
                    var window = burn[at].Ut <= t ? burn[at] : null;
                    var nextWindow = window == null ? burn[at].Ut : at + 1 < burn.Count ? burn[at + 1].Ut : double.PositiveInfinity;
                    var radius = position.Magnitude();
                    if (radius < CentreRadius)
                    {
                        return EndedAt(seed.ParentBodyIndex, states);
                    }
                    var step = Math.Min(
                        Math.Min(sampleUt, nextWindow) - t,
                        Math.Max(ShortestThrustStep, Math.Min(LongestThrustStep, ThrustStepShare * Math.Sqrt(radius * radius * radius / seed.Mu))));
                    if (window != null && !(MassAt(window, t + step) > 0.0))
                    {
                        return PropagatedPath.Refused("The burn uses more mass than the craft has.");
                    }
                    StepUnderThrust(ref position, ref velocity, t, step, seed.Mu, window);
                    t = step >= sampleUt - t ? sampleUt : t + step;
                }
                states.Add(ToBodyState(sampleUt, new StateVector(position, velocity)));
            }
            return EndedAt(seed.ParentBodyIndex, states);
        }

        private const double ShortOfCentre = 1.0 - 1e-6;
        private const double CentreRadius = 1.0;
        private const double LongestThrustStep = 0.5;
        private const double ShortestThrustStep = 1e-3;
        private const double ThrustStepShare = 0.01;

        private static int PointCount(int maxPoints) =>
            maxPoints > 1 ? maxPoints : maxPoints == 1 ? 2 : PropagatedPath.DefaultPoints;

        private static PropagatedPath SolvedPath(int centre, TrajectoryKind kind, double reachedUt, int capacity)
        {
            var path = new PropagatedPath { Solved = true, Kind = kind, CentreBodyIndex = centre, ReachedUt = reachedUt };
            path.States.Capacity = capacity;
            return path;
        }

        private static PropagatedPath EndedAt(int centre, List<BodyState> states)
        {
            if (states.Count < 2)
            {
                return PropagatedPath.Refused("The burn starts at the body's centre.");
            }
            var path = SolvedPath(centre, TrajectoryKind.Integrated, states[states.Count - 1].Ut, states.Count);
            path.States.AddRange(states);
            return path;
        }

        private static BodyState ToBodyState(double ut, StateVector state) => new BodyState
        {
            Ut = ut,
            X = state.Position.X,
            Y = state.Position.Y,
            Z = state.Position.Z,
            Vx = state.Velocity.X,
            Vy = state.Velocity.Y,
            Vz = state.Velocity.Z,
        };

        private static bool IsFlyableSeed(PropagationSeed seed)
        {
            var r = seed.State.Position;
            var v = seed.State.Velocity;
            var sum = r.X + r.Y + r.Z + v.X + v.Y + v.Z;
            return seed.Mu > 0.0
                && !double.IsInfinity(seed.Mu)
                && !double.IsNaN(sum)
                && !double.IsInfinity(sum)
                && r.Magnitude() > 0.0;
        }

        /* Mass in tonnes, with the flow in kg/s, so kN over mass is m/s². */
        private static double MassAt(ThrustWindow window, double ut) =>
            window.Mass - (window.MassFlow / 1000.0 * (ut - window.Ut));

        private static Vector3d Acceleration(Vector3d position, double ut, double mu, ThrustWindow? window)
        {
            var radius = position.Magnitude();
            var gravity = position * (-mu / (radius * radius * radius));
            if (window == null)
            {
                return gravity;
            }
            return gravity + (new Vector3d(window.ForceX, window.ForceY, window.ForceZ) * (1.0 / MassAt(window, ut)));
        }

        private static void StepUnderThrust(
            ref Vector3d position, ref Vector3d velocity, double ut, double h, double mu, ThrustWindow? window)
        {
            var k1r = velocity;
            var k1v = Acceleration(position, ut, mu, window);
            var k2r = velocity + (k1v * (h / 2.0));
            var k2v = Acceleration(position + (k1r * (h / 2.0)), ut + (h / 2.0), mu, window);
            var k3r = velocity + (k2v * (h / 2.0));
            var k3v = Acceleration(position + (k2r * (h / 2.0)), ut + (h / 2.0), mu, window);
            var k4r = velocity + (k3v * h);
            var k4v = Acceleration(position + (k3r * h), ut + h, mu, window);
            position = position + ((k1r + (k2r * 2.0) + (k3r * 2.0) + k4r) * (h / 6.0));
            velocity = velocity + ((k1v + (k2v * 2.0) + (k3v * 2.0) + k4v) * (h / 6.0));
        }

        /// <summary>
        /// Seconds until a radial path reaches the body's centre, or infinity for a
        /// path that has angular momentum or is climbing away for good.
        /// </summary>
        private static double SecondsToCentre(StateVector state, double mu)
        {
            var r = state.Position;
            var v = state.Velocity;
            var radius = r.Magnitude();
            var speedSquared = v.MagnitudeSquared();
            var radialDot = Vector3d.Dot(r, v);
            var angular = (radius * radius * speedSquared) - (radialDot * radialDot);
            if (angular > RadialShare * radius * radius * (speedSquared + (mu / radius)))
            {
                return double.PositiveInfinity;
            }

            var energy = (speedSquared / 2.0) - (mu / radius);
            if (Math.Abs(energy) < 1e-9 * mu / radius)
            {
                return radialDot < 0.0
                    ? Math.Sqrt(2.0 * radius * radius * radius / (9.0 * mu))
                    : double.PositiveInfinity;
            }
            if (energy > 0.0)
            {
                if (radialDot >= 0.0)
                {
                    return double.PositiveInfinity;
                }
                var a = mu / (2.0 * energy);
                var anomaly = Acosh((radius / a) + 1.0);
                return (Math.Sinh(anomaly) - anomaly) / Math.Sqrt(mu / (a * a * a));
            }

            var sma = -mu / (2.0 * energy);
            var outbound = Math.Acos(Math.Max(-1.0, Math.Min(1.0, 1.0 - (radius / sma))));
            var eccentric = radialDot < 0.0 ? (2.0 * Math.PI) - outbound : outbound;
            return ((2.0 * Math.PI) - (eccentric - Math.Sin(eccentric))) / Math.Sqrt(mu / (sma * sma * sma));
        }

        private const double RadialShare = 1e-18;

        private static double Acosh(double x) => Math.Log(x + Math.Sqrt((x * x) - 1.0));

        /// <summary>
        /// The state <paramref name="dt"/> seconds along the two-body path from
        /// <paramref name="from"/>, by the universal-variable form of Kepler's equation,
        /// which holds for every conic including a radial one.
        /// </summary>
        private static StateVector Coast(StateVector from, double mu, double dt)
        {
            var r0 = from.Position;
            var v0 = from.Velocity;
            var radius = r0.Magnitude();
            var sigma = Vector3d.Dot(r0, v0) / Math.Sqrt(mu);
            var alpha = (2.0 / radius) - (v0.MagnitudeSquared() / mu);
            var flown = dt;
            if (alpha > 0.0)
            {
                flown = dt % (2.0 * Math.PI / Math.Sqrt(mu * alpha * alpha * alpha));
            }

            double Remainder(double x)
            {
                var z = alpha * x * x;
                return (sigma * x * x * StumpffC(z))
                    + ((1.0 - (alpha * radius)) * x * x * x * StumpffS(z))
                    + (radius * x)
                    - (Math.Sqrt(mu) * flown);
            }

            double low = 0.0;
            var high = Math.Max(Math.Sqrt(mu) * flown / radius, 1e-3);
            for (var i = 0; i < 200 && !(Remainder(high) > 0.0); i++)
            {
                low = high;
                high *= 2.0;
            }

            var chi = 0.5 * (low + high);
            for (var i = 0; i < 200; i++)
            {
                var value = Remainder(chi);
                if (value > 0.0) high = chi;
                else low = chi;
                var z = alpha * chi * chi;
                var slope = (sigma * chi * (1.0 - (z * StumpffS(z))))
                    + ((1.0 - (alpha * radius)) * chi * chi * StumpffC(z))
                    + radius;
                var next = slope > 0.0 ? chi - (value / slope) : double.NaN;
                if (!(next > low && next < high))
                {
                    next = 0.5 * (low + high);
                }
                var moved = Math.Abs(next - chi);
                chi = next;
                if (moved <= NewtonTolerance * Math.Max(1.0, Math.Abs(chi)))
                {
                    break;
                }
            }

            var zEnd = alpha * chi * chi;
            var c = StumpffC(zEnd);
            var s = StumpffS(zEnd);
            var f = 1.0 - (chi * chi * c / radius);
            var g = flown - (chi * chi * chi * s / Math.Sqrt(mu));
            var position = (r0 * f) + (v0 * g);
            var reached = position.Magnitude();
            var fDot = Math.Sqrt(mu) / (reached * radius) * chi * ((zEnd * s) - 1.0);
            var gDot = 1.0 - (chi * chi * c / reached);
            return new StateVector(position, (r0 * fDot) + (v0 * gDot));
        }

        private static double StumpffC(double z)
        {
            if (z > 1e-6) return (1.0 - Math.Cos(Math.Sqrt(z))) / z;
            if (z < -1e-6) return (Math.Cosh(Math.Sqrt(-z)) - 1.0) / -z;
            return 0.5 - (z / 24.0) + (z * z / 720.0);
        }

        private static double StumpffS(double z)
        {
            if (z > 1e-6)
            {
                var root = Math.Sqrt(z);
                return (root - Math.Sin(root)) / (z * root);
            }
            if (z < -1e-6)
            {
                var root = Math.Sqrt(-z);
                return (Math.Sinh(root) - root) / (-z * root);
            }
            return (1.0 / 6.0) - (z / 120.0) + (z * z / 5040.0);
        }

        /// <summary>
        /// The same two-body solve, from elements a caller holds rather than from
        /// elements read out of the game.
        ///
        /// <para>Exposed because a command centre's archive stores elements, not
        /// state vectors, and something has to turn what a vantage was told into
        /// something an integrator can be seeded with. Doing that conversion twice,
        /// once here and once in whatever needs it, is how two parts of one program
        /// come to disagree about where a craft is.</para>
        /// </summary>
        public static StateVector StateFrom(OrbitElements orbit, double ut) =>
            new KeplerProvider().Solve(orbit, ut);

        /// <summary>
        /// One conic, solved. Private, and that is the whole of what makes "orbits are
        /// conics is assumed in exactly one place" literally true rather than nearly true.
        ///
        /// <para>While it was public it was a door beside the seam: a caller could take a
        /// position straight out of the two-body solver without a target, a frame or an
        /// election being involved, and sixteen tests across six files did. The class
        /// holding the arithmetic is not the same thing as the arithmetic being reachable
        /// only one way.</para>
        ///
        /// <para>The <see cref="ArgumentOutOfRangeException"/> below is now an internal
        /// invariant rather than a contract: every path in reaches this through
        /// <see cref="CanPropagate"/>, which declines an unbound orbit first.</para>
        /// </summary>
        private StateVector Solve(OrbitElements orbit, double ut)
        {
            if (!IsSolvableConic(orbit))
            {
                throw new ArgumentOutOfRangeException(
                    nameof(orbit),
                    "KeplerProvider supports elliptical orbits (0 <= ecc < 1) and escape hyperbolas (ecc > 1, negative sma); got ecc="
                    + orbit.Ecc + ", sma=" + orbit.Sma);
            }

            double trueAnomaly;
            double radius;
            double h;
            if (orbit.Ecc < 1.0)
            {
                double n = Math.Sqrt(orbit.Mu / (orbit.Sma * orbit.Sma * orbit.Sma));
                double meanAnomaly = WrapTwoPi(orbit.MeanAnomalyAtEpoch + n * (ut - orbit.Epoch));

                double eccentricAnomaly = SolveEccentricAnomaly(meanAnomaly, orbit.Ecc);

                trueAnomaly = 2.0 * Math.Atan2(
                    Math.Sqrt(1.0 + orbit.Ecc) * Math.Sin(eccentricAnomaly / 2.0),
                    Math.Sqrt(1.0 - orbit.Ecc) * Math.Cos(eccentricAnomaly / 2.0));

                radius = orbit.Sma * (1.0 - orbit.Ecc * Math.Cos(eccentricAnomaly));

                // Specific angular momentum magnitude; for ecc=0 this reduces to
                // sqrt(mu*sma), giving the expected circular speed sqrt(mu/sma)
                // below.
                h = Math.Sqrt(orbit.Mu * orbit.Sma * (1.0 - orbit.Ecc * orbit.Ecc));
            }
            else
            {
                // The game's hyperbolic mean anomaly runs unwrapped, M = e*sinh(H) - H, from a
                // negative value on the way in to a positive one on the way out.
                double semiAxis = -orbit.Sma;
                double n = Math.Sqrt(orbit.Mu / (semiAxis * semiAxis * semiAxis));
                double meanAnomaly = orbit.MeanAnomalyAtEpoch + n * (ut - orbit.Epoch);

                double hyperbolicAnomaly = SolveHyperbolicAnomaly(meanAnomaly, orbit.Ecc);

                trueAnomaly = 2.0 * Math.Atan2(
                    Math.Sqrt(orbit.Ecc + 1.0) * Math.Sinh(hyperbolicAnomaly / 2.0),
                    Math.Sqrt(orbit.Ecc - 1.0) * Math.Cosh(hyperbolicAnomaly / 2.0));

                radius = semiAxis * ((orbit.Ecc * Math.Cosh(hyperbolicAnomaly)) - 1.0);
                h = Math.Sqrt(orbit.Mu * semiAxis * ((orbit.Ecc * orbit.Ecc) - 1.0));
            }

            double cosNu = Math.Cos(trueAnomaly);
            double sinNu = Math.Sin(trueAnomaly);

            double xPerifocal = radius * cosNu;
            double yPerifocal = radius * sinNu;

            double muOverH = orbit.Mu / h;
            double vxPerifocal = -muOverH * sinNu;
            double vyPerifocal = muOverH * (orbit.Ecc + cosNu);

            Vector3d position = RotatePerifocalToInertial(xPerifocal, yPerifocal, orbit.Inc, orbit.Lan, orbit.ArgPe);
            Vector3d velocity = RotatePerifocalToInertial(vxPerifocal, vyPerifocal, orbit.Inc, orbit.Lan, orbit.ArgPe);

            return new StateVector(position, velocity);
        }

        /// <summary>
        /// Newton-Raphson solve of Kepler's equation M = E - e*sin(E) for E.
        /// Converges in ~5 iterations for typical (e &lt; 0.9) orbits; the
        /// iteration cap and tolerance below are a guard against pathological
        /// inputs near e -&gt; 1, not the expected case.
        /// </summary>
        internal static double SolveEccentricAnomaly(double meanAnomaly, double ecc)
        {
            if (ecc < 1e-12)
            {
                // Circular orbit: E = M exactly, and the Newton step below
                // would converge to this immediately anyway -- short-circuit
                // to avoid doing pointless work (and to be explicit that the
                // e~=0 case is intentionally handled, not accidentally fine).
                return meanAnomaly;
            }

            // Standard high-eccentricity-aware initial guess (Vallado):
            // starting at M works for low/moderate e, but biases the guess
            // toward periapsis for higher e so Newton-Raphson doesn't
            // overshoot near e -> 1.
            double eccentricAnomaly = ecc < 0.8 ? meanAnomaly : Math.PI;

            for (int i = 0; i < MaxNewtonIterations; i++)
            {
                double f = eccentricAnomaly - ecc * Math.Sin(eccentricAnomaly) - meanAnomaly;
                double fPrime = 1.0 - ecc * Math.Cos(eccentricAnomaly);
                double delta = f / fPrime;
                eccentricAnomaly -= delta;

                if (Math.Abs(delta) < NewtonTolerance)
                {
                    break;
                }
            }

            // If the loop above never satisfies the tolerance (e.g. some
            // future caller passes ecc arbitrarily close to the ecc<1
            // boundary, where convergence slows sharply), this simply
            // returns the last iterate rather than throwing or flagging
            // non-convergence. Fine today -- callers only ever pass
            // well-behaved elliptical elements -- but a guard point to
            // revisit if this solver is ever exposed to untrusted/arbitrary
            // input.
            return eccentricAnomaly;
        }

        /// <summary>
        /// Newton-Raphson solve of the hyperbolic Kepler equation M = e*sinh(H) - H for H.
        /// The function is monotonic, so the iteration is started where the curve is
        /// steep enough to land on the root from either side.
        /// </summary>
        internal static double SolveHyperbolicAnomaly(double meanAnomaly, double ecc)
        {
            double ratio = meanAnomaly / ecc;
            double anomaly = Math.Log(ratio + Math.Sqrt((ratio * ratio) + 1.0));
            if (Math.Abs(meanAnomaly) > 6.0)
            {
                anomaly = Math.Sign(meanAnomaly) * Math.Log((2.0 * Math.Abs(meanAnomaly) / ecc) + 1.8);
            }

            for (int i = 0; i < MaxNewtonIterations; i++)
            {
                double f = (ecc * Math.Sinh(anomaly)) - anomaly - meanAnomaly;
                double fPrime = (ecc * Math.Cosh(anomaly)) - 1.0;
                double delta = f / fPrime;
                anomaly -= delta;

                if (Math.Abs(delta) < NewtonTolerance * Math.Max(1.0, Math.Abs(anomaly)))
                {
                    break;
                }
            }

            return anomaly;
        }

        /// <summary>
        /// Rotates a planar perifocal-frame vector (z=0) into the
        /// parent-body-relative inertial frame using the 3-1-3 Euler
        /// rotation R3(-lan) * R1(-inc) * R3(-argPe) (Vallado/AIAA
        /// convention). Applies identically to position and velocity
        /// components.
        /// </summary>
        private static Vector3d RotatePerifocalToInertial(double xPf, double yPf, double inc, double lan, double argPe)
        {
            double cosLan = Math.Cos(lan);
            double sinLan = Math.Sin(lan);
            double cosArgPe = Math.Cos(argPe);
            double sinArgPe = Math.Sin(argPe);
            double cosInc = Math.Cos(inc);
            double sinInc = Math.Sin(inc);

            double r11 = cosLan * cosArgPe - sinLan * sinArgPe * cosInc;
            double r12 = -cosLan * sinArgPe - sinLan * cosArgPe * cosInc;
            double r21 = sinLan * cosArgPe + cosLan * sinArgPe * cosInc;
            double r22 = -sinLan * sinArgPe + cosLan * cosArgPe * cosInc;
            double r31 = sinArgPe * sinInc;
            double r32 = cosArgPe * sinInc;

            double x = r11 * xPf + r12 * yPf;
            double y = r21 * xPf + r22 * yPf;
            double z = r31 * xPf + r32 * yPf;

            return new Vector3d(x, y, z);
        }

        private static double WrapTwoPi(double angle)
        {
            double twoPi = 2.0 * Math.PI;
            double wrapped = angle % twoPi;
            if (wrapped < 0)
            {
                wrapped += twoPi;
            }

            return wrapped;
        }
    }
}
