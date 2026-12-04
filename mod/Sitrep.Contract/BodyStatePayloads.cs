using System.Collections.Generic;
#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract
{
    /// <summary>
    /// Ask where a body is at each of a list of instants. Args for <c>trackingStation.bodies.statesAt</c>: where one body is at each of a
    /// list of instants, from the propagation provider in use on this install.
    /// The instants are the caller's own, such as the departure and arrival
    /// times a transfer search tries.
    ///
    /// <para>The command centre is the sender's, taken from the connection the
    /// command arrives on; there is no field to name another.</para>
    ///
    /// <para>A centre body is required, with no default: the reply is
    /// expressed relative to it. For a transfer search, name the parent both
    /// endpoints orbit; the same request works for a moon system.</para>
    ///
    /// <para><see cref="Certification"/> is required too: the caller states
    /// whether it accepts results past the span the provider vouches for, and a
    /// request that does not say is refused.</para>
    ///
    /// <para>The result is a conic (two-body) solve, so no ephemeris horizon
    /// applies to it.</para>
    /// <internal>
    /// A command rather than a channel because nothing publishes a position for
    /// an instant nobody asked about. There is nothing to default the centre
    /// body to: a provider replies by walking the body hierarchy between target
    /// and frame centre, and <see cref="PropagationTarget.Body"/> leaves
    /// <c>ParentBodyIndex</c> at -1, so a convenience overload would have no
    /// parent on the target to resolve. A horizon bounds how long osculating
    /// elements stand in for an integrated path, which a conic solve does not
    /// claim to be.
    /// </internal>
    /// </summary>
    /// <category>Command arguments</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    [SitrepCommand(
        "trackingStation.bodies.statesAt",
        Result = typeof(BodyStatesReply),
        Delay = DelayRole.TrueNow)]
    public class BodyStatesRequest
    {
        /// <summary>The body, by its <c>trackingStation.bodies</c> index.</summary>
        [SitrepUnit(Units.Id)]
        public int BodyIndex { get; set; }

        /// <summary>
        /// The body the reply is expressed relative to, by the same index. For a
        /// transfer search this is the parent both endpoints orbit.
        /// </summary>
        [SitrepUnit(Units.Id)]
        public int CentreBodyIndex { get; set; }

        /// <summary>
        /// The instants to solve for, in UT seconds. Returned in the order given,
        /// so a caller can zip the reply against its own grid without matching on
        /// a time it would have to compare as a float.
        /// </summary>
        [SitrepUnit(Units.UniversalTime)]
        public List<double> Uts { get; set; } = new();

        /// <summary>
        /// Which answer this caller wants.
        /// <see cref="PropagationCertification.Unbounded"/> is the provider's analytic
        /// answer at any instant.
        /// <see cref="PropagationCertification.CertifiedOnly"/> is the provider's accurate
        /// answer, and is refused when the provider cannot give one.
        ///
        /// <para><see cref="PropagationCertification.Unspecified"/> is refused rather than
        /// defaulted.</para>
        /// </summary>
        [SitrepUnit(Units.Enumeration)]
        public PropagationCertification Certification { get; set; }

        /// <summary>
        /// True to have the provider's accurate answer for the same instants carried in
        /// <see cref="BodyStatesReply.Accurate"/> beside the answer <see cref="Certification"/>
        /// names, so a caller that wants both sends the instants once. Read only when
        /// <see cref="Certification"/> is <see cref="PropagationCertification.Unbounded"/>.
        /// </summary>
        [SitrepUnit(Units.Flag)]
        public bool AlsoAccurate { get; set; }
    }

    /// <summary>
    /// The reply to <c>trackingStation.bodies.statesAt</c>: the solved states, or why
    /// there are none.
    ///
    /// <para>Branch on <see cref="Solved"/>, never on an empty list: a body the
    /// provider could not place and a request that named no instants are
    /// different facts, and reading them the same draws an empty plot for an
    /// install problem.</para>
    /// </summary>
    /// <category>Orbits and trajectories</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    public class BodyStatesReply
    {
        /// <summary>True when the provider solved every requested instant and
        /// <see cref="States"/> holds them; false when the request was refused,
        /// with the reason in <see cref="Refusal"/>.</summary>
        [SitrepUnit(Units.Flag)]
        public bool Solved { get; set; }

        /// <summary>One state per requested instant, in the order
        /// asked. Empty when <see cref="Solved"/> is false.</summary>
        public List<BodyState> States { get; set; } = new();

        /// <summary>Id of the propagation provider that solved the request, so a
        /// reading that looks wrong can be attributed to it. Null on a refusal.
        /// </summary>
        [SitrepUnit(Units.Id)]
        public string? ProviderId { get; set; }

        /// <summary>Why the request was refused, in words an operator can act on,
        /// when <see cref="Solved"/> is false; null when it is true.</summary>
        [SitrepUnit(Units.Text)]
        public string? Refusal { get; set; }

        /// <summary>True on a refusal that asking again shortly will answer, because the
        /// provider is still working the states out.</summary>
        [SitrepUnit(Units.Flag)]
        public bool StillWorking { get; set; }

        /// <summary>On a refusal given because an instant asked is before the earliest
        /// one the provider holds for this body, that earliest instant: a request whose
        /// instants all fall at or after it is answered. Null on every other refusal
        /// and on a solved reply.</summary>
        [SitrepUnit(Units.UniversalTime)]
        public double? KnownFromUt { get; set; }

        /// <summary>
        /// The provider's accurate answer for the same instants, as a request with
        /// <see cref="BodyStatesRequest.AlsoAccurate"/> set asked for it: solved, or refused
        /// with its own words. Null on a request that did not ask, and on a reply that is
        /// itself the accurate answer.
        /// </summary>
        public BodyStatesReply? Accurate { get; set; }

        /// <summary>
        /// A refusal carrying <paramref name="why"/>, with <see cref="States"/>
        /// empty: there is no partial reply.
        /// </summary>
        public static BodyStatesReply Refused(string why) =>
            new BodyStatesReply { Solved = false, Refusal = why };
    }

    /// <summary>
    /// One object's position and velocity at one instant, relative to a centre body
    /// the enclosing reply names, in a non-rotating, Z-up inertial frame centred on that body.
    ///
    /// <para>Flat keys rather than nested vectors, because these arrive in
    /// bulk.</para>
    /// </summary>
    /// <category>Orbits and trajectories</category>
    [SitrepContract]
#if SITREP_CODEGEN
    [TsInterface]
#endif
    public class BodyState
    {
        /// <summary>The instant this state is at.</summary>
        [SitrepUnit(Units.UniversalTime)]
        public double Ut { get; set; }

        /// <summary>Position along the frame's X axis, metres from the centre body.</summary>
        [SitrepUnit(Units.Metres)]
        public double X { get; set; }

        /// <summary>Position along the frame's Y axis, metres from the centre body.</summary>
        [SitrepUnit(Units.Metres)]
        public double Y { get; set; }

        /// <summary>Position along the frame's Z (up) axis, metres from the centre body.</summary>
        [SitrepUnit(Units.Metres)]
        public double Z { get; set; }

        /// <summary>Velocity along the frame's X axis, m/s, relative to the centre body.</summary>
        [SitrepUnit(Units.MetresPerSecond)]
        public double Vx { get; set; }

        /// <summary>Velocity along the frame's Y axis, m/s, relative to the centre body.</summary>
        [SitrepUnit(Units.MetresPerSecond)]
        public double Vy { get; set; }

        /// <summary>Velocity along the frame's Z (up) axis, m/s, relative to the centre body.</summary>
        [SitrepUnit(Units.MetresPerSecond)]
        public double Vz { get; set; }

        /// <summary>
        /// How the body placed is turned at this instant, as the unit quaternion
        /// [x, y, z, w] that carries a direction fixed to the body into the axes of a
        /// frame centred on it, as <see cref="IBodyOrientationProvider.BodyOrientation"/>
        /// gives it. Null where the propagation provider does not model the body's turning.
        /// </summary>
        [SitrepUnit(Units.NotApplicable)]
        public List<double>? Orientation { get; set; }
    }
}
