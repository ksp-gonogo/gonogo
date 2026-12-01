using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Propagation;

namespace Sitrep.Host.Propagation
{
    /// <summary>
    /// The propagation election, expressed entirely in terms of the existing
    /// <see cref="Kernel"/>. One exclusive capability <c>"propagation"</c> whose
    /// active instance is an <see cref="IPropagationProvider"/>:
    ///
    /// <list type="bullet">
    /// <item><b><see cref="KeplerProvider"/> is the capability's Vanilla
    /// factory</b>: the structural "propagation is never unsatisfiable" guarantee.
    /// Stock KSP physics is two-body, so the vanilla is not a null object here, it
    /// is the correct answer for an unmodified game.</item>
    /// <item><b>A provider registers itself</b> from its own uplink's Register,
    /// through the kernel's generic <c>RegisterProvider</c>, and only when its own
    /// probe confirms the physics it models is actually loaded. Registering is the
    /// gate.</item>
    /// </list>
    ///
    /// <para><b>This file names no mod, and that is a rule rather than an
    /// accident.</b> The comms and action-groups elections each grew a mod-named
    /// public triple (<c>XProviderId</c>, <c>XPriority</c>,
    /// <c>RegisterXProvider</c>), which puts a specific third-party mod's name in
    /// core's API surface, and neither was called by anything but tests. A provider announces what it is through
    /// <see cref="IPropagationProvider.ProviderId"/>, and callers ask the elected
    /// provider rather than asking which provider is elected, so nothing outside
    /// the election ever branches on identity. The check that keeps this true is
    /// <c>packages/core/src/uplink-boundary.test.ts</c>, which this file must pass
    /// with no allowlist entry at all.</para>
    ///
    /// <para>Lives in <c>Sitrep.Host</c> rather than beside
    /// <see cref="IPropagationProvider"/> because an election is core's side of a
    /// seam rather than an implementor's: the interface has to be somewhere an
    /// Uplink can build against, and registering the capability and resolving the
    /// winner do not.</para>
    /// </summary>
    public static class PropagationElection
    {
        /// <summary>
        /// The exclusive capability id every propagation provider competes for,
        /// taken from the contract rather than restated. A registering Uplink
        /// cannot compile against this file, so a literal here would be a copy free
        /// to disagree with the one an Uplink writes.
        /// </summary>
        public const string CapabilityId = PropagationCapability.Id;

        /// <summary>
        /// Registers the exclusive <c>"propagation"</c> capability with
        /// <see cref="KeplerProvider"/> as its always-present Vanilla factory.
        /// Called once at bootstrap, before <see cref="Kernel.Resolve"/>, from a
        /// core uplink's <c>DeclareCapabilities</c> pass so the capability exists
        /// before any uplink's <c>Register</c> runs and a provider registration can
        /// never race ahead of this declaration.
        ///
        /// <para>Not <see cref="CapabilityDescriptor.SpineCritical"/>: losing
        /// propagation degrades the silence predictor and the visibility sweep, and
        /// the rest of the telemetry stream is still good without them.</para>
        /// </summary>
        /// <param name="systemTable">
        /// Where the vanilla reads the body hierarchy from, so it can answer in a
        /// frame centred on something other than the body a target orbits. Read on
        /// demand because the capability is declared at bootstrap, before the game
        /// has a body list. Omitted, the vanilla still serves every parent-frame
        /// question and declines the rest, which is what the headless tests want.
        /// </param>
        public static void RegisterCapability(
            Kernel kernel, Func<IReadOnlyList<SystemBody>>? systemTable = null)
        {
            if (kernel == null) throw new ArgumentNullException(nameof(kernel));
            kernel.RegisterCapability(new CapabilityDescriptor
            {
                Id = CapabilityId,
                Exclusive = true,
                SpineCritical = false,
                Vanilla = _ => new KeplerProvider(systemTable),
            });
        }

        /// <summary>
        /// Resolve the elected provider after resolution has run. Returns null if
        /// the capability was never registered or resolved (defensive, a correctly
        /// bootstrapped engine always has at least the stock vanilla).
        /// </summary>
        public static IPropagationProvider? Elected(Kernel kernel)
        {
            if (kernel == null) throw new ArgumentNullException(nameof(kernel));
            try
            {
                return kernel.Query<IPropagationProvider>(CapabilityId);
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>
        /// The elected provider, or the stock two-body solver when nothing is
        /// resolved. For call sites that want a provider unconditionally and have
        /// no sensible behaviour without one.
        /// </summary>
        public static IPropagationProvider ElectedOrStock(Kernel kernel) =>
            Elected(kernel) ?? new KeplerProvider();

        /// <summary>
        /// The elected provider's secular model, for predicting contacts over hours,
        /// or null when it has none or nothing is elected. Null kernel is null
        /// rather than a throw, as for <see cref="ElectedIntegrates"/>: the caller
        /// carries every craft on its conic.
        /// </summary>
        public static ISecularPropagation? Secular(Kernel? kernel) =>
            kernel == null ? null : Elected(kernel) as ISecularPropagation;

        /// <summary>
        /// Whether the elected provider's trajectories are integrated, which is what
        /// decides whether a craft's published elements are the path it flies or
        /// merely the conic tangent to it.
        ///
        /// <para><b>The type check lives here because this is the election site</b>,
        /// and nowhere else may perform it. A consumer reading the answer gets a
        /// bool: it never sees the provider, so it cannot branch on which one won,
        /// and the marker interface it would have to name is not the vocabulary a
        /// wire payload speaks.</para>
        ///
        /// <para>It was previously an inline <c>is</c> expression at the one call
        /// site, in an assembly that needs the game to compile and therefore is
        /// outside every test run. Nothing could reach it, and nothing did: the
        /// horizon reported closed-form on every live frame for as long as the
        /// feature existed. A method here is reachable by a test that resolves a
        /// real kernel.</para>
        ///
        /// <para>Null kernel is false rather than a throw: the resolver is installed
        /// during registration and runs on every sample afterwards, so a caller
        /// whose kernel is not up yet asks a well-formed question, and closed-form
        /// is the withholding answer.</para>
        /// </summary>
        public static bool ElectedIntegrates(Kernel? kernel) =>
            kernel != null && Elected(kernel) is IIntegratedTrajectorySource;

        /// <summary>
        /// The horizon and shape a craft's published elements carry: what kind of
        /// answer they are, and how far they reach.
        ///
        /// <para><b>The two halves come from different places on purpose.</b> The
        /// shape is an identity question, and identity is this site's to answer:
        /// whether an install's trajectories are integrated is a property of which
        /// provider won. The reach is not. It is a local property of one craft at one
        /// instant, differing by orders of magnitude between craft in the same save,
        /// and only the provider that models the forces can say what it is. So the
        /// reach is asked of the provider through
        /// <see cref="IPropagationProvider.CanPropagate"/>, which is where a provider
        /// states its own limits and has always been.</para>
        ///
        /// <para>An analytic provider reports <c>Unbounded</c> and <c>Analytic</c>,
        /// both stated rather than defaulted, because <c>Unspecified</c> is what a
        /// producer that forgot would send and that has to stay distinguishable. So
        /// does a kernel that is not up yet: closed-form is the withholding
        /// answer.</para>
        /// </summary>
        public static PropagationHorizon HorizonFor(
            Kernel? kernel, PropagationTarget target, double sampleUt)
        {
            var provider = kernel == null ? null : Elected(kernel);
            if (!(provider is IIntegratedTrajectorySource))
            {
                return new PropagationHorizon
                {
                    Kind = PropagationHorizonKind.Unbounded,
                    TrajectoryKind = TrajectoryKind.Analytic,
                };
            }

            var untilUt = IntegratedHorizon.UntilUt(provider!, target, sampleUt);
            return new PropagationHorizon
            {
                TrajectoryKind = TrajectoryKind.Integrated,
                Kind = untilUt == null
                    ? PropagationHorizonKind.Unspecified
                    : PropagationHorizonKind.Until,
                UntilUt = untilUt,
                Departure = untilUt != null && provider is IPropagationDeparture departure
                    ? DepartureOf(departure, target, sampleUt, untilUt.Value)
                    : null,
            };
        }

        /// <summary>
        /// The provider's envelope as a list the horizon can carry, or null when it
        /// states none. A fault in the provider costs the figure and nothing else, so
        /// the reach it already stated still goes out.
        /// </summary>
        private static List<PropagationDepartureKnot>? DepartureOf(
            IPropagationDeparture provider, PropagationTarget target, double sampleUt, double untilUt)
        {
            try
            {
                var knots = provider.DepartureFor(target, sampleUt, untilUt);
                return knots == null || knots.Count == 0 ? null : new List<PropagationDepartureKnot>(knots);
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>
        /// A body's orbit restated to include its own mass, or null to keep the one
        /// the game states.
        ///
        /// <para>Restated only where the elected provider integrates, so that its
        /// bodies move under mutual gravity, and states the body's own gravitational
        /// parameter through <see cref="IBodyOwnGravity"/>. A fault in the provider
        /// keeps the game's orbit.</para>
        /// </summary>
        /// <param name="kernel">The kernel the capability was elected on.</param>
        /// <param name="bodyIndex">The body's index.</param>
        /// <param name="primaryOnly">The game's elements, whose gravitational parameter is the parent's alone.</param>
        /// <param name="sampleUt">The instant the elements were read at.</param>
        public static OrbitElements? BodyOrbitFor(
            Kernel? kernel, int bodyIndex, OrbitElements primaryOnly, double sampleUt)
        {
            var provider = kernel == null ? null : Elected(kernel);
            if (!(provider is IIntegratedTrajectorySource) || !(provider is IBodyOwnGravity gravity))
            {
                return null;
            }

            try
            {
                var own = gravity.BodyOwnGravParameter(bodyIndex);
                return own == null ? null : OwnMassConic.About(primaryOnly, own.Value, sampleUt);
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>
        /// The horizon and shape a body's published elements carry.
        ///
        /// <para>The two halves split the same way they do for a craft: the shape is
        /// this site's, because whether an install integrates is a property of which
        /// provider won, and the reach is the provider's, because only whoever models
        /// the forces can say how far a body's osculating conic stays close to the
        /// ephemeris it osculates.</para>
        ///
        /// <para><b>Asked through <see cref="IBodyEphemerisHorizon"/> rather than
        /// through <see cref="IPropagationProvider.CanPropagate"/>, and the difference
        /// is load-bearing.</b> That member is what the acceleration walk behind any
        /// bound uses to place each perturbing body, so a provider answering it with a
        /// body bound would be refusing the walk its own answer is made of. The
        /// existing pass-through there stays exactly as it is.</para>
        ///
        /// <para>An integrating provider with nothing to say about bodies gets
        /// <c>Unspecified</c> for the reach and <c>Integrated</c> for the shape, which
        /// is the honest pair: it has told us the elements are a tangent and not how
        /// long a tangent lasts. Analytic and a kernel that is not up yet both report
        /// <c>Unbounded</c> and <c>Analytic</c>, which for a two-body install is the
        /// whole truth about a body rather than a withholding answer.</para>
        /// </summary>
        public static PropagationHorizon BodyHorizonFor(
            Kernel? kernel, int bodyIndex, double sampleUt)
        {
            var provider = kernel == null ? null : Elected(kernel);
            if (!(provider is IIntegratedTrajectorySource))
            {
                return new PropagationHorizon
                {
                    Kind = PropagationHorizonKind.Unbounded,
                    TrajectoryKind = TrajectoryKind.Analytic,
                };
            }

            var span = provider is IBodyEphemerisHorizon ephemeris
                ? ephemeris.BodySpanSeconds(bodyIndex, sampleUt)
                : null;
            var usable = span != null && span.Value > 0.0
                         && !double.IsNaN(span.Value) && !double.IsInfinity(span.Value);
            return new PropagationHorizon
            {
                TrajectoryKind = TrajectoryKind.Integrated,
                Kind = usable ? PropagationHorizonKind.Until : PropagationHorizonKind.Unspecified,
                UntilUt = usable ? sampleUt + span!.Value : (double?)null,
            };
        }
    }
}
