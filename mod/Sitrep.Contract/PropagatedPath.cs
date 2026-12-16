using System.Collections.Generic;
#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract
{
    /// <summary>
    /// A craft's state at an instant, relative to the body it orbits, in the
    /// non-rotating Z-up frame centred on that body: what
    /// <see cref="IPropagationFromState.PropagateFromState"/> starts from.
    /// </summary>
    /// <category>Propagation and models</category>
    public readonly struct PropagationSeed
    {
        /// <param name="state">Position in metres and velocity in metres per second, relative to the body.</param>
        /// <param name="parentBodyIndex">The body, by its propagation index.</param>
        /// <param name="ut">The instant the state was true, in UT seconds.</param>
        /// <param name="mu">The body's gravitational parameter, in cubic metres per second squared.</param>
        public PropagationSeed(StateVector state, int parentBodyIndex, double ut, double mu)
        {
            State = state;
            ParentBodyIndex = parentBodyIndex;
            Ut = ut;
            Mu = mu;
        }

        /// <summary>Position in metres and velocity in metres per second, relative to the body.</summary>
        public StateVector State { get; }

        /// <summary>The body, by its propagation index.</summary>
        public int ParentBodyIndex { get; }

        /// <summary>The instant the state was true, in UT seconds.</summary>
        public double Ut { get; }

        /// <summary>The body's gravitational parameter, in cubic metres per second squared.</summary>
        public double Mu { get; }
    }

    /// <summary>
    /// The path a craft follows from a given state, or why there is none. Useful for
    /// drawing where a craft is going from what a command centre last heard.
    ///
    /// <para>Branch on <see cref="Solved"/>. <see cref="Kind"/> says whether the
    /// points are a conic or an integrated path, and <see cref="ReachedUt"/> says how
    /// far they go, which can be short of the instant asked for.</para>
    /// </summary>
    /// <category>Orbits and trajectories</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    public class PropagatedPath
    {
        /// <summary>How many points a path carries when the caller leaves the count at zero.</summary>
        public const int DefaultPoints = 128;

        /// <summary>True when <see cref="States"/> holds a path; false when
        /// <see cref="Refusal"/> says why it does not.</summary>
        [SitrepUnit(Units.Flag)]
        public bool Solved { get; set; }

        /// <summary>What the points are: <see cref="TrajectoryKind.Analytic"/> for a
        /// conic, <see cref="TrajectoryKind.Integrated"/> for an integrated path.
        /// <see cref="TrajectoryKind.Unspecified"/> on a refusal.</summary>
        [SitrepUnit(Units.Enumeration)]
        public TrajectoryKind Kind { get; set; }

        /// <summary>The body the points are relative to, by its propagation index.</summary>
        [SitrepUnit(Units.Id)]
        public int CentreBodyIndex { get; set; }

        /// <summary>The points in ascending time, first at the seed's instant. Empty
        /// on a refusal.</summary>
        public List<BodyState> States { get; set; } = new();

        /// <summary>The instant the last point is at. Null on a refusal.</summary>
        [SitrepUnit(Units.UniversalTime)]
        public double? ReachedUt { get; set; }

        /// <summary>Why there is no path, as a sentence. Null when there is one.</summary>
        [SitrepUnit(Units.Text)]
        public string? Refusal { get; set; }

        /// <summary>True when there is no path yet but asking again shortly will find
        /// one, because the provider is still working on it. Keep drawing what you have.
        /// False on every other refusal and on a path.</summary>
        [SitrepUnit(Units.Flag)]
        public bool StillWorking { get; set; }

        /// <summary>On a refusal given because the path was asked from before the
        /// earliest instant the provider holds, that instant: asking from it on is
        /// answered. Null on every other refusal and on a path.</summary>
        [SitrepUnit(Units.UniversalTime)]
        public double? KnownFromUt { get; set; }

        /// <summary>A path carrying no points.</summary>
        /// <param name="why">Why there is none, as a sentence.</param>
        public static PropagatedPath Refused(string why) =>
            new PropagatedPath { Solved = false, Refusal = why };

        /// <summary>No path yet, and asking again shortly will find one.</summary>
        /// <param name="why">What it is waiting on, as a sentence.</param>
        public static PropagatedPath Working(string why) =>
            new PropagatedPath { Solved = false, StillWorking = true, Refusal = why };

        /// <summary>A path carrying no points, asked from before the earliest instant the provider holds.</summary>
        /// <param name="why">Why there is none, as a sentence.</param>
        /// <param name="knownFromUt">The earliest instant the provider holds, in UT seconds.</param>
        public static PropagatedPath RefusedBefore(string why, double knownFromUt) =>
            new PropagatedPath { Solved = false, Refusal = why, KnownFromUt = knownFromUt };
    }

    /// <summary>
    /// Args for <c>vessel.trajectory.fromLastKnown</c>: where the active craft goes
    /// from the state this command centre last heard.
    ///
    /// <para>There is no field for the seed or the command centre: both come from the
    /// connection the command arrives on, so a client cannot start a path from
    /// anything that centre has not been told.</para>
    /// </summary>
    /// <category>Command arguments</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    [SitrepCommand(
        "vessel.trajectory.fromLastKnown",
        Result = typeof(LastKnownPathReply),
        Delay = DelayRole.TrueNow)]
    public class LastKnownPathRequest
    {
        /// <summary>Where to stop. May be past the centre's own view of the craft,
        /// which is what a prediction is for.</summary>
        [SitrepUnit(Units.UniversalTime)]
        public double ToUt { get; set; }

        /// <summary>The most points to return. Zero takes the default.</summary>
        [SitrepUnit(Units.Count)]
        public int MaxPoints { get; set; }

        /// <summary>
        /// Whether the analytic answer will do: only
        /// <see cref="PropagationCertification.Unbounded"/> accepts it. Every other
        /// value, the default <see cref="PropagationCertification.Unspecified"/>
        /// included, asks for the accurate answer, which a provider that integrates
        /// gives by integrating, or refuses.
        /// </summary>
        [SitrepUnit(Units.Enumeration)]
        public PropagationCertification Certification { get; set; }
    }

    /// <summary>
    /// The <c>vessel.trajectory.fromLastKnown</c> result: the path from what the
    /// asking command centre last heard, or why there is none. Read
    /// <see cref="SeededAtUt"/> with the path: it is only as current as the state it
    /// started from.
    /// </summary>
    /// <category>Orbits and trajectories</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    public class LastKnownPathReply
    {
        /// <summary>True when <see cref="Path"/> holds a path; false when
        /// <see cref="Refusal"/> says why it does not.</summary>
        [SitrepUnit(Units.Flag)]
        public bool Solved { get; set; }

        /// <summary>The path. Null on a refusal.</summary>
        public PropagatedPath? Path { get; set; }

        /// <summary>The instant the starting state was true. Null on a refusal.</summary>
        [SitrepUnit(Units.UniversalTime)]
        public double? SeededAtUt { get; set; }

        /// <summary>The command centre whose view this came from, so a client that
        /// switched centre can tell whose answer it holds. Null on a refusal.</summary>
        [SitrepUnit(Units.Id)]
        public string? Vantage { get; set; }

        /// <summary>Why there is no path, as a sentence. Null when there is one.</summary>
        [SitrepUnit(Units.Text)]
        public string? Refusal { get; set; }

        /// <summary>True when there is no path yet but asking again shortly will find
        /// one. Keep drawing what you have. False on every other refusal and on a
        /// path.</summary>
        [SitrepUnit(Units.Flag)]
        public bool StillWorking { get; set; }

        /// <summary>A reply carrying no path.</summary>
        /// <param name="why">Why there is none, as a sentence.</param>
        public static LastKnownPathReply Refused(string why) =>
            new LastKnownPathReply { Solved = false, Refusal = why };
    }
    /// <summary>
    /// Args for <c>system.trajectory.fromState</c>: the path a craft follows from
    /// each of a list of states the caller gives, from the propagation provider in
    /// use on this install. Useful for predicting where a planned craft coasts
    /// after a burn.
    ///
    /// <para>A question about the world, not a command to a craft: nothing reaches
    /// a vessel and nothing is saved. Each seed gets its own path, in the order
    /// asked. Asking the seeds in rising time suits a provider that integrates
    /// forward.</para>
    /// </summary>
    /// <category>Command arguments</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    [SitrepCommand(
        "system.trajectory.fromState",
        Result = typeof(StatePathsReply),
        Delay = DelayRole.TrueNow)]
    public class StatePathsRequest
    {
        /// <summary>The states to start from.</summary>
        public List<StateSeed> Seeds { get; set; } = new();

        /// <summary>The most points to return for each path. Zero takes the default.</summary>
        [SitrepUnit(Units.Count)]
        public int MaxPoints { get; set; }

        /// <summary>
        /// Whether the analytic answer will do: only
        /// <see cref="PropagationCertification.Unbounded"/> accepts it. Every other
        /// value, the default <see cref="PropagationCertification.Unspecified"/>
        /// included, asks for the accurate answer, which a provider that integrates
        /// gives by integrating, or refuses.
        /// </summary>
        [SitrepUnit(Units.Enumeration)]
        public PropagationCertification Certification { get; set; }
    }

    /// <summary>
    /// One state a <see cref="StatePathsRequest"/> starts a path from: a craft's
    /// place and velocity relative to the body it orbits, in the non-rotating Z-up
    /// frame centred on that body.
    /// </summary>
    /// <category>Command arguments</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    public class StateSeed
    {
        /// <summary>The body the state is relative to, by its <c>trackingStation.bodies</c> index.</summary>
        [SitrepUnit(Units.Id)]
        public int BodyIndex { get; set; }

        /// <summary>That body's gravitational parameter.</summary>
        [SitrepUnit(Units.CubicMetresPerSecondSquared)]
        public double Mu { get; set; }

        /// <summary>The instant the state is true.</summary>
        [SitrepUnit(Units.UniversalTime)]
        public double Ut { get; set; }

        /// <summary>Where to stop.</summary>
        [SitrepUnit(Units.UniversalTime)]
        public double ToUt { get; set; }

        /// <summary>
        /// The body the returned points are relative to, by its
        /// <c>trackingStation.bodies</c> index. Null, or <see cref="BodyIndex"/>,
        /// reads them relative to the body the state is.
        /// </summary>
        [SitrepUnit(Units.Id)]
        public int? CentreBodyIndex { get; set; }

        /// <summary>The most points to return for this path. Zero takes the request's.</summary>
        [SitrepUnit(Units.Count)]
        public int MaxPoints { get; set; }

        /// <summary>
        /// The first of the path's points to return, counted from zero, the points
        /// being the ones the provider spreads the whole path over. Null returns
        /// them from the first. Useful for reading a long path a stretch at a time
        /// on the same points, asking each stretch only once the one before it has
        /// been read through.
        /// </summary>
        [SitrepUnit(Units.Count)]
        public int? FirstPoint { get; set; }

        /// <summary>
        /// The last of the path's points to return, counted as
        /// <see cref="FirstPoint"/> is. Null returns them to the path's end. A path
        /// that ends sooner returns fewer.
        /// </summary>
        [SitrepUnit(Units.Count)]
        public int? LastPoint { get; set; }

        /// <summary>
        /// Several stretches of the path's points to return, as the first and the last
        /// point of each stretch in turn, counted as <see cref="FirstPoint"/> is. The
        /// stretches are in rising order and share no point. Their points come back one
        /// stretch after another in a single path, and a path that ends sooner leaves
        /// off the points past its end. Null returns what <see cref="FirstPoint"/> and
        /// <see cref="LastPoint"/> name, which are ignored when this is given. Useful for
        /// reading a path in several places without sending its state once for each.
        /// </summary>
        [SitrepUnit(Units.Count)]
        public List<int>? Stretches { get; set; }

        /// <summary>
        /// The engines' force over the path, one window after another, each held
        /// constant from its own start. Null, or empty, is a coast. The path ends where
        /// <see cref="ToUt"/> says, which for a burn is where its last window ends.
        /// </summary>
        public List<ThrustWindow>? Burn { get; set; }

        /// <summary>
        /// The instant the returned points have to cover from, at or after
        /// <see cref="Ut"/> and before <see cref="ToUt"/>. The first point is at this
        /// instant, or is the provider's last point at or before it. Null starts them
        /// at <see cref="Ut"/>. Ignored on a burn.
        /// </summary>
        [SitrepUnit(Units.UniversalTime)]
        public double? FromUt { get; set; }

        /// <summary>
        /// How the returned points are spread along the path. Null, and
        /// <see cref="PathSpacing.Unspecified"/>, leave it to the provider. Ignored on
        /// a burn.
        /// </summary>
        [SitrepUnit(Units.Enumeration)]
        public PathSpacing? Spacing { get; set; }

        /// <summary>Position along the frame's X axis, metres from the body.</summary>
        [SitrepUnit(Units.Metres)]
        public double X { get; set; }

        /// <summary>Position along the frame's Y axis, metres from the body.</summary>
        [SitrepUnit(Units.Metres)]
        public double Y { get; set; }

        /// <summary>Position along the frame's Z (up) axis, metres from the body.</summary>
        [SitrepUnit(Units.Metres)]
        public double Z { get; set; }

        /// <summary>Velocity along the frame's X axis, relative to the body.</summary>
        [SitrepUnit(Units.MetresPerSecond)]
        public double Vx { get; set; }

        /// <summary>Velocity along the frame's Y axis, relative to the body.</summary>
        [SitrepUnit(Units.MetresPerSecond)]
        public double Vy { get; set; }

        /// <summary>Velocity along the frame's Z (up) axis, relative to the body.</summary>
        [SitrepUnit(Units.MetresPerSecond)]
        public double Vz { get; set; }
    }

    /// <summary>
    /// How the points of a <see cref="StateSeed"/>'s path are spread along it.
    /// </summary>
    /// <category>Command arguments</category>
    public enum PathSpacing
    {
        /// <summary>Nothing was chosen: the provider spreads them as it does.</summary>
        Unspecified = 0,

        /// <summary>The same time apart.</summary>
        EvenTime = 1,

        /// <summary>
        /// Evenly along the orbit through the seed: the same eccentric anomaly apart on
        /// a closed orbit, the same hyperbolic anomaly apart on an open one. A fast
        /// periapsis pass gets as many points as the slow far side. A path with no
        /// such anomaly, a circular or radial one, is spread in time.
        /// </summary>
        EvenAnomaly = 2,
    }

    /// <summary>
    /// The <c>system.trajectory.fromState</c> result: one path for each seed asked,
    /// in the same order. Each path is solved or carries its own refusal; one that
    /// is <see cref="PropagatedPath.StillWorking"/> will be there when asked again.
    /// </summary>
    /// <category>Orbits and trajectories</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    public class StatePathsReply
    {
        /// <summary>The paths, one for each seed, in the order asked.</summary>
        public List<PropagatedPath> Paths { get; set; } = new();

        /// <summary>Id of the propagation provider that answered, so a path that
        /// looks wrong can be attributed to it. Null when no provider answered.
        /// </summary>
        [SitrepUnit(Units.Id)]
        public string? ProviderId { get; set; }
    }

    /// <summary>
    /// One window of a burn in a <see cref="StateSeed"/>: from its start, the engines'
    /// force on the craft, held constant, in the same non-rotating Z-up frame as the
    /// seed's state, with the craft's mass at the window's start and the mass it loses
    /// each second.
    /// </summary>
    /// <category>Command arguments</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    public class ThrustWindow
    {
        /// <summary>The instant the window starts.</summary>
        [SitrepUnit(Units.UniversalTime)]
        public double Ut { get; set; }

        /// <summary>The force along the frame's X axis.</summary>
        [SitrepUnit(Units.Kilonewtons)]
        public double ForceX { get; set; }

        /// <summary>The force along the frame's Y axis.</summary>
        [SitrepUnit(Units.Kilonewtons)]
        public double ForceY { get; set; }

        /// <summary>The force along the frame's Z (up) axis.</summary>
        [SitrepUnit(Units.Kilonewtons)]
        public double ForceZ { get; set; }

        /// <summary>The craft's mass at the window's start.</summary>
        [SitrepUnit(Units.Tonnes)]
        public double Mass { get; set; }

        /// <summary>The mass the craft loses each second through the window.</summary>
        [SitrepUnit(Units.KilogramsPerSecond)]
        public double MassFlow { get; set; }
    }
}
