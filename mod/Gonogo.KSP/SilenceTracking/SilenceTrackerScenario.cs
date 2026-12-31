using System;
using Sitrep.Host;
using Sitrep.Host.Comms;
using Sitrep.Host.Propagation;
using UnityEngine;

namespace Gonogo.KSP.SilenceTracking
{
    /// <summary>
    /// Owns the one <see cref="SilenceTracker"/> for the current save,
    /// persists it through <c>OnSave</c>/<c>OnLoad</c>, and binds it onto
    /// <see cref="SilenceTrackerSink"/> so <see cref="FleetChannels"/>'s
    /// process-lifetime capture can reach the current save's instance
    /// without itself surviving a reload. Same shape as
    /// <c>CurrencyDelay.CurrencyDelayScenario</c>: a fresh tracker is built
    /// in <c>OnAwake</c> (never a static that survives scene reloads), and
    /// <c>OnLoad</c> restores into that same instance via
    /// <see cref="SilenceTrackerPersistence.Load"/>.
    ///
    /// Registered for FLIGHT/SPACECENTER/TRACKSTATION - every scene a fleet
    /// capture tick can run in.
    /// </summary>
    [KSPScenario(ScenarioCreationOptions.AddToAllGames, GameScenes.FLIGHT, GameScenes.SPACECENTER, GameScenes.TRACKSTATION)]
    public sealed class SilenceTrackerScenario : ScenarioModule
    {
        private SilenceTracker _tracker = new SilenceTracker(BuildPolicy());

        public override void OnAwake()
        {
            base.OnAwake();

            _tracker = new SilenceTracker(BuildPolicy());
            SilenceTrackerSink.Bind(_tracker);
        }

        /// <summary>
        /// The geometry predictor, falling back to the orbital-period deadline
        /// on every path it cannot resolve. Built per save rather than held
        /// static because the elected comms backend (and so the occluding
        /// radius it declares) is a property of the running game, not of the
        /// process.
        /// </summary>
        private static ISlicedSilencePolicy BuildPolicy()
        {
            // Resolved per save for the same reason the geometry factory is: which
            // provider is elected is a property of the running game, not of the
            // process. Read once here rather than per evaluation, because election
            // happens at bootstrap and cannot change under a running save.
            var propagator = PropagationElection.ElectedOrStock(SilenceGeometrySink.Kernel);

            var policy = new PredictedReacquisitionSilenceDeadlinePolicy(
                new KspVisibilityGeometryFactory(
                    () => SilenceGeometrySink.Kernel, propagator: propagator).Build,
                fallback: new OrbitalPeriodSilenceDeadlinePolicy(propagator: propagator),
                observationQuantumSeconds: ObservationQuantumSeconds,
                propagator: propagator,
                groundRadiusMeters: GroundRadiusMeters);

            return new TracedPolicy(policy);
        }

        /// <summary>The radius of the body the craft's path is around, or null where the game names none.</summary>
        private static double? GroundRadiusMeters(SilenceSample sample)
        {
            var bodies = FlightGlobals.Bodies;
            if (bodies == null || !(sample.ReferenceBodyIndex is int index) || index < 0 || index >= bodies.Count)
            {
                return null;
            }
            var body = bodies[index];
            return body != null && body.Radius > 0.0 ? body.Radius : (double?)null;
        }

        /// <summary>The policy, with each finished evaluation's verdict written to the silence trace.</summary>
        private sealed class TracedPolicy : ISlicedSilencePolicy
        {
            private readonly ISlicedSilencePolicy _inner;

            public TracedPolicy(ISlicedSilencePolicy inner) => _inner = inner;

            public SilenceDeadline Interim(SilenceSample sample, double ut) => _inner.Interim(sample, ut);

            public ISilenceEvaluation Begin(SilenceSample sample, double ut) =>
                new TracedEvaluation(_inner.Begin(sample, ut), sample.VesselId, ut);
        }

        private sealed class TracedEvaluation : ISilenceEvaluation
        {
            private readonly ISilenceEvaluation _inner;
            private readonly string _vesselId;
            private readonly double _ut;
            private bool _traced;

            public TracedEvaluation(ISilenceEvaluation inner, string vesselId, double ut)
            {
                _inner = inner;
                _vesselId = vesselId;
                _ut = ut;
            }

            public bool Done => _inner.Done;

            public SilenceDeadline Result => _inner.Result;

            public bool Advance(int maxSteps)
            {
                if (!_inner.Advance(maxSteps))
                {
                    return false;
                }
                if (!_traced)
                {
                    _traced = true;
                    SilenceTrace.Verdict(_vesselId, _inner.Result.Basis, _inner.Result.PredictedReacquisitionUt, _ut);
                }
                return true;
            }
        }

        /// <summary>
        /// The UT gap between consecutive looks at a vessel's contact state.
        ///
        /// <para>Two gates stack. The capture tick lives in
        /// <c>GonogoAddon.FixedUpdate</c> and admits one sample per
        /// <c>SampleCadence.IntervalUtAt</c> of the current rate (one UT second
        /// up to 10x, a tenth of a real second of game time above it), and a FixedUpdate itself
        /// covers <c>TimeWarp.fixedDeltaTime</c> of UT. The coarser of the two
        /// is the interval at which anyone is actually looking, so it both
        /// floors the sweep step and sets the largest term in the declare-lost
        /// grace.</para>
        ///
        /// <para>Read off <c>fixedDeltaTime</c> rather than the frame rate: the
        /// gate is a physics-tick gate, and wall-clock frames are neither what
        /// advances UT nor steady under load.</para>
        /// </summary>
        private static double ObservationQuantumSeconds() =>
            SampleCadence.ObservationQuantumUt(SampleCadence.IntervalUtAt(TimeWarp.CurrentRate), TimeWarp.fixedDeltaTime);

        public override void OnLoad(ConfigNode node)
        {
            base.OnLoad(node);
            try
            {
                SilenceTrackerPersistence.Load(_tracker, node);
            }
            catch (Exception ex)
            {
                GonogoLog.Error("SilenceTrackerScenario.OnLoad failed", ex);
            }
        }

        public override void OnSave(ConfigNode node)
        {
            base.OnSave(node);
            try
            {
                SilenceTrackerPersistence.Save(_tracker, node);
            }
            catch (Exception ex)
            {
                GonogoLog.Error("SilenceTrackerScenario.OnSave failed", ex);
            }
        }

        private void OnDestroy()
        {
            SilenceTrackerSink.Unbind();
        }
    }
}
