using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    public sealed partial class ChannelEngine
    {
        /// <summary>
        /// The node a lens topic, or a per-vessel topic whose craft cannot be
        /// resolved, records under while its key cannot be placed. No delay to it is
        /// ever known, so a reading there is held and a command to it refused until
        /// the key is placed.
        /// </summary>
        public const string UnplacedLensNode = "unplaced-lens";

        /// <summary>The refusal an operator reads when an order's subject has no known delay from the centre it was sent from.</summary>
        internal const string SubjectDelayUnknownDetail = "Not sent: this target's place on the network is not known";

        // Topics a reading was held on because no delay to its subject was known.
        // Courier-thread-only.
        private readonly HashSet<string> _heldForUnknownDelay = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>
        /// Whether any delay from <paramref name="vantage"/> to <paramref name="node"/>
        /// is known: a row written for the pair, for the vantage, or for the node where
        /// the node rows answer this vantage, or the vantage's own site. Every other
        /// node is timed by a rule of its own.
        /// </summary>
        internal bool DelayKnown(string vantage, string node)
        {
            if (node == UnplacedLensNode)
            {
                return false;
            }
            if (ActivePathUnknown && node == NodeId && vantage != MetaVantage)
            {
                return false;
            }
            if (!IsSubjectNode(node) || vantage == MetaVantage || IsOwnSite(vantage, node))
            {
                return true;
            }
            return _ledger.HasDelayFor(vantage, node);
        }

        /// <summary>Whether the node itself, or any centre, has a finite delay to <paramref name="node"/>. A reading on it is held while none has.</summary>
        private bool NodeDelayKnown(string node) =>
            node != UnplacedLensNode
            && !(ActivePathUnknown && node == NodeId)
            && (!IsSubjectNode(node) || _ledger.HasFiniteDelayTo(node, MetaVantage));

        private static bool IsSubjectNode(string node) =>
            node.StartsWith(FleetNodePrefix, StringComparison.Ordinal)
            || node.StartsWith(CentreNodePrefix, StringComparison.Ordinal);

        private string? _fallbackHome;
        private bool _fallbackSet;
        private bool _fallbackForNoCentres;

        /// <summary>
        /// Courier thread: names the vantages the node rows answer, the home centre
        /// and a connection standing at no centre. Every node row is a figure seen
        /// from home (the active craft's delay home, a craft's downlink, the ledger's
        /// ground network), so any other centre reads a node unknown until a row of
        /// its own is written. With no centre active there is no other place to
        /// stand, so the rows answer every vantage.
        /// </summary>
        private void RefreshFallbackVantages()
        {
            var noCentres = _activeCentreIds.Count == 0;
            var home = noCentres ? null : HomeCentre();
            if (_fallbackSet && noCentres == _fallbackForNoCentres && home == _fallbackHome)
            {
                return;
            }
            _fallbackSet = true;
            _fallbackForNoCentres = noCentres;
            _fallbackHome = home;
            if (noCentres)
            {
                _ledger.SetFallbackVantages(null);
                return;
            }
            _ledger.SetFallbackVantages(home == null
                ? new[] { CommandCentres.FreshConnectionVantage.None }
                : new[] { CommandCentres.FreshConnectionVantage.None, home });
        }

        // The centre set the own-site rows were last pinned for, and the rows. Courier-thread-only.
        private HashSet<string>? _ownSitesPinnedFor;
        private readonly HashSet<(string Vantage, string Node)> _ownSiteRows = new HashSet<(string, string)>();

        /// <summary>
        /// Courier thread: writes a zero row from each active centre to its own
        /// site, its ground station's node and, for a crewed centre, its own craft's,
        /// and lets go of the rows of a centre that is no longer active.
        /// </summary>
        private void PinOwnSites()
        {
            var centres = _activeCentreIds;
            if (ReferenceEquals(centres, _ownSitesPinnedFor))
            {
                return;
            }
            _ownSitesPinnedFor = centres;

            var next = new HashSet<(string Vantage, string Node)>();
            foreach (var centre in centres)
            {
                next.Add((centre, CentreNodePrefix + centre));
                if (centre.StartsWith(VesselCentrePrefix, StringComparison.Ordinal))
                {
                    next.Add((centre, FleetNodePrefix + centre.Substring(VesselCentrePrefix.Length)));
                }
            }
            foreach (var row in _ownSiteRows)
            {
                if (!next.Contains(row))
                {
                    _network.ClearDelay(row.Vantage, row.Node);
                }
            }
            _ownSiteRows.Clear();
            foreach (var row in next)
            {
                _network.SetDelay(row.Vantage, row.Node, 0.0);
                _ownSiteRows.Add(row);
            }
        }

        /// <summary>Whether <paramref name="node"/> is where <paramref name="vantage"/> itself stands: its own ground station, or its own craft.</summary>
        private static bool IsOwnSite(string vantage, string node)
        {
            if (node.Length == CentreNodePrefix.Length + vantage.Length
                && node.StartsWith(CentreNodePrefix, StringComparison.Ordinal)
                && node.EndsWith(vantage, StringComparison.Ordinal))
            {
                return true;
            }
            return vantage.StartsWith(VesselCentrePrefix, StringComparison.Ordinal)
                && node.Length == FleetNodePrefix.Length + vantage.Length - VesselCentrePrefix.Length
                && node.StartsWith(FleetNodePrefix, StringComparison.Ordinal)
                && string.CompareOrdinal(node, FleetNodePrefix.Length, vantage, VesselCentrePrefix.Length, vantage.Length - VesselCentrePrefix.Length) == 0;
        }

        /*
         * What a craft in contact said while no delay to it was known, by topic
         * and oldest first, and the craft's own seat that read each topic aboard
         * meanwhile with the first instant it read. A blackout's recording is
         * another thing and lives in _recordings: that did not leave the craft
         * until its link returned, while this left as it was said.
         * Courier-thread-only.
         */
        private readonly Dictionary<string, Recording> _untimed = new Dictionary<string, Recording>(StringComparer.Ordinal);
        private readonly Dictionary<string, (string Seat, double FromUt)> _untimedReadAboard =
            new Dictionary<string, (string Seat, double FromUt)>(StringComparer.Ordinal);

        /// <summary>
        /// Whether the active craft is there to be heard and no signal delay to it
        /// is known: a craft just switched to, or one in contact whose path has not
        /// been measured since the contact began. Not known is not zero, so
        /// everything the craft says is held and a command to it is refused.
        /// </summary>
        private bool ActivePathUnknown => _awaitingFirstMeasuredPath || _unmeasuredInContact;

        /// <summary>
        /// Courier thread, once per tick after the delay is read and before the
        /// link is applied: whether the active craft's path still waits for its
        /// first measurement in this contact. A save with no comms network has no
        /// path to measure, and a game with no active vessel has no craft.
        /// </summary>
        private void SettleWhetherActivePathIsKnown(TickJob tick, bool connected)
        {
            if (!_deliveryInputs.NetworkModelled)
            {
                _awaitingFirstMeasuredPath = false;
            }
            if (!connected || _noActiveVesselThisTick)
            {
                _pathMeasuredInContact = false;
                _unmeasuredInContact = false;
                return;
            }
            if (_pathMeasuredInContact || !_deliveryInputs.NetworkModelled)
            {
                _unmeasuredInContact = false;
                return;
            }
            // A snapshot that names no craft, as while a scene loads, says nothing of its path.
            if (_laneCraftThisTick != null)
            {
                _unmeasuredInContact = _activePathUnmeasured || tick.SignalDelay.Error != null;
            }
        }

        /// <summary>
        /// Holds one sample of a craft in contact while no delay to the craft is
        /// known, until <see cref="ReleaseReadingsNowTimed"/> can time it. The
        /// craft's own seat reads it at once, being no distance from it.
        /// </summary>
        private bool TryHoldUntimed(string topic, object? value, double ut)
        {
            var node = NodeFor(topic);
            if (NodeDelayKnown(node)
                || !SubjectConnected(node)
                || (_channelDeclarations.TryGetValue(topic, out var declaration) && declaration.Delay == DelayRole.TrueNow))
            {
                return false;
            }
            var seat = RecordForOwnSeat(topic, value, ut);
            if (seat != null && !_untimedReadAboard.ContainsKey(topic))
            {
                _untimedReadAboard[topic] = (seat, ut);
            }
            HoldIn(_untimed, topic, value, ut, _courier.ClaimSampleId(node));
            return true;
        }

        /// <summary>Notes every topic recorded on <paramref name="node"/> through its blackout, to be replayed once a delay to it is known.</summary>
        private void ReplayOnceTimed(string node)
        {
            foreach (var topic in _recordedWhileDark)
            {
                if (NodeFor(topic) == node)
                {
                    _heldForUnknownDelay.Add(topic);
                }
            }
        }

        /// <summary>Drops what <paramref name="node"/> said while no delay to it was known, for a craft whose delay never will be.</summary>
        private void DiscardUntimed(string node)
        {
            KeepRunsForSaves(_untimed, topic => NodeFor(topic) == node);
            foreach (var topic in new List<string>(_untimed.Keys))
            {
                if (NodeFor(topic) == node)
                {
                    _recordedBytes -= _untimed[topic].Bytes;
                    _untimed.Remove(topic);
                    _untimedReadAboard.Remove(topic);
                }
            }
        }

        /// <summary>
        /// Courier thread, after the tick's ledger is written: what was held for
        /// want of a delay goes out once its subject has one. A reading a craft in
        /// contact sent goes under the delay now known, so it lands one delay after
        /// the instant it describes, or now where that has already passed. What was
        /// recorded through a blackout is released as a recording is when a link
        /// returns. A subject whose link is down keeps both until it is heard again.
        /// </summary>
        private void ReleaseReadingsNowTimed(double ut)
        {
            ReleaseUntimed(ut);
            if (_heldForUnknownDelay.Count == 0)
            {
                return;
            }
            var released = new HashSet<string>(StringComparer.Ordinal);
            foreach (var topic in new List<string>(_heldForUnknownDelay))
            {
                var node = NodeFor(topic);
                if (!NodeDelayKnown(node))
                {
                    continue;
                }
                _heldForUnknownDelay.Remove(topic);
                if (SubjectConnected(node) && released.Add(node))
                {
                    ReplayInBlackoutBacklog(node, ut);
                }
            }
        }

        private void ReleaseUntimed(double ut)
        {
            if (_untimed.Count == 0)
            {
                return;
            }
            foreach (var topic in new List<string>(_untimed.Keys))
            {
                var node = NodeFor(topic);
                if (!NodeDelayKnown(node) || !SubjectConnected(node))
                {
                    continue;
                }
                var run = _untimed[topic];
                _untimed.Remove(topic);
                _recordedBytes -= run.Bytes;
                var readAboard = _untimedReadAboard.TryGetValue(topic, out var aboard);
                _untimedReadAboard.Remove(topic);
                var known = _network.StampFor(node);
                while (run.Count > 0)
                {
                    var sample = run.TakeHead();
                    var value = sample.Packed != null ? _heldSampleCodec.Unpack(sample.Packed) : sample.Value;
                    var seat = readAboard && sample.Ut >= aboard.FromUt ? aboard.Seat : null;
                    RecordThrough(topic, value, sample.Ut, known.NoSoonerThan(ut - sample.Ut, seat, TakerOf(topic)));
                }
            }
        }
    }
}
