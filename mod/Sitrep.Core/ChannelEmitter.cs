using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Core
{
    /// <summary>
    /// The v1 mod sampled every channel every physics tick into unbounded
    /// memory, this is the perf fix (streaming-slice-1 Track A): a decision
    /// function that scales sampling/emission cost with how much a channel
    /// actually changes, not with how often the host happens to call it.
    ///
    /// Given <c>(channelId, value, ut)</c>, <see cref="Decide"/> answers
    /// emit-or-skip via four gates, in this order:
    ///
    /// 1. Forced keyframe (subscribe / <see cref="Reset"/>), fully
    ///    unconditional, bypasses every other gate below. A brand-new
    ///    channel (one <see cref="Decide"/> has never been called for)
    ///    starts in this state, so the very first call for any channel is
    ///    always a keyframe.
    /// 2. Keyframe cadence: unconditional emit if
    ///    <c>ut - lastKeyframeUt &gt;= KeyframeIntervalUt</c> and at least
    ///    <see cref="KeyframeFloorRealSec"/> of real time has passed since the
    ///    last keyframe, regardless of whether the value changed. A keyframe
    ///    held by the floor falls through to the gates below, so a moved
    ///    value still goes out. Evaluated before the UT-cadence gate
    ///    below and independent of it: a due keyframe is the correctness
    ///    baseline and must not be starved even when
    ///    <c>MinSampleIntervalUt &gt;= KeyframeIntervalUt</c>.
    /// 3. UT-cadence gate: skip if <c>ut - lastSampledUt &lt;
    ///    MinSampleIntervalUt</c>; the channel isn't even considered for a
    ///    change emission this call. This is the inner gate;
    ///    <see cref="SubscriptionRegistry"/> is the outer one (zero
    ///    subscribers ⇒ the caller should never reach this method at all,
    ///    see that class's doc comment).
    /// 4. Deadband change-gate, itself capped by the max-rate clamp, emit
    ///    only if the value cleared the quantum (numeric) or is not-equal
    ///    (discrete/structured) to the last emitted value, and at least
    ///    <c>MaxRateIntervalUt</c> has passed since the last change emission.
    ///    "Not-equal" for a structured payload is a value comparison
    ///    (<see cref="StructuralEquality"/>), because a mapper builds its
    ///    payload tree from scratch every call and reference equality answered
    ///    "changed" every time; the compare is skipped adaptively on a value
    ///    observed to move every tick, see
    ///    <see cref="HasChangedBeyondQuantum"/>.
    ///
    /// One <see cref="ChannelEmitter"/> instance manages every channel it's
    /// asked about (keyed by <c>channelId</c>) rather than one instance per
    /// channel, per the streaming-slice-1 plan's "given (channelId, value,
    /// ut)" framing: per-channel state is a private dictionary entry,
    /// created lazily on first use.
    ///
    /// Every cadence is in UT, the <c>ut</c> the caller passes into each
    /// <see cref="Decide"/> call. The one wall-clock reading is the keyframe
    /// floor's, through the injected real clock, and it can only hold a
    /// keyframe, never cause an emission: calling <see cref="Decide"/>
    /// repeatedly at the same ut (e.g. a host that hasn't advanced the physics
    /// clock yet) can never itself produce more than the UT gates allow.
    /// </summary>
    public sealed class ChannelEmitter
    {
        private sealed class ChannelState
        {
            public double? LastSampledUt;
            public double? LastKeyframeUt;
            public double? LastKeyframeRealSec;
            public double? LastEmittedUt;
            public object? LastEmittedValue;

            // Whether LastEmittedValue is a copy of this emitter's own making, and the offered payload it was made from.
            public bool OwnsLastEmitted;
            public object? LastEmittedCopyOf;

            // True for a channel that has never emitted yet, and re-armed by
            // NotifySubscribed / Reset. Checked before every other gate in
            // Decide, so it always wins.
            public bool ForceKeyframe = true;

            /*
             * The adaptive-compare state: how many consecutive structural
             * compares have come back CHANGED, and how many considerations are
             * left in the current run of skipped compares. See
             * HasChangedBeyondQuantum.
             */
            public int ChurnRun;
            public int CompareSkipsRemaining;

            public long Considered;
            public long Emitted;
        }

        /*
         * How the adaptive compare decides a value is not worth comparing.
         *
         * ChurnRunLength consecutive compares that all answered "changed" is
         * enough to conclude this value moves on essentially every tick, at
         * which point the compare is pure cost: the emit was always going to
         * happen. The next CompareSkipRun considerations then answer "changed"
         * without looking, and the one after that is a probe. A probe that
         * comes back unchanged clears the run and puts the value straight back
         * under full comparison, so a channel that churns during ascent and
         * goes quiet in orbit is picked up within CompareSkipRun considerations
         * rather than written off.
         *
         * The shortcut can only ever fail toward EMITTING a payload that had
         * not moved, which is exactly what the gate did before it existed. It
         * can never suppress one that had. The very instance last emitted is
         * never taken on trust: telling it apart costs nothing, so it counts as
         * unchanged and ends the run.
         */
        private const int ChurnRunLength = 4;
        private const int CompareSkipRun = 16;

        /// <summary>
        /// The shortest real time between two periodic keyframes on one channel,
        /// in seconds.
        ///
        /// <para>A keyframe's cadence is declared in UT because what it resyncs
        /// is the simulated world, and under warp more of that world happens per
        /// real second. But UT can outrun any consumer: at high warp every
        /// policy's interval is satisfied on every tick, and an unconditional
        /// resend per channel per tick is a flood no client reads. So the UT
        /// cadence is floored in real time. One second, because every declared
        /// <see cref="EmissionPolicy.KeyframeIntervalUt"/> is at least one UT
        /// second and at 1x a UT second is a real one, so the floor never binds
        /// at 1x and binds only when UT runs ahead of the clock on the
        /// wall.</para>
        ///
        /// <para>Published on <c>time.warp</c> as <c>keyframeFloorSec</c>: a
        /// client inferring staleness from keyframe cadence has to widen its
        /// expected gap to <c>floor × warpRate</c>, or every quiet channel reads
        /// stale for the moment after each warp step-up.</para>
        ///
        /// <para>Only the periodic keyframe is floored. The forced one a new
        /// subscriber or a timeline reset asks for is not, and a change still
        /// goes out on its own policy.</para>
        /// </summary>
        public const double KeyframeFloorRealSec = 1.0;

        private readonly Func<double> _nowRealSec;
        private readonly Func<string, EmissionPolicy> _policyFor;
        private readonly Func<string, bool>? _repeatIsDataFor;
        private readonly Func<string, bool>? _readingsPileUpFor;
        private readonly Dictionary<string, ChannelState> _channels = new Dictionary<string, ChannelState>();

        /// <summary>Every channel uses the same policy.</summary>
        public ChannelEmitter(EmissionPolicy uniformPolicy, Func<double>? nowRealSec = null)
            : this(_ => uniformPolicy, nowRealSec: nowRealSec)
        {
        }

        /// <summary>
        /// Per-channel policy, resolved lazily on first use of each channelId.
        /// </summary>
        /// <param name="repeatIsDataFor">
        /// Whether an identical value is itself news on this channel, so the
        /// change-gate must compare structured payloads by reference rather
        /// than by value. True for an event lane (<c>Delivery.ReliableOrdered</c>,
        /// whose contract is that every sample is delivered and none is
        /// coalesced away): a terminal downlink carrying the same line twice
        /// really did print it twice, and suppressing the repeat corrupts the
        /// screen. Null (the default) treats every channel as a state channel,
        /// where an unchanged value is by definition nothing the subscriber
        /// does not already hold. This class names no uplink; the engine reads
        /// the lane off each channel's own declaration and answers from that.
        /// </param>
        /// <param name="nowRealSec">
        /// Monotonic real time in seconds, for <see cref="KeyframeFloorRealSec"/>.
        /// Defaults to a stopwatch; a test passes its own to step real time
        /// independently of UT.
        /// </param>
        /// <param name="readingsPileUpFor">
        /// Whether so many of this channel's readings are kept at once that they must
        /// share what they have in common. While it answers true, what is sent is the
        /// emitter's own copy, holding the parts of the reading before that did not
        /// move, and the offered payload is neither kept nor edited. Asked only as a
        /// reading goes out. Null, or false, sends the offered payload itself.
        /// </param>
        public ChannelEmitter(
            Func<string, EmissionPolicy> policyFor,
            Func<string, bool>? repeatIsDataFor = null,
            Func<double>? nowRealSec = null,
            Func<string, bool>? readingsPileUpFor = null)
        {
            _readingsPileUpFor = readingsPileUpFor;
            _policyFor = policyFor;
            _repeatIsDataFor = repeatIsDataFor;
            _nowRealSec = nowRealSec ?? StopwatchSeconds();
        }

        private static Func<double> StopwatchSeconds()
        {
            var clock = System.Diagnostics.Stopwatch.StartNew();
            return () => clock.Elapsed.TotalSeconds;
        }

        public EmissionDecision Decide(string channelId, object? value, double ut)
        {
            var state = GetOrCreateState(channelId);
            state.Considered += 1;

            if (state.ForceKeyframe)
            {
                return EmitKeyframe(state, ToKeep(channelId, state, value), ut, _nowRealSec());
            }

            var policy = _policyFor(channelId);

            // Keyframe cadence is the correctness baseline -- it must fire on
            // its own schedule regardless of MinSampleIntervalUt, so it is
            // evaluated BEFORE that gate. Inverted, a MinSampleIntervalUt >=
            // KeyframeIntervalUt would silently starve every due keyframe. The
            // min-sample gate below throttles only the CHANGE path.
            var nowReal = _nowRealSec();
            var keyframeDue = !state.LastKeyframeUt.HasValue
                || (ut - state.LastKeyframeUt.Value >= policy.KeyframeIntervalUt
                    && (!state.LastKeyframeRealSec.HasValue
                        || nowReal - state.LastKeyframeRealSec.Value >= KeyframeFloorRealSec));
            if (keyframeDue)
            {
                return EmitKeyframe(state, ToKeep(channelId, state, value), ut, nowReal);
            }

            if (state.LastSampledUt.HasValue && ut - state.LastSampledUt.Value < policy.MinSampleIntervalUt)
            {
                return EmissionDecision.Skip(ut);
            }
            state.LastSampledUt = ut;

            var repeatIsData = _repeatIsDataFor != null && _repeatIsDataFor(channelId);
            if (!HasChangedBeyondQuantum(state, value, policy.Quantum, repeatIsData))
            {
                return EmissionDecision.Skip(ut);
            }

            if (state.LastEmittedUt.HasValue && ut - state.LastEmittedUt.Value < policy.MaxRateIntervalUt)
            {
                return EmissionDecision.Skip(ut);
            }

            return EmitChange(state, ToKeep(channelId, state, value), ut);
        }

        /// <summary>
        /// Drops what <paramref name="channelId"/> last emitted, so its next
        /// <see cref="Decide"/> is an unconditional keyframe even when the value
        /// equals the old one. For a host that has published to the channel
        /// outside the emitter, which then no longer holds what subscribers last saw.
        /// </summary>
        public void Rebaseline(string channelId)
        {
            GetOrCreateState(channelId).ForceKeyframe = true;
        }

        /// <summary>
        /// Call when <see cref="SubscriptionRegistry.Subscribe"/> reports a
        /// genuine 0 -&gt; 1 transition for <paramref name="channelId"/>, the
        /// newly-joined subscriber gets an immediate unconditional keyframe
        /// on the next <see cref="Decide"/> call, rather than waiting out
        /// whatever fraction of <see cref="EmissionPolicy.KeyframeIntervalUt"/>
        /// remains. Cheap/idempotent to call on a channel that hasn't been
        /// seen by <see cref="Decide"/> yet: it's already force-keyframed by
        /// default.
        /// </summary>
        /// <summary>Forgets <paramref name="channelId"/>'s emission state, for a channel that will not be published again.</summary>
        public void Forget(string channelId) => _channels.Remove(channelId);

        public void NotifySubscribed(string channelId)
        {
            GetOrCreateState(channelId).ForceKeyframe = true;
        }

        /// <summary>
        /// Timeline-reset, mirroring <see cref="IClock.Reset"/> /
        /// <see cref="Courier.ResetTimeline"/>: call this from the same
        /// quickload call site (a backward UT tick) so every channel
        /// re-baselines with an unconditional keyframe on its next
        /// <see cref="Decide"/> call instead of staying gated by
        /// pre-quickload cadence/deadband state that no longer describes the
        /// current timeline.
        ///
        /// <paramref name="ut"/> is accepted purely for call-site symmetry
        /// with those two methods: <see cref="ChannelEmitter"/> has no UT of
        /// its own beyond what each Decide is handed, so there
        /// is nothing here to stamp it against; the effect is entirely
        /// "the next Decide, at whatever ut it's called with, is a keyframe".
        /// </summary>
        public void Reset(double ut)
        {
            _ = ut; // intentionally unused -- see doc comment above.
            foreach (var state in _channels.Values)
            {
                state.ForceKeyframe = true;
                /*
                 * "This value changes every tick" is an observation about the
                 * abandoned timeline, so it is dropped with the rest of the
                 * pre-quickload state. NotifySubscribed deliberately does not
                 * do this: a subscriber joining says nothing about how fast the
                 * value moves, and clearing there would make a busy channel
                 * re-earn its skip run on every join.
                 */
                state.ChurnRun = 0;
                state.CompareSkipsRemaining = 0;
            }
        }

        /// <summary>
        /// Per-channel emission-rate visibility: see <see cref="EmissionCounters"/>.
        /// A channel this emitter has never been asked about reads zero for
        /// both, which is the same answer it would give for a channel that was
        /// registered and never considered, and deliberately so: the caller is
        /// asking how many times Decide ran, and for both of those it is none.
        ///
        /// <para>Unlike every other method here this one does not create
        /// per-channel state, because the whole-roster reader
        /// (<c>ChannelEngine.ChannelsTopic</c>) asks about every declared
        /// channel on a cadence, and a read that materialised an entry per
        /// unconsidered channel would grow this dictionary as a side effect of
        /// being observed.</para>
        /// </summary>
        public EmissionCounters CountersFor(string channelId)
        {
            return _channels.TryGetValue(channelId, out var state)
                ? new EmissionCounters(state.Considered, state.Emitted)
                : default;
        }

        private ChannelState GetOrCreateState(string channelId)
        {
            if (!_channels.TryGetValue(channelId, out var state))
            {
                state = new ChannelState();
                _channels[channelId] = state;
            }
            return state;
        }

        /// <summary>
        /// What goes out for <paramref name="value"/>: the payload itself, or, while
        /// this channel's readings pile up, a copy sharing what did not move with the
        /// reading before. The first such copy is whole, because the reading before it
        /// still belongs to its producer.
        /// </summary>
        private object? ToKeep(string channelId, ChannelState state, object? value)
        {
            if (_readingsPileUpFor == null
                || (_repeatIsDataFor != null && _repeatIsDataFor(channelId))
                || !_readingsPileUpFor(channelId))
            {
                state.OwnsLastEmitted = false;
                state.LastEmittedCopyOf = null;
                return value;
            }
            var kept = StructuralSharing.Keep(state.OwnsLastEmitted ? state.LastEmittedValue : null, value);
            state.OwnsLastEmitted = true;
            state.LastEmittedCopyOf = value;
            return kept;
        }

        private static EmissionDecision EmitKeyframe(ChannelState state, object? value, double ut, double nowRealSec)
        {
            state.ForceKeyframe = false;
            state.LastSampledUt = ut;
            state.LastKeyframeUt = ut;
            state.LastKeyframeRealSec = nowRealSec;
            state.LastEmittedUt = ut;
            state.LastEmittedValue = value;
            state.Emitted += 1;
            return EmissionDecision.Emit(EmissionReason.Keyframe, ut, value);
        }

        private static EmissionDecision EmitChange(ChannelState state, object? value, double ut)
        {
            state.LastEmittedUt = ut;
            state.LastEmittedValue = value;
            state.Emitted += 1;
            return EmissionDecision.Emit(EmissionReason.Change, ut, value);
        }

        /// <summary>
        /// Numeric values (double/float/int/long/short/sbyte/byte/uint/ulong/
        /// decimal: boxed, same
        /// as every other heterogeneous channel-value path in this project;
        /// see <c>StreamData&lt;object?&gt;</c> in Courier.cs) compare via the
        /// resolved <see cref="EmissionQuantum"/> deadband. Anything else
        /// (bool, string, or a structured payload) is the
        /// "discrete/structured: emit on not-equal" half of the deadband spec,
        /// answered by <see cref="StructuralEquality"/> so that a payload tree
        /// rebuilt from scratch each call compares by value. Before that, this
        /// was <c>Equals</c>, which for the <c>Dictionary&lt;string, object?&gt;</c>
        /// every mapper returns is reference equality, so the gate answered
        /// "changed" for every structured payload it ever saw.
        ///
        /// <para><paramref name="repeatIsData"/> puts one channel back on
        /// reference comparison: see the constructor's <c>repeatIsDataFor</c>
        /// parameter.</para>
        ///
        /// <para>The structural compare is adaptive, decided live per value
        /// rather than configured per channel: a value observed to change on
        /// essentially every consideration stops being compared, because there
        /// the compare buys nothing and the emit was always going to happen. A
        /// periodic probe puts it back under comparison the moment it goes
        /// quiet. See <see cref="ChurnRunLength"/> / <see cref="CompareSkipRun"/>.
        /// Numbers never take that path: their deadband compare is an unbox and
        /// a subtraction and cannot cost more than it saves.</para>
        ///
        /// <para>Deliberately does not box into a
        /// <c>Dictionary&lt;string, object&gt;</c> or similar bag anywhere in
        /// this hot path, and <see cref="StructuralEquality"/> keeps typed fast
        /// paths for the same reason; the only per-call allocation is the
        /// boxing already inherent in the caller's own <c>object?</c> value.</para>
        /// </summary>
        private static bool HasChangedBeyondQuantum(ChannelState state, object? value, EmissionQuantum quantum, bool repeatIsData)
        {
            var lastEmitted = state.LastEmittedValue;
            if (value != null && ReferenceEquals(value, state.LastEmittedCopyOf))
            {
                // The payload the last copy was made from: the same instance, as if it had gone out itself.
                value = lastEmitted;
            }

            if (TryToDouble(lastEmitted, out var lastNum) && TryToDouble(value, out var num))
            {
                return Math.Abs(num - lastNum) > quantum.Resolve();
            }

            if (repeatIsData)
            {
                return !Equals(lastEmitted, value);
            }

            if (state.CompareSkipsRemaining > 0 && !ReferenceEquals(lastEmitted, value))
            {
                state.CompareSkipsRemaining -= 1;
                return true;
            }

            if (StructuralEquality.Equal(lastEmitted, value))
            {
                // The value is holding still, so it is worth comparing: put it
                // back under full comparison however long it churned before.
                state.ChurnRun = 0;
                state.CompareSkipsRemaining = 0;
                return false;
            }

            /*
             * ChurnRun is deliberately NOT cleared when the skip run is armed.
             * It stays at the threshold, so once a value has proved itself fast
             * every probe that confirms it re-arms immediately and the steady
             * state is one compare per CompareSkipRun + 1 considerations,
             * rather than paying ChurnRunLength compares to re-earn the skip.
             */
            if (state.ChurnRun < ChurnRunLength)
            {
                state.ChurnRun += 1;
            }
            if (state.ChurnRun >= ChurnRunLength)
            {
                state.CompareSkipsRemaining = CompareSkipRun;
            }
            return true;
        }

        private static bool TryToDouble(object? value, out double result)
        {
            switch (value)
            {
                case double d:
                    result = d;
                    return true;
                case float f:
                    result = f;
                    return true;
                case int i:
                    result = i;
                    return true;
                case long l:
                    result = l;
                    return true;
                case short s:
                    result = s;
                    return true;
                case sbyte sb:
                    result = sb;
                    return true;
                case byte b:
                    result = b;
                    return true;
                case uint ui:
                    result = ui;
                    return true;
                case ulong ul:
                    result = ul;
                    return true;
                case decimal m:
                    result = (double)m;
                    return true;
                default:
                    result = 0;
                    return false;
            }
        }
    }
}
