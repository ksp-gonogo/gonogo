namespace Sitrep.Host
{
    /// <summary>
    /// The revision of the craft open in the editor: one step for each edit that
    /// is published, however many events the game raised for it, and the moment
    /// the craft should next be read. Time is passed in, in real seconds, so the
    /// rule runs without the game.
    ///
    /// <para>Events only mark the craft dirty and the revision moves once, when
    /// the craft is built. Nothing is built while the operator holds a part, and
    /// not until <see cref="DebounceSeconds"/> after the last activity.</para>
    /// </summary>
    public sealed class EditorRevision
    {
        /// <summary>How long after the last edit activity the craft is left alone before it is read.</summary>
        public const double DebounceSeconds = 0.3;

        /// <summary>How long after an edit event a replaced craft is taken to be that edit's own rebuild.</summary>
        public const double EventWindowSeconds = 10;

        /*
         * The game reports one edit through several events: a write, the backup
         * it saves, and for an undo or a redo a rebuild of the whole craft some
         * seconds later that gives every part a new id. A craft object that is
         * replaced inside the event window is therefore that edit finishing, and
         * is published again without a step. Outside the window nothing reported
         * the change, so it is an edit of its own. The window is as long as the
         * slowest rebuild seen, and a second edit inside it is still counted
         * through its own events.
         */

        private double _lastEventAt = double.NegativeInfinity;
        private double _lastActivityAt = double.NegativeInfinity;

        /// <summary>The revision last published; 0 before any.</summary>
        public int Revision { get; private set; }

        /// <summary>Whether an edit has not yet been published.</summary>
        public bool Dirty { get; private set; }

        /// <summary>Whether the craft is to be published again at the same revision.</summary>
        public bool Republish { get; private set; }

        /// <summary>The revision the next build carries: one more than <see cref="Revision"/> when an edit is waiting.</summary>
        public int Pending => Dirty ? Revision + 1 : Revision;

        /// <summary>The game reported an edit (a modified, undo, redo, restart or stage-sequence event).</summary>
        public void EditEvent(double now)
        {
            _lastEventAt = now;
            _lastActivityAt = now;
            Dirty = true;
        }

        /// <summary>The craft's name was changed, which the game raises no event for: it is published again at the same revision.</summary>
        public void Renamed(double now)
        {
            _lastActivityAt = now;
            Republish = true;
        }

        /// <summary>The game finished working out the craft's ΔV, which can come after the craft was read with the figures from before the edit: it is published again at the same revision.</summary>
        public void DeltaVCalculated() => Republish = true;

        /// <summary>The editor opened: the craft on the floor is new to every reader.</summary>
        public void Entered(double now)
        {
            _lastActivityAt = now;
            Dirty = true;
        }

        /// <summary>The craft object or its root part changed.</summary>
        public void CraftReplaced(double now)
        {
            _lastActivityAt = now;
            if (now - _lastEventAt > EventWindowSeconds)
            {
                Dirty = true;
            }
            else
            {
                Republish = true;
            }
        }

        /// <summary>
        /// Whether to read the craft now. <paramref name="deltaVChanged"/> is the
        /// game's ΔV simulation having finished or restarted since the last read,
        /// which republishes the same revision with the new figures.
        /// </summary>
        public bool ShouldBuild(double now, bool deltaVChanged, bool partHeld)
        {
            if (partHeld || !(Dirty || Republish || deltaVChanged))
            {
                return false;
            }

            return now - _lastActivityAt >= DebounceSeconds;
        }

        /// <summary>The craft was read and published: the revision moves once if an edit was waiting.</summary>
        public void Built()
        {
            if (Dirty)
            {
                Revision++;
                Dirty = false;
            }

            Republish = false;
        }

        /// <summary>The craft was read and is the craft last published: nothing is waiting and the revision stays where it is.</summary>
        public void Unchanged()
        {
            Dirty = false;
            Republish = false;
        }

        /// <summary>The read failed: leave every flag as it is and try again after the debounce.</summary>
        public void Failed(double now) => _lastActivityAt = now;
    }
}
