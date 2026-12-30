using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Host.Comms;

namespace Gonogo.KSP
{
    /// <summary>
    /// Keeps every craft other than the active one saying its link into its own
    /// <c>comms.link</c> lane, so a switch to it shows whether it is in contact as of
    /// what its light has already brought, instead of waiting a whole delay. The link
    /// is the same read the delivery ledger is given for that craft
    /// (<see cref="FleetLinkReader"/>), so the two never disagree; a craft whose link
    /// cannot be read says nothing.
    ///
    /// <para>A connected craft's delay goes with its link, measured over the same route.
    /// The engine sends a report under the delay it holds for the craft, and just after
    /// a load it holds none, so a link said alone then would reach no centre.</para>
    ///
    /// <para>Needs a host whose publisher for <c>comms.link</c> keeps a reading per
    /// craft (<see cref="ICraftReadingPublisher"/>); with any other host it registers
    /// nothing.</para>
    /// </summary>
    internal sealed class CommsLinkLaneFeed
    {
        private static readonly PerfBudget ReadBudget = new PerfBudget(
            "CommsLinkLaneFeed craft link reads", threshold: 1500, windowSec: 1.0, unit: "craft");

        private readonly CraftLinkReports _reports;
        private ICraftReadingPublisher? _link;
        private IUplinkHost? _host;
        private IVesselJourneyWriter? _journeyWriter;

        // Main-thread-only: what each craft's lane was last told, and when.
        private readonly Dictionary<string, (bool Connected, double Ut)> _said = new Dictionary<string, (bool Connected, double Ut)>(StringComparer.Ordinal);

        /// <param name="reports">Told of every link said here.</param>
        public CommsLinkLaneFeed(CraftLinkReports reports) => _reports = reports;

        public void RegisterInto(IUplinkHost host, IChannelPublisher? link)
        {
            _link = link as ICraftReadingPublisher;
            if (_link == null)
            {
                return;
            }
            _host = host;
            _journeyWriter = host as IVesselJourneyWriter;
            host.AddSampledSource(CaptureOnMain, HandleOnCourier);
        }

        /// <summary>MAIN-THREAD: each craft's link that is due to be said, or null.</summary>
        internal object? CaptureOnMain(KspSnapshot? snapshot)
        {
            // The active craft's link is the capture's own, said through the ordinary publish.
            if (!OtherCraft.CanBeRead(out var active))
            {
                return null;
            }
            var ut = snapshot != null ? snapshot.Ut : Planetarium.GetUniversalTime();
            var config = CommsCoreUplink.SignalDelayConfig;
            var policy = CraftLanePolicy.Current;
            var present = new HashSet<string>(StringComparer.Ordinal);
            var due = new List<LinkRead>();
            foreach (var vessel in FlightGlobals.Vessels)
            {
                if (ActiveVesselScope.Living(vessel) == null || vessel == active || !policy.Reports(vessel.vesselType.ToString()))
                {
                    continue;
                }
                var id = vessel.id.ToString();
                present.Add(id);
                ReadBudget.Record(1, ut);
                if (FleetLinkReader.Shared.Read(vessel, config, ut) is not bool connected)
                {
                    continue;
                }
                // The route is walked only for a craft whose link would be said.
                if (!CommsLinkLaneScope.Stands(_said, id, connected, ut))
                {
                    var read = Read(vessel, id, connected, config, ut);
                    if (CommsLinkLaneScope.Due(_said, id, connected, read.OneWaySeconds.HasValue, ut))
                    {
                        due.Add(read);
                        _reports.Note(id, ut);
                    }
                }
            }
            CommsLinkLaneScope.ForgetGone(_said, present);
            _reports.KeepOnly(present, active?.id.ToString());
            return due.Count == 0 ? null : new LinkReads(ut, due);
        }

        private static LinkRead Read(Vessel vessel, string id, bool connected, SignalDelayConfig config, double ut)
        {
            if (!connected)
            {
                return new LinkRead(id, connected, null, null);
            }
            if (config.CutForNoCommsModel)
            {
                return new LinkRead(id, connected, 0.0, null);
            }
            var route = FleetLinkReader.Shared.Route(vessel, config, ut);
            return new LinkRead(id, connected, RoutedPathDelay.OneWaySeconds(route, config), RoutedPathDelay.JourneyFor(route, config));
        }

        /// <summary>COURIER-THREAD: says each craft's delay, then its link into its lane. No KSP access.</summary>
        internal void HandleOnCourier(object? captured)
        {
            if (captured is not LinkReads reads || _link == null)
            {
                return;
            }
            foreach (var read in reads.Craft)
            {
                if (read.OneWaySeconds is { } oneWay)
                {
                    _host?.SetVesselDelay(read.Id, oneWay);
                    // After the delay, which lets go of any journey held for the craft.
                    if (read.Journey != null)
                    {
                        _journeyWriter?.SetVesselJourney(read.Id, read.Journey);
                    }
                }
                _link.PublishFor(
                    read.Id,
                    new CommsLink { Connected = read.Connected, Meta = new PayloadMeta { Source = "vessel:" + read.Id } },
                    reads.Ut);
            }
        }

        internal sealed class LinkRead
        {
            public LinkRead(string id, bool connected, double? oneWaySeconds, Journey? journey)
            {
                Id = id;
                Connected = connected;
                OneWaySeconds = oneWaySeconds;
                Journey = journey;
            }

            public string Id { get; }
            public bool Connected { get; }
            public double? OneWaySeconds { get; }
            public Journey? Journey { get; }
        }

        internal sealed class LinkReads
        {
            public LinkReads(double ut, List<LinkRead> craft)
            {
                Ut = ut;
                Craft = craft;
            }

            public double Ut { get; }
            public List<LinkRead> Craft { get; }
        }
    }
}
