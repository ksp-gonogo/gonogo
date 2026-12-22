using System;
using System.Linq;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Alarms
{
    /// <summary>
    /// What one <see cref="ScetAlarmRoster.Evaluate"/> decided, for the caller
    /// to act on: whether to stop the warp, which notices to publish, and
    /// whether the roster changed enough to republish.
    /// </summary>
    public sealed class ScetAlarmTick
    {
        /// <summary>
        /// True when at least one alarm reached its step-down instant or its
        /// firing instant on this evaluation. The caller stops the warp once per
        /// tick however many alarms asked, which is why this is a flag and not a
        /// count: two alarms coming due together are one stop.
        /// </summary>
        public bool StopWarp { get; set; }

        /// <summary>
        /// The fastest warp rate, as a multiple of real time, that still lets the
        /// next step-down or fire land inside the window it is meant to stop
        /// in, or null when no armed alarm is close enough to ask. One capture
        /// covers a whole stretch of game time under warp, so a step-down taken
        /// only at the lead instant arrives a capture late at 100000 times; the
        /// caller slows the warp to this rate on the way in instead.
        /// </summary>
        public double? MaxWarpRate { get; private set; }

        /// <summary>Lowers <see cref="MaxWarpRate"/> to <paramref name="rate"/> if that is lower than what is asked already.</summary>
        internal void LimitWarpRate(double rate)
        {
            MaxWarpRate = MaxWarpRate is { } current ? Math.Min(current, rate) : rate;
        }

        /// <summary>The notices to publish, in the order the alarms were armed.</summary>
        public List<ScetAlarmFired> Fired { get; } = new List<ScetAlarmFired>();

        /// <summary>
        /// Whether <see cref="ScetAlarmRoster.Snapshot"/> would now differ from
        /// the last one published. Covers what this evaluation decided and any
        /// arm or disarm that landed off-tick since the last one, which is the
        /// only way a tick can learn about a command handler's work.
        /// </summary>
        public bool RosterChanged { get; set; }

        /// <summary>
        /// The onboard actions this tick's fires owe the craft, in the order the
        /// alarms were armed. Only an alarm read at its own subject's vantage
        /// queues any, so these all come due in the main-thread pass, the frame
        /// the warp stops in.
        /// </summary>
        public List<ScetAlarmActionsDue> ActionsDue { get; } = new List<ScetAlarmActionsDue>();
    }

    /// <summary>One fire's onboard actions, and the notice that reports whether they were withheld.</summary>
    public sealed class ScetAlarmActionsDue
    {
        public ScetAlarmActionsDue(ScetAlarmFired notice, string actsOn, IReadOnlyList<ScetAlarmAction> actions)
        {
            Notice = notice;
            ActsOn = actsOn;
            Actions = actions;
        }

        /// <summary>The notice about to be published for this fire. Written to when the actions are withheld.</summary>
        public ScetAlarmFired Notice { get; }

        /// <summary>See <see cref="ScetAlarm.ActsOn"/>.</summary>
        public string ActsOn { get; }

        public IReadOnlyList<ScetAlarmAction> Actions { get; }
    }

    /// <summary>
    /// One tick in progress, between <see cref="ScetAlarmRoster.BeginTick"/> and
    /// <see cref="ScetAlarmRoster.EndTick"/>.
    ///
    /// <para>It exists because a tick is evaluated in more than one pass, on more
    /// than one thread: the entries read off the simulation's own state are
    /// evaluated on the Unity main thread, the rest off the archive on the
    /// Courier. What is genuinely once-per-tick, the rewind clear and the
    /// off-tick change flag, happens in <c>BeginTick</c> and is carried here, so
    /// a second pass cannot do it again.</para>
    /// </summary>
    public sealed class ScetAlarmTickState
    {
        internal readonly double NowUt;

        /// <summary>
        /// Whether a pass may read anything at all. A non-finite clock and a
        /// rewind both end the tick where they are found: there is nothing to
        /// evaluate against a clock that is not a number, and everything held
        /// across a rewind was armed in a timeline that no longer exists.
        /// </summary>
        internal readonly bool Live;

        internal readonly ScetAlarmTick Tick;

        internal ScetAlarmTickState(double nowUt, bool live, ScetAlarmTick tick)
        {
            NowUt = nowUt;
            Live = live;
            Tick = tick;
        }

        /// <summary>
        /// Whether anything has asked for the warp to stop so far this tick.
        /// Read between passes, by the one that holds the actuator.
        /// </summary>
        public bool StopWarp => Tick.StopWarp;

        /// <summary>The fastest rate the alarms evaluated so far this tick allow, or null for no limit. See <see cref="ScetAlarmTick.MaxWarpRate"/>.</summary>
        public double? MaxWarpRate => Tick.MaxWarpRate;

        /// <summary>The onboard actions queued so far this tick. Read between passes, by the one that holds the actuator.</summary>
        public IReadOnlyList<ScetAlarmActionsDue> ActionsDue => Tick.ActionsDue;
    }

    /// <summary>
    /// The armed set of SCET alarms and the decision of when each comes due.
    /// KSP-free, clock-free and reading-free: it is told the universal time and
    /// told what the craft's instruments say, and answers what should happen, so
    /// the whole arm can be exercised headlessly.
    ///
    /// <para>A SCET alarm is evaluated against the game's own clock and the
    /// game's own state, upstream of the reveal gate, which is the entire point
    /// of it. A client cannot do either for itself. For a time condition it
    /// holds the clock but not the geometry: the signal delay moves continuously,
    /// so subtracting it once at the moment the operator clicks is right for
    /// that instant and wrong by however much the geometry drifted by the time
    /// the alarm was due. For a threshold it does not hold the number at all,
    /// only a copy of it one signal delay old, which is not an answer to "is it
    /// above 100 km now".</para>
    ///
    /// <para>Two instants per alarm either way, mirroring what the client's own
    /// alarm state machine does on its own clock. A time alarm stops the warp at
    /// <c>ut - leadSeconds</c> and fires at <c>ut</c>; a threshold stops it on
    /// the first reading that matches and fires once the condition has held for
    /// its sustain window. Both stops are latched rather than level-tested, so
    /// one warp step that jumps clean over both instants does both, once, on the
    /// tick it lands, and a condition that keeps holding cannot command the warp
    /// down again on every tick after.</para>
    ///
    /// <para><b>An armed alarm never expires.</b> It survives every client
    /// disconnecting, and only a disarm, a craft switch that cancels it or a
    /// quickload ends it, so a roster nobody tends grows by one row and one
    /// standing subscription (holder <c>scet-alarm:&lt;id&gt;</c>) per alarm for
    /// the game session. A threshold row is about 440 bytes on the wire
    /// (<c>ScetRosterGrowthTests</c> measures it), so a thousand forgotten
    /// alarms are about 440 KB a keyframe and a thousand held subscriptions. That is deliberately left unbounded: the alarm exists to
    /// stop a warp when nobody is watching.</para>
    ///
    /// <para><b>What is decided here never reaches the wire.</b> The notice
    /// carries an id and an instant. The reading that caused it does not: the
    /// warp stops where the alarm came due, and the telemetry stays where it
    /// was.</para>
    /// </summary>
    public sealed class ScetAlarmRoster
    {
        /// <summary>
        /// A backward jump larger than this is a different timeline rather than
        /// a clock jitter. Generous, because the only thing on the other side of
        /// it is a quickload or a revert, and nothing legitimately steps UT
        /// backwards by a second.
        /// </summary>
        private const double RewindToleranceSeconds = 1.0;

        private sealed class Entry
        {
            public ScetAlarm Alarm = new ScetAlarm();

            /// <summary>Whether this alarm has already asked for the warp to stop.</summary>
            public bool SteppedDown;

            /// <summary>
            /// Threshold only: the universal time the condition most recently
            /// started holding, or null while it does not hold. The sustain
            /// window is measured from here, so a condition that lapses and
            /// comes back starts its window again rather than banking the time
            /// it was false for.
            /// </summary>
            public double? MatchSinceUt;

            /// <summary>
            /// Contract objective only: where the objective sat in its
            /// contract's list the last time its title matched, so it is still
            /// found after the game renames it.
            /// </summary>
            public int? ParameterPosition;
        }

        /// <summary>Insertion-ordered so the roster, and the notices off it, keep the order the operator armed things in.</summary>
        private readonly List<Entry> _entries = new List<Entry>();

        private double? _lastEvaluatedUt;

        /// <summary>
        /// The revision of the last plan upload each craft took. Kept beside the
        /// alarms because an upload with no steps leaves none to carry it, and
        /// forgotten with them, since a timeline gone back on never took it.
        /// </summary>
        private readonly Dictionary<string, int> _programRevisions = new Dictionary<string, int>(StringComparer.Ordinal);

        private string? _game;

        private string? _save;

        /// <summary>
        /// Whether an <see cref="Arm"/> or a <see cref="Disarm"/> has moved the
        /// roster since the last <see cref="Evaluate"/> reported on it.
        ///
        /// <para>Those two are the only mutations that arrive from outside a
        /// tick: they come off a command handler, and the tick that follows has
        /// no other way to know anything happened. Everything else that changes
        /// the roster (a fire, a rewind, an alarm going unreachable) is decided
        /// inside <see cref="Evaluate"/> and says so on the tick it decides.
        /// Without this an operator's arm reached the host and stayed invisible
        /// until some later alarm fired and republished the roster on its
        /// way.</para>
        /// </summary>
        private bool _pendingChange;

        /// <summary>
        /// The craft being flown, in the <c>"vessel:&lt;guid&gt;"</c> vocabulary, or
        /// null before any has been. Kept through a spell with no craft at all (the
        /// space centre, the tracking station), so leaving flight and coming back
        /// to the same craft is not a switch.
        /// </summary>
        public string? FlownCraft { get; private set; }

        /// <summary>How many alarms are held, armed or fired. For a health report and for tests.</summary>
        public int Count => _entries.Count;

        /// <summary>
        /// Tell the roster which game is loaded, <paramref name="game"/> naming the
        /// save and the load. A change from one game to another drops every alarm and
        /// forgets the craft being flown: they belong to the game they were armed in,
        /// and a later save's clock can stand anywhere relative to theirs, so the
        /// rewind check cannot be relied on to clear them. Call it before
        /// <see cref="ObserveFlownCraft"/> and <see cref="BeginTick"/>, or the first tick
        /// of the new game evaluates the old one's alarms. Null names no game and
        /// changes nothing. Returns whether the roster changed.
        /// </summary>
        public bool ObserveGame(string? game)
        {
            if (string.IsNullOrEmpty(game))
            {
                return false;
            }
            var previous = _game;
            _game = game;
            if (previous == null || string.Equals(previous, game, StringComparison.Ordinal))
            {
                return false;
            }

            FlownCraft = null;
            _lastEvaluatedUt = null;
            var cleared = Clear();
            _pendingChange |= cleared;
            return cleared;
        }

        /// <summary>The save folder of the loaded game, or null before the game has named one.</summary>
        public string? Save => _save;

        /// <summary>
        /// Tell the roster which save is loaded. Every alarm armed from now on is
        /// stamped with it, and one restored without a stamp takes it.
        /// </summary>
        public void ObserveSave(string? save)
        {
            if (string.IsNullOrEmpty(save))
            {
                return;
            }
            _save = save;
        }

        /// <summary>
        /// Whether an arm naming <paramref name="save"/> was made in a save other
        /// than the loaded one. An arm naming none, or a roster that has not been
        /// told its save, is not.
        /// </summary>
        public bool BelongsToAnotherSave(string? save) =>
            !string.IsNullOrEmpty(save)
            && !string.IsNullOrEmpty(_save)
            && !string.Equals(save, _save, StringComparison.Ordinal);

        /// <summary>
        /// Tell the roster which craft is being flown, <paramref name="craft"/>
        /// null for none. A change from one craft to a different one cancels every
        /// alarm still armed: alarms belong to the craft being flown, so a switch
        /// ends them rather than leaving them to fire for a craft nobody is flying.
        ///
        /// <para>Reported as an off-tick change, the same as an arm, so the tick
        /// that follows republishes the roster. Returns whether anything was
        /// cancelled.</para>
        /// </summary>
        public bool ObserveFlownCraft(string? craft)
        {
            if (string.IsNullOrEmpty(craft))
            {
                return false;
            }
            var previous = FlownCraft;
            FlownCraft = craft;
            if (previous == null || string.Equals(previous, craft, StringComparison.Ordinal))
            {
                return false;
            }

            var cancelled = false;
            foreach (var entry in _entries)
            {
                if (entry.Alarm.State != ScetAlarmState.Armed)
                {
                    continue;
                }
                entry.Alarm.State = ScetAlarmState.Cancelled;
                entry.MatchSinceUt = null;
                cancelled = true;
            }
            _pendingChange |= cancelled;
            return cancelled;
        }

        /// <summary>
        /// Whether an arm naming <paramref name="subject"/> is about a craft other
        /// than the one being flown. Only a craft subject can be: the game belongs
        /// to whichever craft is flown, and before any craft has been flown there
        /// is nothing to compare against.
        /// </summary>
        public bool NamesAnotherCraft(string? subject) =>
            FlownCraft != null
            && subject != null
            && subject.StartsWith("vessel:", StringComparison.Ordinal)
            && !string.Equals(subject, FlownCraft, StringComparison.Ordinal);

        /// <summary>
        /// Register an alarm, or replace the one already held under the same id.
        ///
        /// <para>Replace rather than reject, so a client re-arming after a
        /// reconnect is idempotent and cannot leave a duplicate row. A replaced
        /// entry loses its latches with its old condition, which is correct: the
        /// operator moved the instant, so the alarm has not fired at the new
        /// one.</para>
        ///
        /// <para>Returns whether the roster now differs from before, so a caller
        /// republishes only on a real change.</para>
        /// </summary>
        public bool Arm(ScetAlarmArmArgs? args, string armedBy)
        {
            if (args == null || string.IsNullOrEmpty(args.Id))
            {
                return false;
            }

            var condition = args.Condition ?? new ScetAlarmCondition();
            var alarm = new ScetAlarm
            {
                Id = args.Id,
                Name = args.Name ?? "",
                ArmedBy = armedBy ?? "",
                // Taken from the arguments, unlike ArmedBy: an operator at one
                // centre may ask when another centre will know. Resolved HERE
                // rather than left empty for a reader to interpret, so the
                // roster a client reconciles against says where each alarm is
                // read and nowhere has to work it out twice.
                Vantage = ScetAlarmVantage.Of(args),
                Subject = ScetAlarmVantage.SubjectOf(args),
                Condition = Copy(condition),
                State = ScetAlarmState.Armed,
                FiredAtUt = null,
                OnFire = Copy(args.OnFire),
                Save = string.IsNullOrEmpty(args.Save) ? _save ?? "" : args.Save,
                StopsWarp = args.StopsWarp,
                InGameAlarmClock = args.InGameAlarmClock,
                After = string.Equals(args.After, args.Id, StringComparison.Ordinal) ? "" : args.After ?? "",
                AfterSeconds = args.AfterSeconds > 0 ? args.AfterSeconds : 0,
                ActsOn = args.OnFire != null && args.OnFire.Count > 0
                    ? ScetAlarmActions.ActsOnOf(args)
                    : "",
            };

            var index = IndexOf(args.Id);
            if (index >= 0)
            {
                if (SameAs(_entries[index].Alarm, alarm))
                {
                    // A client holding a restored alarm has claimed it.
                    if (!_entries[index].Alarm.Restored)
                    {
                        return false;
                    }
                    _entries[index].Alarm.Restored = false;
                    _pendingChange = true;
                    return true;
                }
                // The copy in the game's clock is the same alarm's, moved or
                // dropped by the mirror on its next pass, never orphaned here.
                alarm.GameAlarmId = _entries[index].Alarm.GameAlarmId;
                alarm.GameEdits = _entries[index].Alarm.GameEdits;
                var held = _entries[index].Alarm;
                if (held.State == ScetAlarmState.Armed
                    && string.Equals(held.After, alarm.After, StringComparison.Ordinal))
                {
                    alarm.ActiveSinceUt = held.ActiveSinceUt;
                }
                _entries[index] = new Entry { Alarm = alarm };
                _pendingChange = true;
                return true;
            }

            _entries.Add(new Entry { Alarm = alarm });
            _pendingChange = true;
            return true;
        }

        /// <summary>
        /// Replace the plan a craft holds with <paramref name="args"/>, whole.
        ///
        /// <para>Each step's alarm follows the step listed before it. A step whose
        /// alarm has fired stays fired and is never armed again; a step the client
        /// saw end (<see cref="PlanUploadStep.EndedAtUt"/>) is not armed, and the
        /// step after it is active from that instant. An alarm of the craft's plan
        /// that the upload does not list is removed. Re-arming keeps an active
        /// step's activation when its leader is unchanged, as
        /// <see cref="Arm"/> does.</para>
        ///
        /// <para>Returns false, changing nothing, for an upload of a lower revision
        /// than the last one the craft took, whichever plan either was of;
        /// otherwise whether the roster changed.</para>
        /// </summary>
        public bool ApplyProgram(PlanUploadArgs? args, string armedBy)
        {
            if (args == null || string.IsNullOrEmpty(args.Vessel))
            {
                return false;
            }

            var held = _entries
                .Where(e => !string.IsNullOrEmpty(e.Alarm.Program)
                    && string.Equals(e.Alarm.Subject, args.Vessel, StringComparison.Ordinal))
                .ToList();
            if (held.Any(e => e.Alarm.ProgramRevision > args.Revision)
                || (_programRevisions.TryGetValue(args.Vessel, out var taken) && taken > args.Revision))
            {
                return false;
            }
            _programRevisions[args.Vessel] = args.Revision;

            var steps = (args.Steps ?? new List<PlanUploadStep>())
                .Where(st => st != null && !string.IsNullOrEmpty(st.Id))
                .ToList();
            var listed = new HashSet<string>(steps.Select(st => st.Id), StringComparer.Ordinal);
            var changed = false;
            foreach (var entry in held)
            {
                if (!listed.Contains(entry.Alarm.Id))
                {
                    _entries.Remove(entry);
                    changed = true;
                }
            }

            var leader = "";
            double? leaderEnded = null;
            foreach (var step in steps)
            {
                var index = IndexOf(step.Id);
                if (index >= 0 && _entries[index].Alarm.State == ScetAlarmState.Fired)
                {
                    leader = step.Id;
                    leaderEnded = null;
                    continue;
                }
                if (step.EndedAtUt.HasValue)
                {
                    if (index >= 0)
                    {
                        _entries.RemoveAt(index);
                        changed = true;
                    }
                    leader = "";
                    leaderEnded = step.EndedAtUt;
                    continue;
                }

                changed |= Arm(new ScetAlarmArmArgs
                {
                    Id = step.Id,
                    Name = step.Name ?? "",
                    Subject = args.Vessel,
                    Save = args.Save ?? "",
                    Condition = step.Condition ?? new ScetAlarmCondition(),
                    OnFire = step.OnFire ?? new List<ScetAlarmAction>(),
                    ActsOn = args.Vessel,
                    StopsWarp = step.StopsWarp,
                    InGameAlarmClock = false,
                    After = leader,
                    AfterSeconds = step.AfterSeconds,
                }, armedBy);
                var alarm = _entries[IndexOf(step.Id)].Alarm;
                if (!string.Equals(alarm.Program, args.Plan, StringComparison.Ordinal)
                    || alarm.ProgramRevision != args.Revision)
                {
                    alarm.Program = args.Plan ?? "";
                    alarm.ProgramRevision = args.Revision;
                    changed = true;
                }
                if (leaderEnded.HasValue && !alarm.ActiveSinceUt.HasValue)
                {
                    alarm.ActiveSinceUt = leaderEnded;
                    changed = true;
                }
                leader = step.Id;
                leaderEnded = null;
            }

            _pendingChange |= changed;
            return changed;
        }

        /// <summary>
        /// Forget the alarm with this id. Silently succeeds for an id that is
        /// not held, so a client reconciling its own list against the roster
        /// never has to ask first.
        /// </summary>
        public bool Disarm(string? id)
        {
            if (string.IsNullOrEmpty(id))
            {
                return false;
            }
            var index = IndexOf(id!);
            if (index < 0)
            {
                return false;
            }
            _entries.RemoveAt(index);
            _pendingChange = true;
            return true;
        }

        /// <summary>
        /// Record which alarm in the game's clock is this alarm's copy, null for
        /// none. Reported as an off-tick change when it moves, so the roster
        /// carries the link to clients on the next tick.
        /// </summary>
        public bool SetGameAlarm(string id, long? gameAlarmId)
        {
            var index = IndexOf(id);
            if (index < 0 || _entries[index].Alarm.GameAlarmId == gameAlarmId)
            {
                return false;
            }
            _entries[index].Alarm.GameAlarmId = gameAlarmId;
            _pendingChange = true;
            return true;
        }

        /// <summary>
        /// The alarm's copy was deleted in the game's clock, which deletes the
        /// alarm. The row stays, in <see cref="ScetAlarmState.DeletedInGame"/>,
        /// so a client that still holds the alarm learns to drop it rather than
        /// arming it again.
        /// </summary>
        public bool MarkDeletedInGame(string id)
        {
            var index = IndexOf(id);
            if (index < 0 || _entries[index].Alarm.State == ScetAlarmState.DeletedInGame)
            {
                return false;
            }
            var entry = _entries[index];
            entry.Alarm.State = ScetAlarmState.DeletedInGame;
            entry.Alarm.GameAlarmId = null;
            entry.MatchSinceUt = null;
            _pendingChange = true;
            return true;
        }

        /// <summary>
        /// The player edited the alarm's copy in the game's clock: the alarm takes
        /// the copy's title and time. An empty title leaves the name as it is.
        /// </summary>
        public bool EditFromGame(string id, string title, double ut)
        {
            var index = IndexOf(id);
            if (index < 0)
            {
                return false;
            }
            var alarm = _entries[index].Alarm;
            if (alarm.State != ScetAlarmState.Armed || alarm.Condition == null)
            {
                return false;
            }
            var name = string.IsNullOrEmpty(title) ? alarm.Name : title;
            if (string.Equals(alarm.Name, name, StringComparison.Ordinal) && alarm.Condition.Ut == ut)
            {
                return false;
            }
            alarm.Name = name;
            alarm.Condition.Ut = ut;
            alarm.GameEdits++;
            _pendingChange = true;
            return true;
        }

        /// <summary>Whether the alarm under this id was deleted in the game's clock this session.</summary>
        public bool IsDeletedInGame(string? id)
        {
            if (string.IsNullOrEmpty(id))
            {
                return false;
            }
            var index = IndexOf(id!);
            return index >= 0 && _entries[index].Alarm.State == ScetAlarmState.DeletedInGame;
        }

        /// <summary>
        /// Replace the roster with the alarms a save held. Only the armed ones
        /// are taken: a fired, cancelled or deleted alarm is history the clients
        /// that cared have already recorded.
        /// </summary>
        public bool Restore(IEnumerable<ScetAlarm>? saved)
        {
            var changed = Clear();
            if (saved != null)
            {
                foreach (var alarm in saved)
                {
                    if (alarm == null || string.IsNullOrEmpty(alarm.Id) || alarm.State != ScetAlarmState.Armed || alarm.Condition == null)
                    {
                        continue;
                    }
                    var kept = Duplicate(alarm, restored: true);
                    if (string.IsNullOrEmpty(kept.Save))
                    {
                        kept.Save = _save ?? "";
                    }
                    _entries.Add(new Entry { Alarm = kept });
                    changed = true;
                }
            }
            _pendingChange |= changed;
            return changed;
        }

        /// <summary>
        /// Drop everything. Used on a timeline rewind: a fired latch is a
        /// statement about a timeline that no longer exists, and so is an arm
        /// that was placed in it.
        /// </summary>
        public bool Clear()
        {
            _programRevisions.Clear();
            if (_entries.Count == 0)
            {
                return false;
            }
            _entries.Clear();
            return true;
        }

        /// <summary>
        /// Advance to <paramref name="nowUt"/> and say what is due, reading every
        /// threshold condition through the one reader <paramref name="state"/>.
        ///
        /// <para>The whole-roster form of <see cref="BeginTick"/>,
        /// <see cref="EvaluatePass"/> and <see cref="EndTick"/>, for a caller
        /// whose entries all read from the same place. A caller whose entries
        /// read from different places, and therefore on different threads, uses
        /// the three.</para>
        /// </summary>
        public ScetAlarmTick Evaluate(double nowUt, IScetStateReader? state = null)
        {
            var tick = BeginTick(nowUt);
            EvaluatePass(tick, null, _ => state);
            return EndTick(tick);
        }

        /// <summary>
        /// Open a tick at <paramref name="nowUt"/>: the once-per-tick decisions,
        /// taken before any reading.
        ///
        /// <para>Two of them, and they are once-per-tick in the strong sense that
        /// doing them twice would be wrong rather than merely wasteful. The
        /// off-tick change flag is reported exactly once, on whichever tick comes
        /// first, including one that cannot evaluate at all, or a clock that went
        /// briefly non-finite would eat the operator's arm. And a clock that has
        /// gone backwards is a quickload or a revert: everything held was armed
        /// in the timeline that was abandoned, so the roster clears itself rather
        /// than carrying a latch across, and the empty roster it then publishes
        /// is what tells a client to re-arm.</para>
        /// </summary>
        public ScetAlarmTickState BeginTick(double nowUt)
        {
            var tick = new ScetAlarmTick { RosterChanged = _pendingChange };
            _pendingChange = false;

            if (double.IsNaN(nowUt) || double.IsInfinity(nowUt))
            {
                return new ScetAlarmTickState(nowUt, live: false, tick);
            }

            if (_lastEvaluatedUt.HasValue && nowUt < _lastEvaluatedUt.Value - RewindToleranceSeconds)
            {
                tick.RosterChanged |= Clear();
                _lastEvaluatedUt = nowUt;
                return new ScetAlarmTickState(nowUt, live: false, tick);
            }
            _lastEvaluatedUt = nowUt;

            return new ScetAlarmTickState(nowUt, live: true, tick);
        }

        /// <summary>
        /// Evaluate the entries <paramref name="mine"/> accepts, reading each
        /// through the reader <paramref name="readerFor"/> gives it. A null
        /// <paramref name="mine"/> takes every entry.
        ///
        /// <para>Callable more than once per tick, and meant to be: an entry read
        /// off the simulation's own state must be evaluated on the Unity main
        /// thread and one read off the archive on the Courier, so the tick is
        /// split by where each alarm reads rather than by holding a roster
        /// each. Every pass in a tick shares one <see cref="ScetAlarmTickState"/>
        /// and therefore one universal time, which is why a time condition comes
        /// due on the same tick at every vantage.</para>
        ///
        /// <para><paramref name="readerFor"/> may answer null, and its absence is
        /// not an error: a tick with no snapshot to read has nothing to say about
        /// any threshold, and a pass over nothing but time alarms never asks. The
        /// posture either way is that an alarm which cannot be evaluated does not
        /// fire.</para>
        /// </summary>
        public void EvaluatePass(
            ScetAlarmTickState? state,
            Func<ScetAlarm, bool>? mine,
            Func<ScetAlarm, IScetStateReader?>? readerFor)
        {
            if (state == null || !state.Live)
            {
                return;
            }

            foreach (var entry in _entries)
            {
                if (entry.Alarm.State != ScetAlarmState.Armed)
                {
                    continue;
                }
                var condition = entry.Alarm.Condition;
                if (condition == null)
                {
                    continue;
                }
                if (mine != null && !mine(entry.Alarm))
                {
                    continue;
                }
                if (!Active(entry, state.NowUt, state.Tick))
                {
                    continue;
                }

                switch (condition.Kind)
                {
                    case ScetAlarmConditionKind.Time:
                        EvaluateTime(entry, condition, state.NowUt, state.Tick);
                        break;
                    case ScetAlarmConditionKind.Threshold:
                        EvaluateThreshold(
                            entry,
                            condition,
                            state.NowUt,
                            state.Tick,
                            readerFor == null ? null : readerFor(entry.Alarm));
                        break;
                    case ScetAlarmConditionKind.ContractParameter:
                        EvaluateContractParameter(
                            entry,
                            condition,
                            state.NowUt,
                            state.Tick,
                            readerFor == null ? null : readerFor(entry.Alarm));
                        break;
                    case ScetAlarmConditionKind.TopicInstant:
                        EvaluateTopicInstant(
                            entry,
                            condition,
                            state.NowUt,
                            state.Tick,
                            readerFor == null ? null : readerFor(entry.Alarm));
                        break;
                }
                if (entry.Alarm.State == ScetAlarmState.Fired)
                {
                    ActivateFollowers(entry.Alarm, state.NowUt);
                }
            }
        }

        /// <summary>
        /// Whether an armed alarm is to be judged this tick: it has become active,
        /// and the delay counted from that instant has run. An alarm that follows
        /// one that can never fire becomes unreachable itself.
        /// </summary>
        private bool Active(Entry entry, double nowUt, ScetAlarmTick tick)
        {
            var alarm = entry.Alarm;
            if (!alarm.ActiveSinceUt.HasValue)
            {
                if (string.IsNullOrEmpty(alarm.After))
                {
                    alarm.ActiveSinceUt = nowUt;
                    tick.RosterChanged = true;
                }
                else
                {
                    var leader = IndexOf(alarm.After);
                    if (leader < 0)
                    {
                        return false;
                    }
                    var lead = _entries[leader].Alarm;
                    if (lead.State != ScetAlarmState.Fired || !lead.FiredAtUt.HasValue)
                    {
                        if (lead.State != ScetAlarmState.Armed)
                        {
                            alarm.State = ScetAlarmState.Unreachable;
                            tick.RosterChanged = true;
                        }
                        return false;
                    }
                    alarm.ActiveSinceUt = lead.FiredAtUt.Value;
                    tick.RosterChanged = true;
                }
            }

            var due = alarm.ActiveSinceUt!.Value + alarm.AfterSeconds;
            if (nowUt >= due)
            {
                return true;
            }
            if (SlowsWarp(alarm))
            {
                tick.LimitWarpRate((due - nowUt) / CaptureCoverSeconds);
            }
            return false;
        }

        /// <summary>
        /// Whether the warp is slowed on the way to this alarm's known moment so a
        /// coarse tick cannot carry the clock past it. True for every alarm that
        /// stops the warp, and for a plan step that does not: a step of a plan
        /// stepped past would leave the plan waiting, and an instant that moves on
        /// once passed (the next apoapsis) would not come round for an orbit.
        /// Slowing is all a plan step that does not stop the warp gets.
        /// </summary>
        private static bool SlowsWarp(ScetAlarm alarm) =>
            alarm.StopsWarp || !string.IsNullOrEmpty(alarm.Program);

        /// <summary>The alarms following <paramref name="leader"/>, made active at its fire, so a follower listed before it or saved after it does not wait for a leader the roster no longer holds.</summary>
        private void ActivateFollowers(ScetAlarm leader, double nowUt)
        {
            foreach (var entry in _entries)
            {
                if (entry.Alarm.State == ScetAlarmState.Armed
                    && !entry.Alarm.ActiveSinceUt.HasValue
                    && string.Equals(entry.Alarm.After, leader.Id, StringComparison.Ordinal))
                {
                    entry.Alarm.ActiveSinceUt = nowUt;
                }
            }
        }

        /// <summary>Whether any armed alarm waits on a contract objective, so a tick can skip building the career index when none does.</summary>
        public bool WatchesContracts() =>
            _entries.Any(e => e.Alarm.State == ScetAlarmState.Armed
                && e.Alarm.Condition?.Kind == ScetAlarmConditionKind.ContractParameter);

        /// <summary>Close the tick and answer what it decided, over every pass.</summary>
        public ScetAlarmTick EndTick(ScetAlarmTickState state) => state.Tick;

        /// <summary>
        /// The real seconds of game time one capture may be allowed to cover on the
        /// way to a step-down: the warp is held to a rate at which the lead
        /// instant is at least this many real seconds away, so a capture that
        /// runs late cannot carry the clock past it.
        /// </summary>
        internal const double CaptureCoverSeconds = 2.0;

        private static void EvaluateTime(
            Entry entry, ScetAlarmCondition condition, double nowUt, ScetAlarmTick tick)
        {
            var lead = condition.LeadSeconds > 0 ? condition.LeadSeconds : 0;
            if (!entry.SteppedDown)
            {
                var steppingDown = nowUt >= condition.Ut - lead;
                if (steppingDown)
                {
                    entry.SteppedDown = true;
                }

                if (steppingDown && entry.Alarm.StopsWarp)
                {
                    tick.StopWarp = true;
                }

                if (!steppingDown && SlowsWarp(entry.Alarm))
                {
                    tick.LimitWarpRate((condition.Ut - lead - nowUt) / CaptureCoverSeconds);
                }
            }

            if (nowUt < condition.Ut)
            {
                return;
            }
            Fire(entry, nowUt, tick);
        }

        /// <summary>
        /// One threshold against one reading of the craft's true state, taken
        /// upstream of the reveal gate.
        ///
        /// <para>Two instants again, as the time arm has: the warp stops on the
        /// first reading that matches, and the alarm fires once the condition
        /// has held for its sustain window. The order is not an optimisation. A
        /// sustain window is a span of the craft's own time, and one warped tick
        /// covers thousands of seconds of it, so a window that was only ever
        /// sampled twice would be "sustained" on no evidence. Stopping first is
        /// what buys the window real ticks to be measured over.</para>
        /// </summary>
        private static void EvaluateThreshold(
            Entry entry,
            ScetAlarmCondition condition,
            double nowUt,
            ScetAlarmTick tick,
            IScetStateReader? state)
        {
            if (state == null)
            {
                return;
            }

            var reading = state.Read(
                entry.Alarm.Subject ?? "", condition.Topic ?? "", condition.FieldPath ?? "");

            if (reading.Status == ScetReadingStatus.SubjectGone)
            {
                // The craft is not coming back, so neither is the condition. Said
                // on the roster rather than left pending forever, because the
                // simulation knows this and the command centre cannot.
                entry.Alarm.State = ScetAlarmState.Unreachable;
                entry.MatchSinceUt = null;
                tick.RosterChanged = true;
                return;
            }

            if (reading.Status != ScetReadingStatus.Observed)
            {
                return;
            }

            var holds = reading.IsFlag
                && condition.Op != ScetAlarmThresholdOp.Equal
                && condition.Op != ScetAlarmThresholdOp.NotEqual
                    ? false
                    : Matches(reading.Value, condition.Op, condition.Threshold);
            Held(entry, condition, holds, nowUt, tick);
        }

        /// <summary>
        /// A time condition whose instant is read off a Topic every tick instead
        /// of being fixed when the alarm was armed.
        ///
        /// <para>The warp is stopped <c>LeadSeconds</c> before the instant the
        /// Topic publishes now and the alarm fires when the clock reaches it,
        /// exactly as a time alarm does, so it takes the same warp stop and the
        /// same notice. What differs is that the instant can move: a shorter
        /// project overtaking the one being followed brings it earlier, and a
        /// slower rate pushes it later. The step-down is therefore taken back
        /// when the instant moves out of the lead window, so the warp is
        /// stopped again if it comes back in.</para>
        ///
        /// <para>The instant last read is kept on the condition's
        /// <c>Ut</c>, so the roster shows what the alarm is currently waiting
        /// for. A field that is absent or null leaves the condition unmet and
        /// the alarm armed.</para>
        /// </summary>
        private static void EvaluateTopicInstant(
            Entry entry,
            ScetAlarmCondition condition,
            double nowUt,
            ScetAlarmTick tick,
            IScetStateReader? state)
        {
            if (state == null)
            {
                return;
            }

            var reading = state.Read(
                entry.Alarm.Subject ?? "", condition.Topic ?? "", condition.FieldPath ?? "");

            if (reading.Status == ScetReadingStatus.SubjectGone)
            {
                entry.Alarm.State = ScetAlarmState.Unreachable;
                tick.RosterChanged = true;
                return;
            }

            if (reading.Status != ScetReadingStatus.Observed)
            {
                return;
            }

            var instant = reading.Value;
            if (Math.Abs(instant - condition.Ut) >= InstantMovedSeconds)
            {
                condition.Ut = instant;
                tick.RosterChanged = true;
            }

            var lead = condition.LeadSeconds > 0 ? condition.LeadSeconds : 0;
            if (nowUt < instant - lead)
            {
                entry.SteppedDown = false;
                if (SlowsWarp(entry.Alarm))
                {
                    tick.LimitWarpRate((instant - lead - nowUt) / CaptureCoverSeconds);
                }
                return;
            }

            if (!entry.SteppedDown)
            {
                entry.SteppedDown = true;
                if (entry.Alarm.StopsWarp)
                {
                    tick.StopWarp = true;
                }
            }

            if (nowUt >= instant)
            {
                Fire(entry, nowUt, tick);
            }
        }

        /// <summary>The least a followed instant has to move before the roster is republished with it, seconds.</summary>
        private const double InstantMovedSeconds = 0.5;

        /// <summary>
        /// One contract objective against the career the reader hands over, the
        /// same two instants as a threshold: the warp stops on the first tick the
        /// objective is in its target state, and the alarm fires once it has
        /// stayed there for the sustain window.
        ///
        /// <para>Career bookkeeping belongs to the save rather than to a craft, so
        /// it is read at the <c>"game"</c> subject whatever the alarm names, and
        /// a craft being lost says nothing about it. The alarm goes
        /// <see cref="ScetAlarmState.Unreachable"/> when its contract has finished
        /// with the objective in another state, or has left the career, which only
        /// a reader that is also an <see cref="IScetFinishedContracts"/> can
        /// tell.</para>
        ///
        /// <para>The objective is found by its armed title and then followed by
        /// its position in the contract's list, because the game renames an
        /// objective when it completes.</para>
        /// </summary>
        private static void EvaluateContractParameter(
            Entry entry,
            ScetAlarmCondition condition,
            double nowUt,
            ScetAlarmTick tick,
            IScetStateReader? state)
        {
            if (state?.ReadPayload("game", CareerViewProvider.Topic) is not { } career)
            {
                return;
            }
            var matched = ScetPayload.MatchContractParameter(
                career,
                (state as IScetFinishedContracts)?.FinishedContracts("game"),
                condition.ContractId ?? "",
                condition.ParameterTitle ?? "",
                condition.TargetState,
                ref entry.ParameterPosition);
            switch (matched)
            {
                case ContractParameterMatch.Holds:
                    Held(entry, condition, holds: true, nowUt, tick);
                    return;
                case ContractParameterMatch.NotYet:
                    Held(entry, condition, holds: false, nowUt, tick);
                    return;
                case ContractParameterMatch.Never:
                    entry.Alarm.State = ScetAlarmState.Unreachable;
                    entry.MatchSinceUt = null;
                    tick.RosterChanged = true;
                    return;
                default:
                    return;
            }
        }

        /// <summary>
        /// A condition read as holding or not this tick: stop the warp on its
        /// first match, start or clear the sustain window, and fire once it has
        /// held for the whole window.
        /// </summary>
        private static void Held(
            Entry entry, ScetAlarmCondition condition, bool holds, double nowUt, ScetAlarmTick tick)
        {
            if (!holds)
            {
                entry.MatchSinceUt = null;
                return;
            }

            if (!entry.SteppedDown)
            {
                entry.SteppedDown = true;
                if (entry.Alarm.StopsWarp)
                {
                    tick.StopWarp = true;
                }
            }

            entry.MatchSinceUt ??= nowUt;
            var sustain = condition.SustainSeconds > 0 ? condition.SustainSeconds : 0;
            if (nowUt - entry.MatchSinceUt.Value < sustain)
            {
                return;
            }

            Fire(entry, nowUt, tick);
        }

        private static bool Matches(double reading, ScetAlarmThresholdOp op, double threshold)
        {
            switch (op)
            {
                case ScetAlarmThresholdOp.GreaterThan: return reading > threshold;
                case ScetAlarmThresholdOp.GreaterThanOrEqual: return reading >= threshold;
                case ScetAlarmThresholdOp.LessThan: return reading < threshold;
                case ScetAlarmThresholdOp.LessThanOrEqual: return reading <= threshold;
                case ScetAlarmThresholdOp.Equal: return reading == threshold;
                case ScetAlarmThresholdOp.NotEqual: return reading != threshold;
                default: return false;
            }
        }

        /// <summary>
        /// Latch one alarm and queue its notice.
        ///
        /// <para>The instant recorded is the one the clock actually reached, not
        /// the one the operator asked for. Under a coarse warp step a tick can
        /// land well past either kind of condition, and the difference is a fact
        /// about the simulation's own granularity rather than anything observed
        /// aboard the craft, so reporting it leaks nothing and reporting the
        /// operator's own number instead would be a readout that cannot be
        /// checked against anything.</para>
        ///
        /// <para>The notice says which alarm and when, and nothing else. For a
        /// threshold that is the whole point: the measured value is the one
        /// thing that must not travel early, because "altitude passed 100 km" is
        /// a claim about the craft wearing the operator's own words.</para>
        /// </summary>
        private static void Fire(Entry entry, double nowUt, ScetAlarmTick tick)
        {
            entry.Alarm.State = ScetAlarmState.Fired;
            entry.Alarm.FiredAtUt = nowUt;
            if (entry.Alarm.StopsWarp)
            {
                tick.StopWarp = true;
            }
            tick.RosterChanged = true;
            var notice = new ScetAlarmFired
            {
                Id = entry.Alarm.Id,
                FiredAtUt = nowUt,
                // Echoed so a reader can tell which place learned it without
                // consulting the roster. A notice at the subject's own vantage
                // is the one the warp stopped for.
                Vantage = entry.Alarm.Vantage ?? "",
            };
            tick.Fired.Add(notice);
            // The arm refuses actions anywhere else, and this holds the line
            // again for an entry that reached the roster by another route: an
            // action queued from a command centre's verdict would act on the
            // craft a light-time before the craft could have been told.
            if (entry.Alarm.OnFire.Count > 0 && ScetAlarmVantage.IsTheSubjectsOwn(entry.Alarm))
            {
                tick.ActionsDue.Add(new ScetAlarmActionsDue(
                    notice, entry.Alarm.ActsOn ?? "", Copy(entry.Alarm.OnFire)));
            }
        }

        /// <summary>
        /// The roster as the <c>alarm.activeList</c> channel publishes it. A fresh
        /// copy each call: the caller hands it to a publisher that carries it to
        /// another thread, and the entries here keep being mutated.
        /// </summary>
        public List<ScetAlarm> Snapshot()
        {
            var rows = new List<ScetAlarm>(_entries.Count);
            foreach (var entry in _entries)
            {
                rows.Add(Duplicate(entry.Alarm));
            }
            return rows;
        }

        private int IndexOf(string id)
        {
            for (var i = 0; i < _entries.Count; i++)
            {
                if (string.Equals(_entries[i].Alarm.Id, id, StringComparison.Ordinal))
                {
                    return i;
                }
            }
            return -1;
        }

        /// <summary>
        /// Whether re-arming would change nothing an operator or a client could
        /// see. Compared on the fields the roster publishes, so an identical
        /// re-arm on every reconnect does not churn the channel.
        /// </summary>
        private static bool SameAs(ScetAlarm held, ScetAlarm incoming)
        {
            return held.State == ScetAlarmState.Armed
                && string.Equals(held.Name, incoming.Name, StringComparison.Ordinal)
                && string.Equals(held.ArmedBy, incoming.ArmedBy, StringComparison.Ordinal)
                && string.Equals(held.Vantage, incoming.Vantage, StringComparison.Ordinal)
                && string.Equals(held.Subject, incoming.Subject, StringComparison.Ordinal)
                && held.Condition != null
                && incoming.Condition != null
                && held.Condition.Kind == incoming.Condition.Kind
                && (held.Condition.Kind == ScetAlarmConditionKind.TopicInstant
                    || held.Condition.Ut == incoming.Condition.Ut)
                && held.Condition.LeadSeconds == incoming.Condition.LeadSeconds
                && string.Equals(held.Condition.Topic, incoming.Condition.Topic, StringComparison.Ordinal)
                && string.Equals(held.Condition.FieldPath, incoming.Condition.FieldPath, StringComparison.Ordinal)
                && held.Condition.Op == incoming.Condition.Op
                && held.Condition.Threshold == incoming.Condition.Threshold
                && held.Condition.SustainSeconds == incoming.Condition.SustainSeconds
                && string.Equals(held.Condition.ContractId, incoming.Condition.ContractId, StringComparison.Ordinal)
                && string.Equals(held.Condition.ParameterTitle, incoming.Condition.ParameterTitle, StringComparison.Ordinal)
                && held.Condition.TargetState == incoming.Condition.TargetState
                && string.Equals(held.ActsOn, incoming.ActsOn, StringComparison.Ordinal)
                && held.StopsWarp == incoming.StopsWarp
                && held.InGameAlarmClock == incoming.InGameAlarmClock
                && string.Equals(held.After, incoming.After, StringComparison.Ordinal)
                && held.AfterSeconds == incoming.AfterSeconds
                && SameActions(held.OnFire, incoming.OnFire);
        }

        private static bool SameActions(List<ScetAlarmAction> held, List<ScetAlarmAction> incoming)
        {
            if (held.Count != incoming.Count)
            {
                return false;
            }
            for (var i = 0; i < held.Count; i++)
            {
                if (held[i].Kind != incoming[i].Kind || held[i].Group != incoming[i].Group)
                {
                    return false;
                }
            }
            return true;
        }

        /// <summary>Actions detached from whoever handed them over, for the reason <see cref="Copy(ScetAlarmCondition?)"/> gives.</summary>
        private static ScetAlarm Duplicate(ScetAlarm a, bool restored = false) => new ScetAlarm
        {
            Id = a.Id,
            Name = a.Name,
            ArmedBy = a.ArmedBy,
            Vantage = a.Vantage,
            Subject = a.Subject,
            Condition = Copy(a.Condition),
            State = a.State,
            FiredAtUt = a.FiredAtUt,
            OnFire = Copy(a.OnFire),
            ActsOn = a.ActsOn,
            GameAlarmId = a.GameAlarmId,
            GameEdits = a.GameEdits,
            Restored = restored || a.Restored,
            Save = a.Save,
            StopsWarp = a.StopsWarp,
            InGameAlarmClock = a.InGameAlarmClock,
            After = a.After,
            AfterSeconds = a.AfterSeconds,
            ActiveSinceUt = a.ActiveSinceUt,
            Program = a.Program,
            ProgramRevision = a.ProgramRevision,
        };

        private static List<ScetAlarmAction> Copy(List<ScetAlarmAction>? actions)
        {
            var copy = new List<ScetAlarmAction>(actions?.Count ?? 0);
            if (actions == null)
            {
                return copy;
            }
            foreach (var a in actions)
            {
                if (a != null)
                {
                    copy.Add(new ScetAlarmAction { Kind = a.Kind, Group = a.Group });
                }
            }
            return copy;
        }

        /// <summary>
        /// A condition detached from whoever handed it over. Both directions
        /// need one: an incoming arm must not stay reachable by the caller that
        /// sent it, and a published snapshot must not expose the live entry a
        /// later tick will mutate.
        /// </summary>
        private static ScetAlarmCondition Copy(ScetAlarmCondition? c)
        {
            if (c == null)
            {
                return new ScetAlarmCondition();
            }
            return new ScetAlarmCondition
            {
                Kind = c.Kind,
                Ut = c.Ut,
                LeadSeconds = c.LeadSeconds,
                Topic = c.Topic ?? "",
                FieldPath = c.FieldPath ?? "",
                Op = c.Op,
                Threshold = c.Threshold,
                SustainSeconds = c.SustainSeconds,
                ContractId = c.ContractId ?? "",
                ParameterTitle = c.ParameterTitle ?? "",
                TargetState = c.TargetState,
            };
        }
    }
}
