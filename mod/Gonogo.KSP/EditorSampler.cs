using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using Sitrep.Host;

namespace Gonogo.KSP
{
    /// <summary>
    /// What the craft open in the editor looks like to the sampler: the game
    /// behind it is <c>EditorFloor</c>, and a test supplies a fake.
    /// </summary>
    internal interface IEditorFloor
    {
        /// <summary>Whether an editor is open with a craft on its floor.</summary>
        bool IsOpen { get; }

        /// <summary>Changes when the editor is another scene than it was, which a craft read in the earlier one does not survive.</summary>
        int Session { get; }

        /// <summary>Real time in seconds, which does not stop with the game's clock.</summary>
        double Clock { get; }

        /// <summary>Whether the operator is holding a part, picked from the list or lifted off the craft.</summary>
        bool PartHeld { get; }

        /// <summary>Whether the game's ΔV simulation has finished for the craft as it stands.</summary>
        bool DvReady { get; }

        /// <summary>True once after the craft object or its root part was replaced.</summary>
        bool TakeCraftReplaced();

        /// <summary>The craft's name as the editor shows it, which the operator can change without any edit event being raised.</summary>
        string ShipName { get; }

        /// <summary>Changes with what the game raises no edit event for: a part coming to be inside a closed fairing or cargo bay, or in the open, which the game works out some time after the edit that caused it, and a two-mode engine's mode.</summary>
        ulong Unannounced { get; }

        /// <summary>The name of the launch site the editor has selected.</summary>
        string LaunchSite { get; }

        /// <summary>Reads the craft, its parts and its physics into the raw dictionaries the editor providers map.</summary>
        EditorRead Read(int revision, bool dvReady);

        /// <summary>Reads the selected launch site and the body it is on, or null when the game gives none.</summary>
        IDictionary<string, object?>? ReadLaunch();
    }

    /// <summary>One read of the editor floor.</summary>
    internal sealed class EditorRead
    {
        public IDictionary<string, object?> Craft = new Dictionary<string, object?>();
        public IDictionary<string, object?> Parts = new Dictionary<string, object?>();
        public IDictionary<string, object?> Physics = new Dictionary<string, object?>();
    }

    /// <summary>
    /// What the main thread hands to the publishing thread. With
    /// <see cref="Open"/> false the editor was left and every topic is withdrawn.
    /// Otherwise the craft, parts and physics are present when the craft was read
    /// and the launch is present when the site was read.
    /// </summary>
    internal sealed class EditorSample
    {
        public double Ut;
        public bool Open;
        public IDictionary<string, object?>? Craft;
        public IDictionary<string, object?>? Parts;
        public IDictionary<string, object?>? Physics;
        public IDictionary<string, object?>? Launch;

        /// <summary>When set, only these topics are published from this sample, because the rest have no one new to tell.</summary>
        public ISet<string>? Only;

        public bool Wants(string topic) => Only == null || Only.Contains(topic);
    }

    /// <summary>
    /// Decides on each main-thread tick whether the craft on the editor floor is
    /// read, so the craft is read after an edit and not every frame, and says when
    /// it has gone. A craft that reads as the one last published is not published
    /// again. Edit events are reported through <see cref="EditEvent"/>.
    /// </summary>
    internal sealed class EditorSampler
    {
        private readonly IEditorFloor _floor;
        private readonly EditorRevision _revision = new EditorRevision();
        private readonly Action<string> _log;
        private readonly HashSet<string> _told = new HashSet<string>();
        private bool _wasOpen;
        private bool _everOpen;
        private int _session;
        private bool _builtDvReady;
        private string? _builtSite;
        private string? _builtName;
        private ulong _builtUnannounced;
        private EditorSample? _held;
        private string? _raisedBy;
        private int _unchangedReads;
        private bool _unchangedLogged;
        private IDictionary<string, object?>? _heldLaunch;
        private readonly ConcurrentDictionary<string, byte> _owed = new ConcurrentDictionary<string, byte>();

        public EditorSampler(IEditorFloor floor, Action<string>? log = null)
        {
            _floor = floor;
            _log = log ?? (_ => { });
        }

        /// <summary>The revision last published.</summary>
        public int Revision => _revision.Revision;

        /// <summary>
        /// Called on any thread. The host handed a first subscriber of <paramref name="topic"/> nothing from its archive, so the next capture
        /// owes that topic what the sampler holds, whether or not a capture saw it without a subscriber in between.
        /// </summary>
        public void Subscribed(string topic) => _owed[topic] = 0;

        /// <summary>The game reported an edit, through the event named <paramref name="raisedBy"/>.</summary>
        public void EditEvent(string? raisedBy = null)
        {
            _raisedBy = raisedBy;
            _revision.EditEvent(_floor.Clock);
        }

        /// <summary>The game finished working out the craft's ΔV, so a craft read before that is read again for the new figures.</summary>
        public void DeltaVCalculated() => _revision.DeltaVCalculated();

        /// <summary>
        /// MAIN-THREAD: a sample to publish, or null when nothing is due. The
        /// sample with no craft is returned once, on the tick the editor is left.
        /// </summary>
        public EditorSample? Capture(double ut, Func<string, bool>? isSubscribed = null)
        {
            var now = _floor.Clock;
            foreach (var topic in _owed.Keys)
            {
                if (_owed.TryRemove(topic, out _))
                {
                    _told.Remove(topic);
                }
            }

            ForgetUnsubscribed(isSubscribed);
            if (!_floor.IsOpen)
            {
                if (!_wasOpen)
                {
                    return _everOpen ? Withdrawal(ut, isSubscribed) : null;
                }

                return Leave(ut, isSubscribed);
            }

            /* A craft read in another editor scene is withdrawn before anything is read in this one, since a subscriber is given the last craft told until a new one replaces it. */
            if (_wasOpen && _floor.Session != _session)
            {
                return Leave(ut, isSubscribed);
            }

            _session = _floor.Session;
            _everOpen = true;
            if (!_wasOpen)
            {
                _wasOpen = true;
                _revision.Entered(now);
            }

            if (_floor.TakeCraftReplaced())
            {
                _revision.CraftReplaced(now);
            }

            /* A renamed craft raises no edit event, and the vessel the game launches takes the name typed, so the name is watched and the craft is told again at the same revision. */
            var name = _floor.ShipName;
            if (_builtName != null && name != _builtName)
            {
                _revision.Renamed(now);
                _builtName = name;
            }

            /* The game works out what a fairing or a bay encloses half a second or more after the edit event, which is after the craft was read for it, and changing an engine's mode raises none. */
            var unannounced = _floor.Unannounced;
            if (_held != null && unannounced != _builtUnannounced)
            {
                EditEvent("a change the editor did not announce");
                _builtUnannounced = unannounced;
            }

            var dvReady = _floor.DvReady;
            var site = _floor.LaunchSite;
            var siteChanged = site != _builtSite;
            if (!_revision.ShouldBuild(now, dvReady != _builtDvReady, _floor.PartHeld))
            {
                return Told(siteChanged ? LaunchOnly(ut, site) : null, isSubscribed) ?? Retell(ut, isSubscribed) ?? (_held == null ? Withdrawal(ut, isSubscribed) : null);
            }

            EditorRead read;
            try
            {
                read = _floor.Read(_revision.Pending, dvReady);
            }
            catch (Exception ex)
            {
                _log("reading the craft in the editor failed: " + ex);
                _revision.Failed(now);
                return null;
            }

            _builtDvReady = dvReady;
            _builtName = name;
            _builtUnannounced = unannounced;
            if (_held != null && SameCraft(read, _held))
            {
                var edited = _revision.Dirty;
                _revision.Unchanged();
                if (edited)
                {
                    NoteUnchanged();
                }

                return Told(siteChanged ? LaunchOnly(ut, site) : null, isSubscribed) ?? Retell(ut, isSubscribed);
            }

            _unchangedReads = 0;
            _revision.Built();
            var sample = new EditorSample { Ut = ut, Open = true, Craft = read.Craft, Parts = read.Parts, Physics = read.Physics };
            if (siteChanged)
            {
                sample.Launch = ReadLaunch(site);
                _heldLaunch = sample.Launch ?? _heldLaunch;
            }

            _held = sample;
            return Told(sample, isSubscribed);
        }

        /*
         * The game and other mods raise edit events for a craft nothing was done
         * to, some of them once a second for as long as the editor is open. A
         * revision is what a reader starts its work again for, so it stands for
         * a craft that reads differently and not for an event.
         */
        private static bool SameCraft(EditorRead read, EditorSample held) =>
            SameBut(read.Craft, held.Craft) && SameBut(read.Parts, held.Parts) && SameBut(read.Physics, held.Physics);

        /* Each of the three carries the revision it was read for, which is the one field that differs between two reads of one craft. */
        private static bool SameBut(IDictionary<string, object?> read, IDictionary<string, object?>? held)
        {
            if (held == null || read.Count != held.Count)
            {
                return false;
            }

            foreach (var entry in read)
            {
                if (!held.TryGetValue(entry.Key, out var was))
                {
                    return false;
                }

                if (entry.Key != "revision" && !Sitrep.Core.StructuralEquality.Equal(was, entry.Value))
                {
                    return false;
                }
            }

            return true;
        }

        /// <summary>How many reads in a row find the craft unchanged before the log names the event that asked for them.</summary>
        internal const int UnchangedReadsLogged = 10;

        private void NoteUnchanged()
        {
            _unchangedReads++;
            if (_unchangedReads != UnchangedReadsLogged || _unchangedLogged)
            {
                return;
            }

            _unchangedLogged = true;
            _log("the game reported " + UnchangedReadsLogged + " edits in a row that left the craft in the editor as it was, the last through " + (_raisedBy ?? "no edit event") + "; the craft is read for each and published for none");
        }

        private EditorSample? Leave(double ut, Func<string, bool>? isSubscribed)
        {
            _unchangedReads = 0;
            _unchangedLogged = false;
            _wasOpen = false;
            _builtSite = null;
            _builtName = null;
            _held = null;
            _heldLaunch = null;
            _told.Clear();
            return Told(new EditorSample { Ut = ut }, isSubscribed);
        }

        private static readonly string[] AllTopics =
        {
            EditorViewProvider.CraftTopic,
            EditorViewProvider.PartsTopic,
            EditorPhysicsViewProvider.PhysicsTopic,
            EditorPhysicsViewProvider.LaunchTopic,
        };

        /* The host drops a publish to a topic nobody subscribes to, so a client that subscribes after the craft was read is told what is held on the first tick it is seen subscribed. */
        private void ForgetUnsubscribed(Func<string, bool>? isSubscribed)
        {
            if (isSubscribed == null)
            {
                return;
            }

            foreach (var topic in AllTopics)
            {
                if (!isSubscribed(topic))
                {
                    _told.Remove(topic);
                }
            }
        }

        private List<string> Untold(Func<string, bool>? isSubscribed)
        {
            var untold = new List<string>();
            if (isSubscribed == null)
            {
                return untold;
            }

            foreach (var topic in AllTopics)
            {
                if (isSubscribed(topic) && !_told.Contains(topic))
                {
                    untold.Add(topic);
                }
            }

            return untold;
        }

        private EditorSample? Told(EditorSample? sample, Func<string, bool>? isSubscribed)
        {
            if (sample == null || isSubscribed == null)
            {
                return sample;
            }

            foreach (var topic in AllTopics)
            {
                if (isSubscribed(topic) && sample.Wants(topic) && Carries(sample, topic))
                {
                    _told.Add(topic);
                }
            }

            return sample;
        }

        /* A withdrawal carries neither craft nor launch, and tells the topic it holds nothing. */
        private static bool Carries(EditorSample sample, string topic) =>
            !sample.Open
            || (topic == EditorPhysicsViewProvider.LaunchTopic ? sample.Launch != null : sample.Craft != null);

        /// <summary>The held craft and launch site for the subscribed topics that have not been given them, or null when every subscriber is up to date.</summary>
        private EditorSample? Retell(double ut, Func<string, bool>? isSubscribed)
        {
            var only = new HashSet<string>();
            foreach (var topic in Untold(isSubscribed))
            {
                var held = topic == EditorPhysicsViewProvider.LaunchTopic ? _heldLaunch != null : _held != null;
                if (held)
                {
                    only.Add(topic);
                }
            }

            if (only.Count == 0)
            {
                return null;
            }

            return Told(
                new EditorSample
                {
                    Ut = ut,
                    Open = true,
                    Craft = _held?.Craft,
                    Parts = _held?.Parts,
                    Physics = _held?.Physics,
                    Launch = _heldLaunch,
                    Only = only,
                },
                isSubscribed);
        }

        private EditorSample? Withdrawal(double ut, Func<string, bool>? isSubscribed)
        {
            var untold = Untold(isSubscribed);
            if (untold.Count == 0)
            {
                return null;
            }

            return Told(new EditorSample { Ut = ut, Only = new HashSet<string>(untold) }, isSubscribed);
        }

        /* The site is read again when it changes and not with every edit: the table does not depend on the craft. */
        private EditorSample? LaunchOnly(double ut, string site)
        {
            var launch = ReadLaunch(site);
            _heldLaunch = launch ?? _heldLaunch;
            return launch == null ? null : new EditorSample { Ut = ut, Open = true, Launch = launch };
        }

        private IDictionary<string, object?>? ReadLaunch(string site)
        {
            try
            {
                var launch = _floor.ReadLaunch();
                _builtSite = site;
                return launch;
            }
            catch (Exception ex)
            {
                _log("reading the launch site in the editor failed: " + ex);
                _builtSite = site;
                return null;
            }
        }
    }
}
