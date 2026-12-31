using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Host.ActionGroups;
using Sitrep.Host.Comms;
using Sitrep.Host.Maneuver;
using Sitrep.Host.Propagation;
using Sitrep.Host.Propulsion;
using Sitrep.Host.Science;

namespace Gonogo.KSP
{
    /// <summary>
    /// Keeps every craft other than the active one reporting into its lane (see
    /// <see cref="ICraftLaneHost"/>), so a switch to it shows what its light has
    /// already brought instead of waiting a whole delay. A craft loaded within
    /// physics range reports its live readings; a craft on rails reports what the
    /// game holds of it, one craft at a time. How often, which craft and which
    /// readings are <see cref="CraftLanePolicy"/>'s to say.
    ///
    /// <para>Each craft is read by the same vessel-entry walk as the active craft,
    /// so a lane carries the same payloads. A group the game cannot read for a
    /// craft (a temperature or a flow of a craft on rails) is left out and that
    /// topic gets no reading, which a screen shows as no reading rather than
    /// zero.</para>
    ///
    /// <para>Part of the fleet scope, attached by <see cref="FleetChannels"/>, so it
    /// adds no Uplink of its own to the roster.</para>
    /// </summary>
    internal sealed class CraftLaneFeed
    {
        private static readonly PerfBudget LoadedBuildBudget = new PerfBudget(
            "CraftLaneFeed loaded craft read", threshold: 10, windowSec: 1.0, unit: "craft");

        private static readonly PerfBudget OnRailsBuildBudget = new PerfBudget(
            "CraftLaneFeed on-rails craft read", threshold: 5, windowSec: 1.0, unit: "craft");

        private ICraftLaneHost? _lanes;
        private IUplinkHost? _host;
        private IVesselJourneyWriter? _journeyWriter;

        // Main-thread-only: when each craft, and each loaded craft's parts, were last read, and its own thrust history.
        private readonly CraftReadClock _read = new CraftReadClock();
        private readonly CraftReadClock _partsRead = new CraftReadClock();
        private readonly Dictionary<Guid, ThrustObserver> _thrust = new Dictionary<Guid, ThrustObserver>();
        private readonly Dictionary<Guid, ChargeRateEstimator> _charge = new Dictionary<Guid, ChargeRateEstimator>();
        private int _onRailsCursor;

        /// <summary>Attaches the feed to <paramref name="host"/>; a host that keeps no lanes is left alone.</summary>
        public void Register(IUplinkHost host)
        {
            _host = host;
            _lanes = host as ICraftLaneHost;
            _journeyWriter = host as IVesselJourneyWriter;
            if (_lanes == null)
            {
                return;
            }
            host.AddSampledSource(CaptureOnMain, HandleOnCourier);
        }

        /// <summary>MAIN-THREAD: the craft due a reading this tick, each read whole.</summary>
        internal object? CaptureOnMain(KspSnapshot? snapshot)
        {
            // The craft gonogo reports is the one whose lane its own readings keep, so it is the one this feed leaves alone.
            if (!OtherCraft.CanBeRead(out var active))
            {
                return null;
            }
            if (active != null)
            {
                ForgetSystems(active.id);
            }
            var ut = snapshot != null ? snapshot.Ut : Planetarium.GetUniversalTime();
            var config = CommsCoreUplink.SignalDelayConfig;
            var reads = new List<CraftRead>();

            var policy = CraftLanePolicy.Current;
            // With none flown, craft are loaded only around a wreck, and the scene's origin stays near it.
            var activeAt = active != null ? active.GetWorldPos3D() : Vector3d.zero;
            // The game keeps a destroyed craft in its list while the player looks at the wreck, and it reports nothing after its end.
            var others = FlightGlobals.Vessels.Where(v => ActiveVesselScope.Living(v) != null && v != active && Reports(v)).ToList();
            var loaded = others
                .Where(v => v.loaded)
                .OrderBy(v => (v.GetWorldPos3D() - activeAt).sqrMagnitude)
                .Take(policy.MaxLoadedCraft);
            foreach (var vessel in loaded)
            {
                if (_read.Due(vessel.id, ut, policy.LoadedIntervalUt))
                {
                    LoadedBuildBudget.Record(1, ut);
                    Read(vessel, vessel.packed ? CraftBand.Packed : CraftBand.Unpacked, ut, config, policy, reads);
                }
            }

            var onRails = others.Where(v => !v.loaded).ToList();
            for (var tried = 0; tried < onRails.Count; tried++)
            {
                _onRailsCursor = (_onRailsCursor + 1) % onRails.Count;
                var vessel = onRails[_onRailsCursor];
                if (!_read.Due(vessel.id, ut, policy.OnRailsIntervalUt))
                {
                    continue;
                }
                OnRailsBuildBudget.Record(1, ut);
                Read(vessel, CraftBand.OnRails, ut, config, policy, reads);
                break;
            }

            ForgetGoneCraft();
            var proved = KspHost.TakeProvedStageFigures();
            return reads.Count == 0 && proved.Count == 0 ? null : new LaneCapture
            {
                Ut = ut,
                Bodies = snapshot != null && snapshot.Values.TryGetValue("bodies", out var bodies) ? bodies : null,
                Reads = reads,
                Proved = proved,
            };
        }

        private IMeasuredAirForces? AirForces() => _host != null ? CraftAirForces.Measuring(_host.Kernel) : null;

        private static bool Reports(Vessel vessel) => CraftLanePolicy.Current.Reports(vessel.vesselType.ToString());

        /* Only stock's groups can be read off any craft: another backend answers for the flown one alone. */
        private bool StockActionGroups() => _host != null && ActionGroupsElection.Elected(_host.Kernel) is StockActionGroupsBackend;

        /* The same holds for the planned burns: another planner answers for the flown craft alone. */
        private StockManeuverPlanBackend? StockPlanner() => _host != null ? ManeuverPlanElection.Elected(_host.Kernel) as StockManeuverPlanBackend : null;

        private IPropagationProvider? Propagation() => _host != null ? PropagationElection.Elected(_host.Kernel) : null;

        private bool StockScience() => _host != null && ScienceSources.ReadsAnyCraft(ScienceElection.Elected(_host.Kernel));

        /* A charge rate or a panel's mean may not run across a time this feed did not read the craft in. */
        private void ForgetSystems(Guid vesselId)
        {
            _charge.Remove(vesselId);
            KspHost.ForgetPanels(vesselId);
        }

        /// <summary>The craft's power, robotics and science. A craft on rails has only what its saved parts hold, which is no running figure and so no power.</summary>
        private Dictionary<string, object?>? Systems(Vessel vessel, Dictionary<string, object?> entry, CraftBand band, double ut, bool withParts)
        {
            if (band == CraftBand.OnRails)
            {
                ForgetSystems(vessel.id);
                var saved = KspHost.BuildSavedLaneSystems(vessel, StockScience());
                return saved == null ? null : CraftLanePolicy.Current.Filter(band, saved);
            }
            if (!_charge.TryGetValue(vessel.id, out var charge))
            {
                charge = new ChargeRateEstimator();
                _charge[vessel.id] = charge;
            }
            var systems = KspHost.BuildLaneSystems(vessel, entry, charge, ut, withParts, StockScience());
            if (withParts)
            {
                KspHost.WatchPanels(vessel);
            }
            return systems == null ? null : CraftLanePolicy.Current.Filter(band, systems);
        }

        private void Read(Vessel vessel, CraftBand band, double ut, SignalDelayConfig config, CraftLanePolicy policy, List<CraftRead> reads)
        {
            _read.Note(vessel.id, ut);
            var withParts = band == CraftBand.OnRails || _partsRead.Due(vessel.id, ut, policy.LoadedPartsIntervalUt);
            if (withParts)
            {
                _partsRead.Note(vessel.id, ut);
            }
            if (!_thrust.TryGetValue(vessel.id, out var thrust))
            {
                thrust = new ThrustObserver();
                _thrust[vessel.id] = thrust;
            }
            try
            {
                var (oneWay, _) = FleetCommsReader.ReadVessel(vessel, config);
                Dictionary<string, object?>? savedTanks = null;
                if (policy.HoldsSavedTanks(band))
                {
                    var tanks = new Dictionary<string, object?>();
                    FleetChannels.AddSavedTanks(vessel, tanks);
                    savedTanks = TrackingStationVesselResourcesBuilder.Build(tanks);
                }
                var entry = KspHost.BuildLaneVesselEntry(vessel, thrust, ut, AirForces, StockActionGroups(), StockPlanner(), Propagation(), withParts);
                reads.Add(new CraftRead
                {
                    Id = vessel.id.ToString(),
                    Entry = policy.Filter(band, entry),
                    Systems = Systems(vessel, entry, band, ut, withParts),
                    SavedTanks = savedTanks,
                    OneWaySeconds = oneWay,
                    Journey = FleetCommsReader.ReadVesselJourney(vessel, config),
                });
            }
            catch (Exception ex)
            {
                // Nothing rather than half a craft: a reading built from a part of the walk would be taken for the whole.
                GonogoLog.WarnLimited("craft lane read failed for vessel " + vessel.id + ", omitting", ex);
            }
        }

        private void ForgetGoneCraft()
        {
            if (_read.Count <= FlightGlobals.Vessels.Count)
            {
                return;
            }
            var present = new HashSet<Guid>(FlightGlobals.Vessels.Where(v => v != null).Select(v => v.id));
            _read.KeepOnly(present);
            _partsRead.KeepOnly(present);
            KspHost.LaneCommsSettles.KeepOnly(present);
            foreach (var id in _thrust.Keys.Where(id => !present.Contains(id)).ToList())
            {
                _thrust.Remove(id);
                ForgetSystems(id);
            }
        }

        /// <summary>COURIER-THREAD: times each craft read, then keeps its readings in its lane.</summary>
        internal void HandleOnCourier(object? captured)
        {
            if (captured is not LaneCapture capture || _lanes == null)
            {
                return;
            }
            foreach (var read in capture.Reads)
            {
                // Its delay first, so its readings are timed by its own light rather than held as a craft never heard.
                if (read.OneWaySeconds.HasValue)
                {
                    _host?.SetVesselDelay(read.Id, read.OneWaySeconds.Value);
                    if (read.Journey != null)
                    {
                        _journeyWriter?.SetVesselJourney(read.Id, read.Journey);
                    }
                }
                _lanes.WriteCraftSnapshot(read.Id, CraftLaneSnapshot.Of(capture.Ut, read.Entry, capture.Bodies, read.Systems));
                if (read.SavedTanks != null)
                {
                    _lanes.HoldCraftFact(read.Id, ChannelEngine.SavedTanksFact, read.SavedTanks, capture.Ut);
                }
            }
            foreach (var proved in capture.Proved)
            {
                var then = CraftLaneSnapshot.Of(proved.Ut, new Dictionary<string, object?> { ["deltaV"] = proved.Figures }, capture.Bodies);
                _lanes.StateProvedReading(proved.VesselId, StageDeltaVViewProvider.StagesTopic, then);
                _lanes.StateProvedReading(proved.VesselId, StageDeltaVViewProvider.SummaryTopic, then);
            }
        }

        private sealed class LaneCapture
        {
            public double Ut { get; set; }
            public object? Bodies { get; set; }
            public List<CraftRead> Reads { get; set; } = new List<CraftRead>();
            public IReadOnlyList<ProvedFigures> Proved { get; set; } = Array.Empty<ProvedFigures>();
        }

        private sealed class CraftRead
        {
            public string Id { get; set; } = string.Empty;
            public Dictionary<string, object?> Entry { get; set; } = new Dictionary<string, object?>();
            public Dictionary<string, object?>? Systems { get; set; }
            public object? SavedTanks { get; set; }
            public double? OneWaySeconds { get; set; }
            public Journey? Journey { get; set; }
        }
    }
}
