using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// What each command centre has heard of each craft: the newest
    /// <see cref="CraftState"/> to have reached it, kept as it arrives.
    ///
    /// <para>It listens at every centre for every craft that has ever been
    /// recorded, whether or not anyone is planning for that centre yet, so a
    /// centre someone sits down at later already knows what it has been
    /// told. Courier thread only.</para>
    /// </summary>
    public sealed class CentreHearing
    {
        private sealed class Ear
        {
            /// <summary>The newest state each craft has been heard to say, by node id.</summary>
            public Dictionary<string, CraftState> Heard { get; } = new Dictionary<string, CraftState>(StringComparer.Ordinal);

            /// <summary>The newest sighting of each object, by node id.</summary>
            public Dictionary<string, CraftSighting> Seen { get; } = new Dictionary<string, CraftSighting>(StringComparer.Ordinal);

            /// <summary>What is known of each craft from the two together: see <see cref="CraftSighting.Known"/>.</summary>
            public Dictionary<string, CraftState> Known { get; } = new Dictionary<string, CraftState>(StringComparer.Ordinal);

            public Dictionary<string, Action> Stop { get; } = new Dictionary<string, Action>(StringComparer.Ordinal);

            /// <summary>Stops listening for home's judgement alone, for each craft nothing else is listened for from, by bare guid.</summary>
            public Dictionary<string, Action> StopVerdict { get; } = new Dictionary<string, Action>(StringComparer.Ordinal);

            /// <summary>Whether each craft's radio answers, as last heard here, by node id.</summary>
            public Dictionary<string, bool> Link { get; } = new Dictionary<string, bool>(StringComparer.Ordinal);

            /// <summary>The newest reading of each craft's radio to have arrived here, by node id.</summary>
            public Dictionary<string, ContactRadio> Radio { get; } = new Dictionary<string, ContactRadio>(StringComparer.Ordinal);

            /// <summary>The newest word of which centres can hear each craft to have arrived here, by node id.</summary>
            public Dictionary<string, CraftReach> Reach { get; } = new Dictionary<string, CraftReach>(StringComparer.Ordinal);

            /// <summary>The newest report from each crewed centre to have arrived here, by the reporting centre's id.</summary>
            public Dictionary<string, CentreReport> Reports { get; } = new Dictionary<string, CentreReport>(StringComparer.Ordinal);

            /// <summary>The forecasts for each craft to have arrived here, by node id, oldest first: see <see cref="ForecastAt(string, string)"/>.</summary>
            public Dictionary<string, List<CraftForecast>> Forecasts { get; } = new Dictionary<string, List<CraftForecast>>(StringComparer.Ordinal);

            /// <summary>The newest home judgement of each craft to have arrived here, by node id.</summary>
            public Dictionary<string, HomeVerdict> Verdicts { get; } = new Dictionary<string, HomeVerdict>(StringComparer.Ordinal);

            /// <summary>The ended and lost craft the player has taken off this centre's catalog, by node id. A lost one leaves when this centre knows it is heard again.</summary>
            public HashSet<string> Dismissed { get; } = new HashSet<string>(StringComparer.Ordinal);

            /* The earliest instant each ended craft was said or seen to be gone. A wreck is
             * reported again when the game takes it away, and that is not a later end */
            public Dictionary<string, double> EndedUt { get; } = new Dictionary<string, double>(StringComparer.Ordinal);

            /// <summary>A count that moves each time what this centre knows of its contact with some craft may have changed.</summary>
            public long Contacts { get; set; }

            public long News { get; set; }

            /// <summary>How many radio readings have arrived here. Apart from <see cref="News"/>, which a plan is checked against: a reading changes no plan.</summary>
            public long Readings { get; set; }
        }

        /// <summary>
        /// The most forecasts kept for one craft at one centre, past which the
        /// oldest goes. Each is one silence that began before word of the contact
        /// ahead of it had arrived, so more than a few takes a craft that is lost
        /// and found many times inside one signal delay.
        /// </summary>
        private const int MostForecastsKept = 8;

        private readonly ICraftStateHost _host;
        private readonly Action<string, string>? _onHeard;
        private readonly Dictionary<string, Ear> _ears = new Dictionary<string, Ear>(StringComparer.Ordinal);

        /// <summary>
        /// What each centre that is not listed just now had heard when it was
        /// last listened at, or was restored with. A centre is missing from
        /// the game's list for the first ticks of a resumed game, while its
        /// ground stations and crewed craft are still being built, and through
        /// any moment it has no pilot. It is the same centre when it is listed
        /// again, and knows what it knew.
        /// </summary>
        private readonly Dictionary<string, Ear> _away = new Dictionary<string, Ear>(StringComparer.Ordinal);
        private readonly HashSet<string> _craft = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>The node ids of the craft the game listed at the last look that read them, or null when none has since the last reset.</summary>
        private HashSet<string>? _inGame;

        /// <param name="host">Where each craft's states are heard.</param>
        /// <param name="onHeard">Told the centre and the craft each time news of that craft reaches that centre.</param>
        public CentreHearing(ICraftStateHost host, Action<string, string>? onHeard = null)
        {
            _host = host;
            _onHeard = onHeard;
            host.OnCraftReleased(StopListeningFor);
        }

        /// <summary>
        /// Stops listening for a craft nothing more can arrive from, at every
        /// centre. What each centre heard of it is kept: a centre goes on knowing
        /// what it last knew of a craft that is gone.
        /// </summary>
        private void StopListeningFor(string vesselId)
        {
            _craft.Remove(vesselId);
            foreach (var ear in _ears.Values)
            {
                if (ear.Stop.TryGetValue(vesselId, out var stop))
                {
                    ear.Stop.Remove(vesselId);
                    stop();
                }
            }
        }

        /// <summary>
        /// Listens at each of <paramref name="centres"/> for every known craft
        /// and for each of <paramref name="craft"/>, and stops listening at a
        /// centre that is no longer one.
        /// </summary>
        /// <param name="centres">Every active command centre.</param>
        /// <param name="craft">Craft recorded this pass, by bare guid.</param>
        public void Listen(IReadOnlyCollection<string> centres, IEnumerable<string> craft)
        {
            foreach (var vesselId in craft)
            {
                _craft.Add(vesselId);
            }
            foreach (var centre in new List<string>(_ears.Keys))
            {
                if (!Contains(centres, centre))
                {
                    Deafen(centre);
                }
            }
            foreach (var centre in centres)
            {
                if (!_ears.TryGetValue(centre, out var ear))
                {
                    if (_away.TryGetValue(centre, out ear))
                    {
                        _away.Remove(centre);
                        // Listed again: whatever is planned for it is planned from what it knows.
                        ear.News++;
                    }
                    else
                    {
                        ear = new Ear();
                    }
                    _ears[centre] = ear;
                }
                foreach (var vesselId in _craft)
                {
                    if (ear.Stop.ContainsKey(vesselId))
                    {
                        continue;
                    }
                    // Placed before the subscribe, which may deliver at once.
                    ear.Stop[vesselId] = () => { };
                    if (ear.StopVerdict.TryGetValue(vesselId, out var stopVerdictAlone))
                    {
                        ear.StopVerdict.Remove(vesselId);
                        stopVerdictAlone();
                    }
                    var listeningEar = ear;
                    var listeningCentre = centre;
                    var stopState = _host.HearCraftState(vesselId, centre, state =>
                    {
                        if (Heard(listeningEar, state))
                        {
                            _onHeard?.Invoke(listeningCentre, state.Id);
                        }
                    });
                    var nodeId = CraftStateRecorder.VesselPrefix + vesselId;
                    // Seeing a craft is not hearing from it: nothing that waits for the craft's own word is told.
                    var stopSeen = _host.HearCraftSighting(vesselId, centre, sighting => Seen(listeningEar, sighting));
                    var stopLink = _host.HearCraftLink(vesselId, centre, connected =>
                    {
                        if (!listeningEar.Link.TryGetValue(nodeId, out var was) || was != connected)
                        {
                            listeningEar.Link[nodeId] = connected;
                            listeningEar.News++;
                        }
                    });
                    var stopRadio = _host.HearCraftRadio(vesselId, centre, radio =>
                    {
                        // An older reading arriving after a newer one, down a path that has since shortened, changes nothing.
                        if (!listeningEar.Radio.TryGetValue(nodeId, out var held) || held.CapturedUt < radio.CapturedUt)
                        {
                            listeningEar.Radio[nodeId] = radio;
                            listeningEar.Readings++;
                        }
                    });
                    var stopReach = _host.HearCraftReach(vesselId, centre, reach => Reached(listeningCentre, listeningEar, reach));
                    var stopReport = _host.HearCentreReport(vesselId, centre, report => Reported(listeningEar, report));
                    var stopForecast = _host.HearCraftForecast(vesselId, centre, forecast => Forecast(listeningCentre, listeningEar, forecast));
                    var stopVerdict = _host.HearHomeVerdict(vesselId, centre, verdict => Judged(listeningEar, nodeId, verdict));
                    ear.Stop[vesselId] = () =>
                    {
                        stopState();
                        stopSeen();
                        stopLink();
                        stopRadio();
                        stopReach();
                        stopReport();
                        stopForecast();
                        stopVerdict();
                    };
                }
            }
        }

        /// <summary>
        /// Listens at every centre for home's judgement of each of
        /// <paramref name="craft"/>, by bare guid, that is no longer listened for:
        /// home goes on judging a craft after the last word the craft sent.
        /// </summary>
        public void ListenForVerdicts(IEnumerable<string> craft)
        {
            foreach (var vesselId in craft)
            {
                foreach (var pair in _ears)
                {
                    var ear = pair.Value;
                    if (ear.Stop.ContainsKey(vesselId) || ear.StopVerdict.ContainsKey(vesselId))
                    {
                        continue;
                    }
                    var nodeId = CraftStateRecorder.VesselPrefix + vesselId;
                    // Placed before the subscribe, which may deliver at once.
                    ear.StopVerdict[vesselId] = () => { };
                    ear.StopVerdict[vesselId] = _host.HearHomeVerdict(vesselId, pair.Key, verdict => Judged(ear, nodeId, verdict));
                }
            }
        }

        private static void Judged(Ear ear, string nodeId, HomeVerdict verdict)
        {
            ear.Verdicts[nodeId] = verdict;
            if (verdict.State == HomeVerdictState.Nominal)
            {
                ListAgain(ear, nodeId);
            }
            ear.Contacts++;
        }

        /// <summary>Forgets the dismissal of a craft that has been heard again. One this centre knows has ended stays dismissed.</summary>
        private static void ListAgain(Ear ear, string nodeId)
        {
            if (!ear.Known.TryGetValue(nodeId, out var known) || known.Exists)
            {
                ear.Dismissed.Remove(nodeId);
            }
        }

        /// <summary>
        /// What <paramref name="centre"/> knows of each craft it has heard from
        /// or seen, gone ones included: where each is as it was last seen or
        /// heard, whichever is newer, and the rest as it was last heard.
        /// </summary>
        public IReadOnlyCollection<CraftState> HeardAt(string centre) =>
            _ears.TryGetValue(centre, out var ear) ? ear.Known.Values : (IReadOnlyCollection<CraftState>)Array.Empty<CraftState>();

        /// <summary>The newest state each craft itself sent that has reached <paramref name="centre"/>, gone ones included, with nothing of what was seen.</summary>
        public IReadOnlyCollection<CraftState> SaidAt(string centre) =>
            _ears.TryGetValue(centre, out var ear) ? ear.Heard.Values : (IReadOnlyCollection<CraftState>)Array.Empty<CraftState>();

        /// <summary>
        /// How <paramref name="centre"/> knows where the craft is: seen, when its
        /// newest sighting is newer than the newest state heard from it, otherwise
        /// heard; with the UT that place was true at. Null when it knows neither.
        /// </summary>
        public (RosterPlaceSource Source, double AsOfUt)? PlaceAt(string centre, string nodeId)
        {
            if (!_ears.TryGetValue(centre, out var ear))
            {
                return null;
            }
            ear.Heard.TryGetValue(nodeId, out var heard);
            ear.Seen.TryGetValue(nodeId, out var seen);
            if (seen != null && (heard == null || heard.CapturedUt < seen.CapturedUt))
            {
                return (RosterPlaceSource.Seen, seen.CapturedUt);
            }
            return heard != null ? (RosterPlaceSource.Heard, heard.CapturedUt) : ((RosterPlaceSource, double)?)null;
        }

        /// <summary>
        /// Whether <paramref name="centre"/> has heard that the craft's radio
        /// answers: true or false as its last report said, or null when no
        /// report of it has reached the centre.
        /// </summary>
        public bool? LinkAt(string centre, string nodeId) =>
            _ears.TryGetValue(centre, out var ear) && ear.Link.TryGetValue(nodeId, out var connected) ? connected : (bool?)null;

        /// <summary>The newest reading of the craft's radio to have reached <paramref name="centre"/>, or null when none has.</summary>
        public ContactRadio? RadioAt(string centre, string nodeId) =>
            _ears.TryGetValue(centre, out var ear) && ear.Radio.TryGetValue(nodeId, out var radio) ? radio : null;

        /// <summary>The newest word of which centres can hear the craft to have reached <paramref name="centre"/>, or null when none has.</summary>
        public CraftReach? ReachAt(string centre, string nodeId) =>
            _ears.TryGetValue(centre, out var ear) && ear.Reach.TryGetValue(nodeId, out var reach) ? reach : null;

        /// <summary>What <paramref name="centre"/> knows of its contact with the craft, or null when nothing about it has reached the centre.</summary>
        public CentreContact? ContactAt(string centre, string nodeId) =>
            _ears.TryGetValue(centre, out var ear) ? ContactOf(centre, ear, nodeId) : null;

        private static CentreContact? ContactOf(string centre, Ear ear, string nodeId)
        {
            ear.Known.TryGetValue(nodeId, out var known);
            ear.Heard.TryGetValue(nodeId, out var heard);
            ear.Reach.TryGetValue(nodeId, out var reach);
            return CentreContact.Of(centre, known, heard, reach);
        }

        /// <summary>
        /// What <paramref name="centre"/> knows of where the craft is, or null
        /// when it knows nothing of it or knows it is gone: see <see cref="CraftFix"/>.
        /// </summary>
        /// <param name="bodyRadius">The radius of the body at an index, in metres, or null when none was read.</param>
        public CraftFix? FixAt(string centre, string nodeId, Func<int, double>? bodyRadius = null)
        {
            if (!_ears.TryGetValue(centre, out var ear) || !ear.Known.TryGetValue(nodeId, out var known) || !known.Exists)
            {
                return null;
            }
            var contact = ContactAt(centre, nodeId);
            var inContact = contact?.State == CentreContactState.InContact;
            var lastKnown = known.CapturedUt;
            if (known.Settled && contact?.LastContactUt is double lastContact && lastContact > lastKnown)
            {
                lastKnown = lastContact;
            }
            return new CraftFix(known, inContact, lastKnown, bodyRadius?.Invoke(known.BodyIndex) ?? 0.0);
        }

        /// <summary>What <paramref name="centre"/> knows of its contact with every craft it knows anything of, by node id.</summary>
        public Dictionary<string, CentreContact> ContactsAt(string centre)
        {
            var contacts = new Dictionary<string, CentreContact>(StringComparer.Ordinal);
            if (!_ears.TryGetValue(centre, out var ear))
            {
                return contacts;
            }
            var ids = new HashSet<string>(ear.Known.Keys, StringComparer.Ordinal);
            ids.UnionWith(ear.Reach.Keys);
            foreach (var id in ids)
            {
                var contact = ContactAt(centre, id);
                if (contact != null)
                {
                    contacts[id] = contact.Value;
                }
            }
            return contacts;
        }

        /// <summary>
        /// How <paramref name="centre"/> learned the craft left the game, or
        /// null while it knows of no end: heard, from the craft's last state over
        /// a link, or seen. Where both have reached it, the craft's own word is
        /// what it knows. The instant is that of the first word or sighting of the end.
        /// </summary>
        public (RosterPlaceSource Source, double Ut, CraftEnd End)? EndAt(string centre, string nodeId)
        {
            if (!_ears.TryGetValue(centre, out var ear) || !ear.Known.TryGetValue(nodeId, out var known) || known.Exists)
            {
                return null;
            }
            ear.Heard.TryGetValue(nodeId, out var heard);
            var source = heard != null && !heard.Exists && heard.CapturedUt >= known.CapturedUt ? RosterPlaceSource.Heard : RosterPlaceSource.Seen;
            return (source, ear.EndedUt[nodeId], known.End ?? CraftEnd.Absorbed);
        }

        /// <summary>What became of the crew of a craft <paramref name="centre"/> knows the player ended from the Tracking Station, or null when none was read.</summary>
        public CrewAtEnd? EndCrewAt(string centre, string nodeId) =>
            _ears.TryGetValue(centre, out var ear) && ear.Known.TryGetValue(nodeId, out var known) && !known.Exists ? known.EndCrew : null;

        /// <summary>
        /// Whether <paramref name="centre"/> knows home has declared the craft
        /// lost, and has not heard from it since nor learned it is gone.
        /// </summary>
        public bool LostAt(string centre, string nodeId) =>
            VerdictAt(centre, nodeId)?.State == HomeVerdictState.Lost && ContactAt(centre, nodeId)?.State == CentreContactState.Silent;

        /// <summary>
        /// Takes a craft <paramref name="centre"/> knows has ended or been
        /// declared lost off its catalog. Returns false, and takes nothing off,
        /// when the centre knows of neither.
        /// </summary>
        public bool Dismiss(string centre, string nodeId)
        {
            if (EndAt(centre, nodeId) == null && !LostAt(centre, nodeId))
            {
                return false;
            }
            var ear = _ears[centre];
            if (ear.Dismissed.Add(nodeId))
            {
                ear.News++;
            }
            return true;
        }

        /// <summary>Whether the player has taken the ended or lost craft off <paramref name="centre"/>'s catalog.</summary>
        public bool DismissedAt(string centre, string nodeId) =>
            _ears.TryGetValue(centre, out var ear) && ear.Dismissed.Contains(nodeId);

        /// <summary>The forecast for the craft as <paramref name="centre"/> knows it from its own contact with the craft, or null when none has reached it.</summary>
        public CraftForecast? ForecastAt(string centre, string nodeId) =>
            ForecastAt(centre, nodeId, ContactAt(centre, nodeId)?.LastContactUt);

        /// <summary>
        /// The forecast for the craft that <paramref name="centre"/> can know of
        /// when the last contact it has heard of was at
        /// <paramref name="lastContactUt"/>, or null when none has reached it.
        ///
        /// <para>The ground makes a forecast at the instant it loses or regains
        /// the craft, which is before word of either can have arrived. So the
        /// forecast of one silence stands until the centre has heard of contact
        /// after that silence began, and only then gives way to the next.</para>
        /// </summary>
        public CraftForecast? ForecastAt(string centre, string nodeId, double? lastContactUt)
        {
            if (!_ears.TryGetValue(centre, out var ear) || !ear.Forecasts.TryGetValue(nodeId, out var kept))
            {
                return null;
            }
            var at = 0;
            while (at < kept.Count - 1 && GivesWay(kept[at], lastContactUt))
            {
                at++;
            }
            return kept[at];
        }

        /// <summary>Whether a centre that last heard of contact at <paramref name="lastContactUt"/> knows the silence of <paramref name="forecast"/> is over. One of no silence always gives way.</summary>
        private static bool GivesWay(CraftForecast forecast, double? lastContactUt) =>
            !(forecast.OnsetUt is double onset) || lastContactUt > onset;

        /// <summary>The newest home judgement of the craft to have reached <paramref name="centre"/>, or null when none has.</summary>
        public HomeVerdict? VerdictAt(string centre, string nodeId) =>
            _ears.TryGetValue(centre, out var ear) && ear.Verdicts.TryGetValue(nodeId, out var verdict) ? verdict : null;

        /// <summary>A count that moves each time what <paramref name="centre"/> knows of its contact with some craft may have changed.</summary>
        public long ContactNewsAt(string centre) => _ears.TryGetValue(centre, out var ear) ? ear.Contacts : 0;

        /// <summary>The newest report from each crewed centre to have reached <paramref name="centre"/>, by the reporting centre's id.</summary>
        public IReadOnlyCollection<CentreReport> ReportsAt(string centre) =>
            _ears.TryGetValue(centre, out var ear) ? ear.Reports.Values : (IReadOnlyCollection<CentreReport>)Array.Empty<CentreReport>();

        /// <summary>
        /// What the home centre knows of contact with a craft from every centre
        /// whose word has reached it, or null when none has word of the craft.
        ///
        /// <para>Each ground station is the home centre's own antenna, so what
        /// each has heard counts at home as it arrives there. A crewed centre's
        /// contact counts once its report has reached home over its own link, and
        /// only while the ground can hear that centre: a report from a centre the
        /// ground has lost says only that it was in contact when it was sent.
        /// They are put together by <see cref="CentreContact.Consolidated"/>.</para>
        /// </summary>
        /// <param name="home">The home centre's id.</param>
        /// <param name="groundCentres">Every ground station, the home centre among them or not.</param>
        /// <param name="nodeId">The craft, as <c>vessel:&lt;guid&gt;</c>.</param>
        public CentreContact? HomeContactAt(string home, IEnumerable<string> groundCentres, string nodeId)
        {
            var views = new List<CentreContact>();
            void Add(CentreContact? contact)
            {
                if (contact != null)
                {
                    views.Add(contact.Value);
                }
            }
            var grounds = new List<string> { home };
            foreach (var ground in groundCentres)
            {
                if (ground != home)
                {
                    grounds.Add(ground);
                }
            }
            foreach (var ground in grounds)
            {
                Add(ContactAt(ground, nodeId));
            }
            foreach (var report in ReportsAt(home))
            {
                if (!report.Contacts.TryGetValue(nodeId, out var reported))
                {
                    continue;
                }
                // A centre the ground cannot hear may have heard the craft since; all home knows is the report it last had.
                if (reported.State == CentreContactState.InContact && !GroundHears(grounds, report.Centre))
                {
                    reported = new CentreContact(CentreContactState.Silent, report.CapturedUt);
                }
                views.Add(reported);
            }
            return CentreContact.Consolidated(views);
        }

        /// <summary>Whether any of <paramref name="grounds"/> is in contact with the craft <paramref name="nodeId"/>, as each knows it.</summary>
        private bool GroundHears(IEnumerable<string> grounds, string nodeId)
        {
            foreach (var ground in grounds)
            {
                if (ContactAt(ground, nodeId)?.State == CentreContactState.InContact)
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>A count that moves each time a radio reading reaches <paramref name="centre"/>.</summary>
        public long ReadingsAt(string centre) => _ears.TryGetValue(centre, out var ear) ? ear.Readings : 0;

        /// <summary>A count that moves each time news reaches <paramref name="centre"/>.</summary>
        public long NewsAt(string centre) => _ears.TryGetValue(centre, out var ear) ? ear.News : 0;

        /// <summary>Where every craft any centre has heard of is going, as each such centre last heard it: one <see cref="CraftState.Motion"/> each.</summary>
        public HashSet<object> EverythingHeard()
        {
            var all = new HashSet<object>();
            foreach (var ear in _ears.Values)
            {
                foreach (var state in ear.Known.Values)
                {
                    all.Add(state.Motion);
                }
            }
            return all;
        }

        /// <summary>Everything every centre has heard, as it stands, for saving with the game: the centres listed now and those that are not.</summary>
        public HeardSnapshot Snapshot()
        {
            var centres = new List<HeardAtCentre>(_ears.Count + _away.Count);
            var all = new List<KeyValuePair<string, Ear>>(_ears);
            all.AddRange(_away);
            foreach (var ear in all)
            {
                var forecasts = new List<CraftForecast>();
                foreach (var kept in ear.Value.Forecasts.Values)
                {
                    forecasts.AddRange(kept);
                }
                centres.Add(new HeardAtCentre(
                    ear.Key,
                    new List<CraftState>(ear.Value.Heard.Values),
                    new Dictionary<string, bool>(ear.Value.Link, StringComparer.Ordinal),
                    new List<ContactRadio>(ear.Value.Radio.Values),
                    new List<CraftSighting>(ear.Value.Seen.Values),
                    new List<CraftReach>(ear.Value.Reach.Values),
                    new List<CentreReport>(ear.Value.Reports.Values),
                    forecasts,
                    new List<HomeVerdict>(ear.Value.Verdicts.Values),
                    new List<string>(ear.Value.Dismissed)));
            }
            return new HeardSnapshot(centres);
        }

        /// <summary>
        /// Takes back what a save carried: each centre knows what it knew when
        /// the game was saved. Called after <see cref="Reset"/>, before the
        /// first <see cref="Listen"/> of the new timeline, which then listens
        /// for whatever each craft says from here on. A state heard later
        /// replaces a restored one only if it was read later. A centre the
        /// first passes do not list keeps what it is given here until it is.
        /// </summary>
        public void Restore(HeardSnapshot snapshot)
        {
            foreach (var centre in snapshot.Centres)
            {
                if (!_ears.TryGetValue(centre.Centre, out var ear) && !_away.TryGetValue(centre.Centre, out ear))
                {
                    // Not listened at until the game lists it, which Listen then finds here.
                    ear = new Ear();
                    _away[centre.Centre] = ear;
                }
                foreach (var state in centre.States)
                {
                    Heard(ear, state);
                }
                foreach (var sighting in centre.Sightings)
                {
                    Seen(ear, sighting);
                }
                foreach (var link in centre.Links)
                {
                    ear.Link[link.Key] = link.Value;
                }
                // A reading heard after the load replaces a restored one only if it was taken later, as a state does.
                foreach (var radio in centre.Radios)
                {
                    ear.Radio[radio.CraftId] = radio;
                }
                foreach (var reach in centre.Reaches)
                {
                    Reached(centre.Centre, ear, reach);
                }
                foreach (var report in centre.Reports)
                {
                    Reported(ear, report);
                }
                foreach (var forecast in centre.Forecasts)
                {
                    Forecast(centre.Centre, ear, forecast);
                }
                foreach (var verdict in centre.Verdicts)
                {
                    ear.Verdicts[verdict.Id] = verdict;
                }
                ear.Dismissed.UnionWith(centre.Dismissed);
                ear.News++;
                ear.Readings++;
            }
        }

        /// <summary>
        /// Forgets everything heard and every craft, and stops listening: the
        /// timeline was reset, and what was heard on the old one may never have
        /// happened on this one. Craft are listened for again as they are
        /// recorded again.
        /// </summary>
        public void Reset()
        {
            foreach (var centre in new List<string>(_ears.Keys))
            {
                Deafen(centre);
            }
            _away.Clear();
            _craft.Clear();
            _inGame = null;
        }

        /// <summary>
        /// Forgets each centre that is not listed and is a craft the game no
        /// longer has: recovered, destroyed, or docked into another. It cannot
        /// be listed again, so what it had heard is of no further use and is
        /// not carried in another save. A centre that is not a craft is kept,
        /// since nothing says a ground station has gone for good; there are
        /// only ever as many of those as the game has had stations.
        /// </summary>
        /// <param name="vesselsInGame">Every vessel the game lists, by bare guid, read from a list that stands.</param>
        /// <returns>How many centres were forgotten.</returns>
        public int ForgetGone(IReadOnlyCollection<string> vesselsInGame)
        {
            var inGame = vesselsInGame as HashSet<string> ?? new HashSet<string>(vesselsInGame, StringComparer.Ordinal);
            var gone = new List<string>();
            foreach (var centre in _away.Keys)
            {
                if (centre.StartsWith(CraftStateRecorder.VesselPrefix, StringComparison.Ordinal)
                    && !inGame.Contains(centre.Substring(CraftStateRecorder.VesselPrefix.Length)))
                {
                    gone.Add(centre);
                }
            }
            foreach (var centre in gone)
            {
                _away.Remove(centre);
            }
            return gone.Count;
        }

        /// <summary>
        /// Forgets, at every centre, each craft that the loaded game does not
        /// have and that no centre was given back from the save: a load put the
        /// game where a save left it, so a craft that only the abandoned
        /// timeline had was never there, and no word of its end will come.
        /// Called after <see cref="Restore"/> on a reset.
        /// </summary>
        /// <param name="vesselsInGame">Every vessel the game lists, by bare guid.</param>
        /// <param name="carried">What the save gave back, whose craft stay.</param>
        /// <returns>How many craft entries were dropped.</returns>
        public int ForgetCraftOfAbandonedTimeline(IReadOnlyCollection<string> vesselsInGame, HeardSnapshot? carried)
        {
            var keep = new HashSet<string>(StringComparer.Ordinal);
            foreach (var id in vesselsInGame)
            {
                keep.Add(CraftStateRecorder.VesselPrefix + id);
            }
            if (carried != null)
            {
                foreach (var centre in carried.Centres)
                {
                    foreach (var state in centre.States)
                    {
                        keep.Add(state.Id);
                    }
                }
            }
            var dropped = 0;
            foreach (var ear in AllEars())
            {
                var gone = new List<string>();
                foreach (var id in ear.Known.Keys)
                {
                    if (id.StartsWith(CraftStateRecorder.VesselPrefix, StringComparison.Ordinal) && !keep.Contains(id))
                    {
                        gone.Add(id);
                    }
                }
                foreach (var id in gone)
                {
                    Drop(ear, id);
                    dropped++;
                }
            }
            return dropped;
        }

        /// <summary>Takes in the craft the game lists now, which <see cref="ForgetVanished"/> judges records against.</summary>
        /// <param name="vesselsInGame">Every vessel the game lists, by bare guid, read from a list that stands.</param>
        public void NoteGame(IReadOnlyCollection<string> vesselsInGame)
        {
            _inGame = new HashSet<string>(StringComparer.Ordinal);
            foreach (var id in vesselsInGame)
            {
                _inGame.Add(CraftStateRecorder.VesselPrefix + id);
            }
        }

        /// <summary>Whether the last look that read the game's craft did not find this one, by node id. False until a look has.</summary>
        public bool LeftTheGame(string nodeId) => _inGame != null && !_inGame.Contains(nodeId);

        /// <summary>Whether any centre knows of the craft and of no end to it.</summary>
        public bool KnownAnywhere(string nodeId)
        {
            foreach (var pair in AllCentres())
            {
                if (pair.Value.Known.TryGetValue(nodeId, out var known) && known.Exists)
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>
        /// Drops, at every centre, each record of a craft that left the game in a
        /// way the centre needs no word from the craft to learn of: one the
        /// player recovered or ended, which is done from the ground, and one that
        /// joined another craft the centre has heard of since. A centre still in
        /// contact with the craft, or with word of its end on the way, waits for
        /// that word.
        ///
        /// <para>Any other craft stays as the centre last knew it, for as long as
        /// no word or sight of its end arrives. That the game no longer has it is
        /// something no centre can know.</para>
        /// </summary>
        /// <param name="departureOf">How a craft left the game, by node id, or null where nothing was said of it.</param>
        /// <returns>How many records were dropped.</returns>
        public int ForgetVanished(Func<string, CraftDeparture?> departureOf)
        {
            if (_inGame == null)
            {
                return 0;
            }
            var dropped = 0;
            foreach (var pair in AllCentres())
            {
                var ear = pair.Value;
                List<string>? gone = null;
                foreach (var entry in ear.Known)
                {
                    var id = entry.Key;
                    if (!entry.Value.Exists || _inGame.Contains(id) || !id.StartsWith(CraftStateRecorder.VesselPrefix, StringComparison.Ordinal))
                    {
                        continue;
                    }
                    if (departureOf(id) is CraftDeparture departure
                        && LearnsWithoutTheCraft(pair.Key, ear, departure, departureOf)
                        && ContactOf(pair.Key, ear, id)?.State != CentreContactState.InContact
                        && _host.EndOnItsWay(departure.VesselId, pair.Key) == null)
                    {
                        (gone ??= new List<string>()).Add(id);
                    }
                }
                if (gone == null)
                {
                    continue;
                }
                foreach (var id in gone)
                {
                    Drop(ear, id);
                    dropped++;
                }
            }
            return dropped;
        }

        /// <summary>Whether the centre knows the craft has gone with no word from the craft itself.</summary>
        private static bool LearnsWithoutTheCraft(string centre, Ear ear, CraftDeparture departure, Func<string, CraftDeparture?> departureOf)
        {
            if (departure.End == CraftEnd.Recovered || departure.End == CraftEnd.Terminated)
            {
                return true;
            }
            if (departure.End != CraftEnd.Absorbed)
            {
                return false;
            }
            // The craft it joined may have joined another in turn before any of them was heard.
            var followed = new HashSet<string>(StringComparer.Ordinal);
            var ut = departure.Ut;
            for (var joined = departure.JoinedId; joined != null && followed.Add(joined);)
            {
                var id = CraftStateRecorder.VesselPrefix + joined;
                if (ear.Known.TryGetValue(id, out var known)
                    && (known.CapturedUt >= ut || ContactOf(centre, ear, id)?.LastContactUt >= ut))
                {
                    return true;
                }
                var next = departureOf(id);
                joined = next?.End == CraftEnd.Absorbed ? next.JoinedId : null;
                ut = Math.Max(ut, next?.Ut ?? ut);
            }
            return false;
        }

        private static void Drop(Ear ear, string id)
        {
            var vesselId = CraftStateRecorder.GuidOf(id);
            if (ear.StopVerdict.TryGetValue(vesselId, out var stopVerdict))
            {
                ear.StopVerdict.Remove(vesselId);
                stopVerdict();
            }
            ear.Heard.Remove(id);
            ear.Seen.Remove(id);
            ear.Known.Remove(id);
            ear.EndedUt.Remove(id);
            ear.Link.Remove(id);
            ear.Radio.Remove(id);
            ear.Reach.Remove(id);
            ear.Forecasts.Remove(id);
            ear.Verdicts.Remove(id);
            ear.News++;
        }

        private IEnumerable<KeyValuePair<string, Ear>> AllCentres()
        {
            foreach (var ear in _ears)
            {
                yield return ear;
            }
            foreach (var ear in _away)
            {
                yield return ear;
            }
        }

        private IEnumerable<Ear> AllEars()
        {
            foreach (var ear in _ears.Values)
            {
                yield return ear;
            }
            foreach (var ear in _away.Values)
            {
                yield return ear;
            }
        }

        /// <summary>Stops listening at a centre the game no longer lists, and keeps what it had heard for when it is listed again.</summary>
        private void Deafen(string centre)
        {
            var ear = _ears[centre];
            foreach (var stop in ear.Stop.Values)
            {
                stop();
            }
            ear.Stop.Clear();
            foreach (var stop in ear.StopVerdict.Values)
            {
                stop();
            }
            ear.StopVerdict.Clear();
            _ears.Remove(centre);
            _away[centre] = ear;
        }

        /// <summary>An older state arriving after a newer one, down a path that has since shortened, changes nothing: the centre keeps the newest news it has.</summary>
        private static bool Heard(Ear ear, CraftState state)
        {
            if (ear.Heard.TryGetValue(state.Id, out var held) && held.CapturedUt >= state.CapturedUt)
            {
                return false;
            }
            ear.Heard[state.Id] = state.ListedAsBefore(held);
            Know(ear, state.Id);
            ear.News++;
            return true;
        }

        /// <summary>A sighting older than the newest one held changes nothing.</summary>
        private static bool Seen(Ear ear, CraftSighting sighting)
        {
            if (ear.Seen.TryGetValue(sighting.Id, out var held) && held.CapturedUt >= sighting.CapturedUt)
            {
                return false;
            }
            ear.Seen[sighting.Id] = sighting.ListedAsBefore(held);
            Know(ear, sighting.Id);
            ear.News++;
            return true;
        }

        /// <summary>A centre whose newest word of a craft says the centre has a route to it.</summary>
        public readonly struct RouteHeldStanding
        {
            public RouteHeldStanding(string centre, string nodeId, double lastReachedUt, double? heardUt)
            {
                Centre = centre;
                NodeId = nodeId;
                LastReachedUt = lastReachedUt;
                HeardUt = heardUt;
            }

            /// <summary>The centre's id.</summary>
            public string Centre { get; }

            /// <summary>The craft, as <c>vessel:&lt;guid&gt;</c>.</summary>
            public string NodeId { get; }

            /// <summary>The last instant the word gives the centre a route at.</summary>
            public double LastReachedUt { get; }

            /// <summary>The capture instant of the newest state the centre has heard from the craft, or null when it has heard none.</summary>
            public double? HeardUt { get; }
        }

        /// <summary>Every centre and craft where the newest word the centre holds says it has a route to the craft, listed or not.</summary>
        public List<RouteHeldStanding> RoutesHeldStanding()
        {
            var standing = new List<RouteHeldStanding>();
            void Take(Dictionary<string, Ear> ears)
            {
                foreach (var ear in ears)
                {
                    foreach (var reach in ear.Value.Reach.Values)
                    {
                        if (!reach.Reaches(ear.Key))
                        {
                            continue;
                        }
                        standing.Add(new RouteHeldStanding(
                            ear.Key,
                            reach.Id,
                            reach.LastReachedUt[ear.Key],
                            ear.Value.Heard.TryGetValue(reach.Id, out var heard) ? heard.CapturedUt : (double?)null));
                    }
                }
            }
            Take(_ears);
            Take(_away);
            return standing;
        }

        /// <summary>
        /// Has <paramref name="centre"/> know that it has no route to the craft
        /// at <paramref name="ut"/>, where its newest word says it has one. For
        /// a craft the game no longer has, which sends nothing more and of
        /// which no word of a route will be said again.
        /// </summary>
        /// <param name="centre">The centre's id.</param>
        /// <param name="nodeId">The craft, as <c>vessel:&lt;guid&gt;</c>.</param>
        /// <param name="ut">The instant no route stands at, later than the word the centre holds.</param>
        /// <returns>Whether the centre's word changed.</returns>
        public bool NoRouteAt(string centre, string nodeId, double ut)
        {
            if (!_ears.TryGetValue(centre, out var ear) && !_away.TryGetValue(centre, out ear))
            {
                return false;
            }
            if (!ear.Reach.TryGetValue(nodeId, out var held) || held.CapturedUt >= ut || !held.Reaches(centre))
            {
                return false;
            }
            ear.Reach[nodeId] = new CraftReach(nodeId, ut, held.LastReachedUt);
            ear.Contacts++;
            return true;
        }

        /// <summary>Word of who can hear a craft older than the newest held changes nothing.</summary>
        private static void Reached(string centre, Ear ear, CraftReach reach)
        {
            if (ear.Reach.TryGetValue(reach.Id, out var held) && held.CapturedUt >= reach.CapturedUt)
            {
                return;
            }
            ear.Reach[reach.Id] = reach;
            if (reach.Reaches(centre))
            {
                ListAgain(ear, reach.Id);
            }
            ear.Contacts++;
        }

        /// <summary>A forecast older than the newest held changes nothing, and one for the same silence as the newest replaces it.</summary>
        private static void Forecast(string centre, Ear ear, CraftForecast forecast)
        {
            if (!ear.Forecasts.TryGetValue(forecast.Id, out var kept))
            {
                ear.Forecasts[forecast.Id] = kept = new List<CraftForecast>(1);
            }
            var newest = kept.Count - 1;
            if (newest >= 0 && kept[newest].CapturedUt >= forecast.CapturedUt)
            {
                return;
            }
            if (newest >= 0 && kept[newest].OnsetUt == forecast.OnsetUt)
            {
                kept[newest] = forecast;
            }
            else
            {
                kept.Add(forecast);
            }
            var lastContactUt = ContactOf(centre, ear, forecast.Id)?.LastContactUt;
            while (kept.Count > 1 && (kept.Count > MostForecastsKept || GivesWay(kept[0], lastContactUt)))
            {
                kept.RemoveAt(0);
            }
            ear.Contacts++;
        }

        /// <summary>A report older than the newest held from the same centre changes nothing.</summary>
        private static void Reported(Ear ear, CentreReport report)
        {
            if (ear.Reports.TryGetValue(report.Centre, out var held) && held.CapturedUt >= report.CapturedUt)
            {
                return;
            }
            ear.Reports[report.Centre] = report;
            ear.Contacts++;
        }

        private static void Know(Ear ear, string id)
        {
            ear.Heard.TryGetValue(id, out var heard);
            ear.Seen.TryGetValue(id, out var seen);
            var known = CraftSighting.Known(heard, seen);
            ear.Contacts++;
            if (known == null)
            {
                ear.Known.Remove(id);
                ear.EndedUt.Remove(id);
                return;
            }
            ear.Known[id] = known;
            if (known.Exists)
            {
                ear.EndedUt.Remove(id);
                return;
            }
            var endedUt = ear.EndedUt.TryGetValue(id, out var first) ? first : known.CapturedUt;
            if (heard != null && !heard.Exists)
            {
                endedUt = Math.Min(endedUt, heard.CapturedUt);
            }
            if (seen != null && !seen.Exists)
            {
                endedUt = Math.Min(endedUt, seen.CapturedUt);
            }
            ear.EndedUt[id] = endedUt;
        }

        private static bool Contains(IReadOnlyCollection<string> centres, string centre)
        {
            foreach (var candidate in centres)
            {
                if (candidate == centre)
                {
                    return true;
                }
            }
            return false;
        }
    }
}
