using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host;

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
            var due = new List<(string Id, bool Connected)>();
            foreach (var vessel in FlightGlobals.Vessels)
            {
                if (vessel == null || vessel == active || !policy.Reports(vessel.vesselType.ToString()))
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
                if (CommsLinkLaneScope.Due(_said, id, connected, ut))
                {
                    due.Add((id, connected));
                    _reports.Note(id, ut);
                }
            }
            CommsLinkLaneScope.ForgetGone(_said, present);
            _reports.KeepOnly(present, active?.id.ToString());
            return due.Count == 0 ? null : new LinkReads(ut, due);
        }

        /// <summary>COURIER-THREAD: says each craft's link into its lane. No KSP access.</summary>
        internal void HandleOnCourier(object? captured)
        {
            if (captured is not LinkReads reads || _link == null)
            {
                return;
            }
            foreach (var (id, connected) in reads.Craft)
            {
                _link.PublishFor(
                    id,
                    new CommsLink { Connected = connected, Meta = new PayloadMeta { Source = "vessel:" + id } },
                    reads.Ut);
            }
        }

        private sealed class LinkReads
        {
            public LinkReads(double ut, List<(string Id, bool Connected)> craft)
            {
                Ut = ut;
                Craft = craft;
            }

            public double Ut { get; }
            public List<(string Id, bool Connected)> Craft { get; }
        }
    }
}
