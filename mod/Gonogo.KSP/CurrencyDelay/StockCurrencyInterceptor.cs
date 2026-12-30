using System;
using System.Collections.Generic;
using KSP.UI.Screens;
using UnityEngine;

namespace Gonogo.KSP.CurrencyDelay
{
    // This file references Vessel/ProtoVessel/TransactionReasons/
    // CurrencyModifierQuery/GameEvents types that only resolve against the
    // real KSP/Unity reference DLLs, so a worktree without KspManaged
    // configured cannot compile it standalone; it builds as part of
    // Gonogo.KSP.csproj wherever those DLLs are available, same as
    // KscLightTime.cs. Every decision this glue makes (which reasons delay,
    // what a neutralised change turns into as a pending credit, which
    // vessel a recovery/lab transmission/crew-killing destruction
    // attributes to) is decompile-confirmed and delegated to
    // StockCurrencyDecision.cs and StockCurrencyStateMachine.cs, neither of
    // which has such a dependency, so both are unit-tested unconditionally.

    /// <summary>
    /// Subscribes to the stock KSP currency events, neutralises any change
    /// attributable to a vessel away from KSC, and enqueues it into a
    /// <see cref="PendingCreditLedger"/> to reveal at that vessel's KSC
    /// signal delay. Live-confirmed origin data (currency-delay-feasibility.md
    /// + its followups doc): <c>OnScienceRecieved</c> carries the
    /// transmitting/recovered vessel for ordinary science, stock lab
    /// transmission credits with no <c>OnScienceRecieved</c> at all but is
    /// attributable via <c>OnTriggeredDataTransmission</c>'s lab vessel, and
    /// vessel-recovery funds/science/reputation are attributable via
    /// <c>onVesselRecoveryProcessing</c>'s ProtoVessel. The crew-death
    /// reputation penalty (<c>TransactionReasons.VesselLoss</c>) carries no
    /// vessel of its own on either <c>Reputation.OnCrewKilled</c> or the
    /// <c>onCrewKilled</c> EventReport it reacts to (decompile-confirmed:
    /// <c>ProtoCrewMember.Die()</c> fires it with a null origin) - it is
    /// attributed instead by correlating with <c>onVesselWillDestroy</c>,
    /// which always fires at the start of the dying vessel's <c>Die()</c>
    /// call with the vessel still fully intact, or, for a kerbal who dies on a
    /// craft that survives, with <c>onKerbalStatusChange</c> to Dead and the
    /// craft the kerbal was last seen aboard. Any other reputation loss charged
    /// at the instant of that death, whatever its reason, is attributed the
    /// same way. Everything else reveals instantly - see
    /// <see cref="StockCurrencyDecision"/>.
    ///
    /// All shadow-balance tracking, deferred-science/deferred-reputation
    /// bookkeeping, and recovery/lab/death vessel correlation lives in
    /// <see cref="StockCurrencyStateMachine"/>; this class is thin glue that
    /// reads event primitives, calls into that state machine, and applies
    /// whatever decision comes back via the live SetX/AddX calls and
    /// <see cref="KscLightTime"/>/<see cref="PendingCreditLedger"/>.
    ///
    /// <para><b>Base amount.</b> <c>GameEvents.Modifiers.OnCurrencyModifierQuery</c>
    /// fires inside every <c>AddFunds</c>/<c>AddScience</c>/<c>AddReputation</c>
    /// call, synchronously and immediately before the matching
    /// <c>On*Changed</c>, carrying the pre-clamp base input for whichever one
    /// currency that call touches. This is the base <see cref="StockCurrencyDecision.BuildCredit"/>
    /// stores; the query is consumed by reason match in the following
    /// <c>On*Changed</c>, held per currency by <see cref="CurrencyQueryBases"/>
    /// because the mutator also fires <c>OnCurrencyModified</c> in between and a
    /// subscriber to that can run a query of its own.
    /// <c>OnScienceRecieved</c> is used as the base instead
    /// for ordinary transmission/recovery science, since it carries the
    /// exact credited value directly alongside the vessel, with no need to
    /// correlate a separate query.</para>
    ///
    /// <para><b>Neutralise.</b> <c>SetFunds</c>/<c>SetScience</c>/<c>SetReputation</c>
    /// (decompile-confirmed: each just clamps and fires its matching
    /// <c>On*Changed</c> directly) never trigger <c>OnCurrencyModifierQuery</c>,
    /// so restoring the shadowed pre-change value is exact and cannot
    /// re-trigger a second clamp/normalisation pass. The shared
    /// <see cref="CurrencyDelayGuard"/> below stops that restoring write from
    /// being reprocessed as a new change; <see cref="OnCurrencyModifierQuery"/>
    /// also skips under it, defensively, in case a future stock build changes
    /// that. The same guard instance is passed to <c>RevealApplier</c> so its
    /// reveal-time AddFunds/AddScience/AddReputation calls are recognised
    /// here too - without that sharing, a reveal would look like a brand-new
    /// remote-origin change and get neutralised right back into the ledger.</para>
    /// </summary>
    public sealed class StockCurrencyInterceptor
    {
        private readonly PendingCreditLedger _ledger;
        private readonly VesselScienceAggregator _scienceAggregator;
        private readonly CurrencyDelayGuard _guard;
        private readonly StockCurrencyStateMachine _state = new StockCurrencyStateMachine();

        private bool _subscribed;

        // What each OnCurrencyModifierQuery says a change was asked for, held
        // per currency until the On*Changed it precedes claims it. Something
        // DOES interleave between the two, so which query is evidence about
        // which currency is a rule of its own - see CurrencyQueryBases.
        private readonly CurrencyQueryBases _queryBases = new CurrencyQueryBases();

        // Recovery ProtoVessels for vessel ids the state machine has pushed, so a
        // decision naming a vesselId string can still tell a recovered craft from
        // one that is still out there - a routing question this does not answer
        // and does not need to (see ResolveScienceAway). Populated in lockstep
        // with every recovery push; never pruned (recoveries are infrequent
        // enough per session that unbounded growth here isn't a practical
        // concern).
        //
        // There is no live-Vessel twin of this. Caching one for the single entry
        // point that has a live handle would let the other two go unmeasured:
        // the delay comes off the roster by id, so a handle cached here would
        // be a second answer to a question with one.
        private readonly Dictionary<string, ProtoVessel> _recoveryVesselsById = new Dictionary<string, ProtoVessel>();

        // Light-time captured AT PUSH TIME (onVesselWillDestroy, while the
        // vessel is still fully intact), keyed by vessel id - unlike the
        // dictionaries above, a destroyed vessel's own object degrades over
        // the rest of its Die() call (components torn down, possibly the
        // GameObject destroyed), so it cannot be resolved lazily at claim
        // time the way a recovery ProtoVessel or a still-loaded lab vessel
        // can. Never pruned, same reasoning as the dictionary above.
        private readonly Dictionary<string, KscDelay> _deathLightTimesById = new Dictionary<string, KscDelay>();

        /// <summary>
        /// The craft each kerbal was last seen aboard, by name. A death that
        /// leaves the craft standing is announced only after the kerbal has been
        /// taken off it (a life support mod removes the kerbal, then marks it dead), so
        /// the craft has to be known from before.
        /// </summary>
        private readonly Dictionary<string, Vessel> _craftOfKerbal = new Dictionary<string, Vessel>(StringComparer.Ordinal);

        /// <summary>Every craft whose destruction has begun: its crew's deaths are its destruction's, read while the craft was whole.</summary>
        private readonly HashSet<string> _destroyedIds = new HashSet<string>(StringComparer.Ordinal);

        private float _crewNotedAt = float.NegativeInfinity;

        /// <summary>How often, in real seconds, <see cref="NoteCrewAboard"/> reads every craft's crew again.</summary>
        private const float CrewNoteIntervalSeconds = 1f;

        public StockCurrencyInterceptor(PendingCreditLedger ledger, VesselScienceAggregator scienceAggregator, CurrencyDelayGuard guard)
        {
            _ledger = ledger ?? throw new ArgumentNullException(nameof(ledger));
            _scienceAggregator = scienceAggregator ?? throw new ArgumentNullException(nameof(scienceAggregator));
            _guard = guard ?? throw new ArgumentNullException(nameof(guard));
        }

        public void Subscribe()
        {
            if (_subscribed)
            {
                return;
            }
            _subscribed = true;

            SeedShadowFromLiveBalances();

            GameEvents.OnScienceRecieved.Add(OnScienceReceived);
            GameEvents.onVesselRecoveryProcessing.Add(OnVesselRecoveryProcessing);
            GameEvents.OnTriggeredDataTransmission.Add(OnTriggeredDataTransmission);
            GameEvents.onVesselWillDestroy.Add(OnVesselWillDestroy);
            GameEvents.onKerbalStatusChange.Add(OnKerbalStatusChange);
            GameEvents.Modifiers.OnCurrencyModifierQuery.Add(OnCurrencyModifierQuery);
            GameEvents.OnFundsChanged.Add(OnFundsChanged);
            GameEvents.OnScienceChanged.Add(OnScienceChanged);
            GameEvents.OnReputationChanged.Add(OnReputationChanged);
        }

        public void Unsubscribe()
        {
            if (!_subscribed)
            {
                return;
            }
            _subscribed = false;

            GameEvents.OnScienceRecieved.Remove(OnScienceReceived);
            GameEvents.onVesselRecoveryProcessing.Remove(OnVesselRecoveryProcessing);
            GameEvents.OnTriggeredDataTransmission.Remove(OnTriggeredDataTransmission);
            GameEvents.onVesselWillDestroy.Remove(OnVesselWillDestroy);
            GameEvents.onKerbalStatusChange.Remove(OnKerbalStatusChange);
            GameEvents.Modifiers.OnCurrencyModifierQuery.Remove(OnCurrencyModifierQuery);
            GameEvents.OnFundsChanged.Remove(OnFundsChanged);
            GameEvents.OnScienceChanged.Remove(OnScienceChanged);
            GameEvents.OnReputationChanged.Remove(OnReputationChanged);
        }

        /// <summary>
        /// Per-frame pump for the state machine's deferred science and reputation
        /// changes, driven by the owning scenario's tick. A change that defers
        /// waiting for a vessel event that never fires is followed by nothing at
        /// all, so the passage of time is the only thing left to settle it, and
        /// until it settles the shadow sits behind the live balance while every
        /// neutralise aims at it.
        ///
        /// <para>The tick, rather than the change handlers this used to hang off,
        /// because settling resyncs a shadow to a live total and inside an
        /// <c>On*Changed</c> that total has already moved to the change being
        /// classified. Handed the post-change total, the very change that triggered
        /// the settle then resolves away against a neutralise target the balance
        /// already holds: nothing is clawed back, a credit is enqueued anyway, and
        /// the reveal pays it twice.</para>
        /// </summary>
        public void SettleStaleDefers(double nowUt)
        {
            _state.SettleStaleDefers(
                nowUt,
                ResearchAndDevelopment.Instance != null ? ResearchAndDevelopment.Instance.Science : _state.ShadowScience,
                Reputation.Instance != null ? Reputation.Instance.reputation : _state.ShadowReputation);
        }

        private void SeedShadowFromLiveBalances()
        {
            _state.SeedShadow(
                Funding.Instance != null ? Funding.Instance.Funds : 0.0,
                ResearchAndDevelopment.Instance != null ? ResearchAndDevelopment.Instance.Science : 0f,
                Reputation.Instance != null ? Reputation.Instance.reputation : 0f);
        }

        private void OnCurrencyModifierQuery(CurrencyModifierQuery query)
        {
            if (_guard.Active || query == null)
            {
                return;
            }
            var ut = Planetarium.GetUniversalTime();
            var scienceAsked = query.GetInput(Currency.Science);
            _queryBases.Capture(
                ToStockReason(query.reason),
                query.GetInput(Currency.Funds),
                scienceAsked,
                query.GetInput(Currency.Reputation),
                ut);

            // The last moment before anything can have DERIVED a currency of its
            // own from this change. RP-1 prices its confidence award off the very
            // next event (OnCurrencyModified, which PatchRnD.Prefix_AddScience fires
            // between this query and the OnScienceChanged we neutralise on), and a
            // neutralise is a SetScience, which fires no query at all - so by the
            // time we know the change is delayed, the derived currency has moved and
            // there is no pre-derivation reading left to take.
            //
            // Only for a POSITIVE ask, which is what keeps an interleaved query from
            // overwriting the reading: RP-1's own confidence pricing runs a second
            // query, same reason and zero science, from inside the handler that banks
            // the award. That interleaving already erased a science base once (see
            // CurrencyQueryBases), and a reading taken on it would be a post-award one
            // that made the withhold a silent no-op.
            //
            // All three currencies, not only the one a leak was measured on. Which
            // quantity a given mod derives from which currency is the mod's business,
            // and the arm is told the primary currency so it can ignore the ones it
            // does not care about. RP-1's own arm answers only to science.
            ObserveIfAsked(Sitrep.Contract.DerivedCurrencyCapability.Funds, query.GetInput(Currency.Funds), ut);
            ObserveIfAsked(Sitrep.Contract.DerivedCurrencyCapability.Science, scienceAsked, ut);
            ObserveIfAsked(Sitrep.Contract.DerivedCurrencyCapability.Reputation, query.GetInput(Currency.Reputation), ut);
        }

        private static void ObserveIfAsked(string primaryCurrency, double asked, double ut)
        {
            if (asked > 0.0)
            {
                DerivedCurrencyWithholding.ObserveBeforeDerivation(primaryCurrency, ut);
            }
        }

        /// <summary>Reads and clears the query-captured base for the given reason+currency, falling back to a shadow diff when no fresh query said anything about it.</summary>
        private double ConsumeQueryBase(TransactionReasons reason, CurrencyKind currency, double ut, double fallback) =>
            _queryBases.Consume(ToStockReason(reason), currency, ut, fallback);

        private void OnVesselRecoveryProcessing(ProtoVessel pv, MissionRecoveryDialog dialog, float recoveryScore)
        {
            if (pv == null)
            {
                return;
            }

            var vesselId = pv.vesselID.ToString();
            _recoveryVesselsById[vesselId] = pv;
            _state.PushRecoveryVessel(vesselId, Planetarium.GetUniversalTime());
        }

        /// <summary>Stock lab science: subjectID "sciencelab@..." with no matching OnScienceRecieved. Either claims a science change OnScienceChanged already deferred, or stashes the lab vessel for OnScienceChanged to claim when it runs.</summary>
        private void OnTriggeredDataTransmission(ScienceData data, Vessel origin, bool xmitAborted)
        {
            if (xmitAborted || origin == null || data?.subjectID == null
                || !data.subjectID.StartsWith("sciencelab@", StringComparison.Ordinal))
            {
                return;
            }

            var vesselId = origin.id.ToString();
            var ut = Planetarium.GetUniversalTime();
            var decision = _state.PushLabVessel(vesselId, ut);
            if (decision.Outcome == ScienceChangeOutcome.Away)
            {
                ResolveScienceAway(decision.OriginVesselId, decision.BaseAmount, ut, decision.ShadowToRestore);
            }
        }

        /// <summary>
        /// Crew-death reputation attribution: <c>onVesselWillDestroy</c> fires at the very start of
        /// <c>Vessel.Die()</c>, while the vessel is still fully intact, so this is the last moment
        /// its position is reliable - captured here into <see cref="_deathLightTimesById"/> rather
        /// than resolved lazily, since the rest of Die() tears the vessel down (component
        /// destruction, possibly the GameObject itself) before any crew-kill reputation change this
        /// correlates with is guaranteed to have fired. Pushing into the state machine may
        /// immediately resolve one or more already-deferred VesselLoss changes (a loaded vessel's
        /// crew is killed before Die() runs, so their reputation changes arrive first) or simply
        /// stash for OnReputationChanged to claim as they arrive (an unloaded vessel's crew dies
        /// after this fires, inside the rest of Die()).
        /// </summary>
        private void OnVesselWillDestroy(Vessel vessel)
        {
            if (vessel == null)
            {
                return;
            }

            try
            {
                var vesselId = vessel.id.ToString();
                _destroyedIds.Add(vesselId);
                var delay = KscLightTime.ForVessel(vessel, CommsCoreUplink.SignalDelayConfig);
                _deathLightTimesById[vesselId] = delay;
                CraftDeaths.NoteDestroyed(vesselId, delay, IsCraft(vessel.vesselType));

                var ut = Planetarium.GetUniversalTime();
                foreach (var decision in _state.PushDeathVessel(vesselId, ut))
                {
                    ResolveReputationAway(decision, ut);
                }
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("currency", "StockCurrencyInterceptor.OnVesselWillDestroy failed: " + ex.Message);
            }
        }

        /// <summary>Ordinary experiment transmission and recovered (non-lab) science both fire this with the exact credited value and the source vessel - self-contained, no correlation needed.</summary>
        private void OnScienceReceived(float amount, ScienceSubject subject, ProtoVessel source, bool reverseEngineered)
        {
            if (_guard.Active)
            {
                return;
            }

            try
            {
                var currentLiveScience = ResearchAndDevelopment.Instance != null ? ResearchAndDevelopment.Instance.Science : _state.ShadowScience;
                var vesselId = source != null ? source.vesselID.ToString() : "";
                var ut = Planetarium.GetUniversalTime();

                var decision = _state.OnScienceReceived(amount, source != null, reverseEngineered, vesselId, ut, currentLiveScience);
                if (decision.Outcome == ScienceChangeOutcome.Away)
                {
                    ResolveScienceAway(decision.OriginVesselId, decision.BaseAmount, ut, decision.ShadowToRestore, protoOrigin: source);
                }
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("currency", "StockCurrencyInterceptor.OnScienceReceived failed: " + ex.Message);
            }
        }

        private void OnScienceChanged(float newTotal, TransactionReasons reason)
        {
            if (_guard.Active)
            {
                // Our own write: either the neutralise SetScience(shadow) (a no-op resync) or
                // RevealApplier's AddScience(base) (a genuine advance) - either way the shadow
                // must track the observed new total, or a later neutralise restores to the
                // stale pre-reveal value and erases whatever this write just landed.
                _state.SyncShadowScience(newTotal);
                return;
            }

            try
            {
                var ut = Planetarium.GetUniversalTime();
                var baseAmount = ConsumeQueryBase(reason, CurrencyKind.Science, ut, fallback: newTotal - _state.ShadowScience);
                _state.ProgressionCraftId = ActiveVesselScope.NewsId;
                var decision = _state.OnScienceChanged(ToStockReason(reason), newTotal, baseAmount, ut);

                if (decision.Outcome == ScienceChangeOutcome.Away)
                {
                    var protoOrigin = _recoveryVesselsById.TryGetValue(decision.OriginVesselId, out var pv) ? pv : null;
                    ResolveScienceAway(decision.OriginVesselId, decision.BaseAmount, ut, decision.ShadowToRestore, protoOrigin: protoOrigin);
                }
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("currency", "StockCurrencyInterceptor.OnScienceChanged failed: " + ex.Message);
            }
        }

        /// <summary>Neutralises the live science balance back to the given shadow value and, via the aggregator, enqueues a pending credit once its window flushes. Called once per away science increment regardless of whether this call happens to flush a chunk.</summary>
        private void ResolveScienceAway(string vesselId, double baseAmount, double ut, double shadowToRestore, ProtoVessel? protoOrigin = null)
        {
            if (string.IsNullOrEmpty(vesselId))
            {
                return;
            }

            if (baseAmount == 0.0)
            {
                // A change that resolved AWAY, named its vessel, and then moved
                // nothing. Nothing below would run, and every figure the delay
                // probe reads would say the subsystem was never involved - which
                // is exactly how a base erased by an interleaved modifier query
                // stayed invisible. Say so instead.
                GonogoLog.Warn("currency", "StockCurrencyInterceptor: an away science change attributed to "
                    + vesselId + " carried a zero base, so nothing was neutralised or credited");
                return;
            }

            var config = CommsCoreUplink.SignalDelayConfig;
            // The origin is resolved from its ID against the live roster, never
            // from whatever handle the call site happened to be holding. Only one
            // of the three entry points here ever had a live vessel to hand in;
            // the rest carry a ProtoVessel or nothing, and a ProtoVessel has no
            // CommNet connection to read. Measuring only what was handed in meant
            // answering the other two from an unroutable literal, which held a
            // craft in a stable orbit with a working link for the whole silence
            // deadline instead of its light-time - while its live counterpart sat
            // in the roster the entire time.
            //
            // One path, not a handed-in fast path plus a lookup behind it. Two
            // ways to answer this is how the arm and the per-increment sink came
            // to disagree in the first place.
            //
            // Recovery is the exception, and it is not a routing question at
            // all: Vessel.IsRecoverable is LandedOrSplashed && isHomeWorld, so a
            // recovered craft is in KSC's hands and its science is not in flight
            // from anywhere. The funds and reputation arms of this same event
            // already treat it that way; leaving science out meant one recovery
            // settled three currencies on two different clocks, with the science
            // arriving a Kerbin day after the craft was on the pad.
            var recovered = protoOrigin != null
                && _recoveryVesselsById.ContainsKey(vesselId ?? string.Empty);
            // The same seconds a change to the ledger then takes to reach this vessel
            // (KscLightTime.SecondsToHome), so the round trip is one number twice.
            var lightTime = recovered
                ? KscDelayPolicy.DelaySeconds(KscDelay.Instant, config)
                : KscLightTime.ScienceSecondsToHome(vesselId, config);

            NeutraliseScience(shadowToRestore);

            // The science is withheld, so anything another mod derived from it in
            // the last two events has to go back too, or the operator reads the
            // arrival off the derived currency instead.
            //
            // Nothing is enqueued for the reveal. The reveal re-applies the science
            // through AddScience, which fires the same events the earn did, so each
            // arm's mod derives again by itself - once, and priced against the career
            // the operator actually has when the news lands.
            DerivedCurrencyWithholding.WithholdDerived(
                Sitrep.Contract.DerivedCurrencyCapability.Science, baseAmount, ut);

            var chunk = _scienceAggregator.Accept(
                vesselId, baseAmount, ut, lightTime);
            if (!chunk.HasValue)
            {
                return;
            }

            // The aggregator already resolved its own reveal-UT (the
            // light-time of the increment that closed its window), so it is
            // passed straight through as nowUt with a zero light-time rather
            // than re-deriving it here.
            var credit = StockCurrencyDecision.BuildCredit(
                CurrencyKind.Science, chunk.Value.Amount, shadowToRestore, vesselId,
                // Already-resolved reveal UT: the aggregator applied the
                // increment's own delay when it closed its window.
                KscDelay.Instant, nowUt: chunk.Value.RevealUt, config: CommsCoreUplink.SignalDelayConfig,
                heldSinceUt: chunk.Value.HeldSinceUt);

            EnqueueCredit(credit);
        }

        private void NeutraliseScience(double shadowValue)
        {
            _guard.RunGuarded(() => ResearchAndDevelopment.Instance?.SetScience((float)shadowValue, TransactionReasons.None));
        }

        private void OnFundsChanged(double newTotal, TransactionReasons reason)
        {
            if (_guard.Active)
            {
                // Same reasoning as OnScienceChanged above: track our own write's new total
                // instead of leaving the shadow stale after a reveal.
                _state.SyncShadowFunds(newTotal);
                return;
            }

            try
            {
                var ut = Planetarium.GetUniversalTime();
                var baseAmount = ConsumeQueryBase(reason, CurrencyKind.Funds, ut, fallback: newTotal - _state.ShadowFunds);
                _state.ProgressionCraftId = ActiveVesselScope.NewsId;
                var decision = _state.OnFundsChanged(ToStockReason(reason), newTotal, baseAmount, ut);

                if (!decision.IsAway)
                {
                    return;
                }
                var recovered = _recoveryVesselsById.ContainsKey(decision.OriginVesselId);

                _guard.RunGuarded(() => Funding.Instance?.SetFunds(decision.ShadowToRestore, TransactionReasons.None));

                // Same rule as the science arm: the funds are withheld, so anything
                // another mod derived from them goes back too. No installed mod is
                // known to derive from funds today (RP-1 prices its confidence award
                // off the science input alone), which is exactly why this is here: a
                // seam wired on one currency only is a fix for one instance, and the
                // next mod would be a second investigation.
                DerivedCurrencyWithholding.WithholdDerived(
                    Sitrep.Contract.DerivedCurrencyCapability.Funds, decision.BaseAmount, ut);

                // Recovery is INSTANT, not unroutable and not distance-timed.
                // Vessel.IsRecoverable is LandedOrSplashed &&
                // mainBody.isHomeWorld (decompile-confirmed), so a recovered
                // craft is physically in KSC's hands: its funds are not in
                // flight from anywhere and there is nothing to wait for. It
                // only ever looked like a distance problem because the deleted
                // straight-line fallback answered it with one.
                //
                // The consensus goes further and takes VesselRecovery out of
                // AwayReasons altogether, which also deletes the recovery
                // correlation. That is a separate cut: it lands against a
                // 615-line test file built on the current classification, and
                // rushing it would trade a real behaviour fix for a pile of
                // hastily-rewritten assertions.
                // A world first is news from the craft flown when it was made, and waits for that craft's route home.
                var delay = recovered
                    ? KscDelay.Instant
                    : KscLightTime.ForVesselId(decision.OriginVesselId, CommsCoreUplink.SignalDelayConfig);
                var credit = StockCurrencyDecision.BuildCredit(
                    CurrencyKind.Funds, decision.BaseAmount, decision.ShadowToRestore, decision.OriginVesselId,
                    delay, ut, CommsCoreUplink.SignalDelayConfig);
                EnqueueCredit(credit);
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("currency", "StockCurrencyInterceptor.OnFundsChanged failed: " + ex.Message);
            }
        }

        private void OnReputationChanged(float newTotal, TransactionReasons reason)
        {
            if (_guard.Active)
            {
                // Same reasoning as OnScienceChanged above: track our own write's new total
                // instead of leaving the shadow stale after a reveal. This also re-captures
                // reputation curve-normalisation for free, since newTotal is the post-clamp
                // stock value, not the base amount the reveal replayed.
                _state.SyncShadowReputation(newTotal);
                return;
            }

            try
            {
                var ut = Planetarium.GetUniversalTime();
                var baseAmount = ConsumeQueryBase(reason, CurrencyKind.Reputation, ut, fallback: newTotal - _state.ShadowReputation);

                // VesselLoss (the crew-death reputation penalty) resolves
                // AWAY when OnVesselWillDestroy already claimed/pushed a
                // death vessel for it (see StockCurrencyStateMachine); the
                // vessel to resolve light-time against comes from
                // _deathLightTimesById below rather than a recovery
                // ProtoVessel.
                _state.ProgressionCraftId = ActiveVesselScope.NewsId;
                var stockReason = ToStockReason(reason);
                var decision = _state.OnReputationChanged(stockReason, newTotal, baseAmount, ut);
                ResolveReputationAway(decision, ut, worldFirst: stockReason == StockTransactionReason.Progression);
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("currency", "StockCurrencyInterceptor.OnReputationChanged failed: " + ex.Message);
            }
        }

        /// <summary>
        /// Reads which craft every kerbal is aboard, at most once each
        /// <see cref="CrewNoteIntervalSeconds"/>. Called from the books' tick.
        /// </summary>
        internal void NoteCrewAboard()
        {
            // The editor flies nothing and may hold no FlightGlobals to read.
            if (HighLogic.LoadedScene == GameScenes.EDITOR)
            {
                return;
            }
            try
            {
                var now = Time.realtimeSinceStartup;
                if (now - _crewNotedAt < CrewNoteIntervalSeconds)
                {
                    return;
                }
                _crewNotedAt = now;

                var vessels = FlightGlobals.Vessels;
                if (vessels == null)
                {
                    return;
                }
                foreach (var vessel in vessels)
                {
                    if (vessel == null)
                    {
                        continue;
                    }
                    foreach (var kerbal in vessel.GetVesselCrew())
                    {
                        if (kerbal?.name != null)
                        {
                            NoteAboard(kerbal.name, vessel);
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("currency", "StockCurrencyInterceptor.NoteCrewAboard failed: " + ex.Message);
            }
        }

        internal void NoteAboard(string kerbalName, Vessel craft) => _craftOfKerbal[kerbalName] = craft;

        private void OnKerbalStatusChange(ProtoCrewMember kerbal, ProtoCrewMember.RosterStatus from, ProtoCrewMember.RosterStatus to)
        {
            if (kerbal == null || to != ProtoCrewMember.RosterStatus.Dead || from == ProtoCrewMember.RosterStatus.Dead)
            {
                return;
            }

            try
            {
                NoteCrewDied(kerbal.name, Planetarium.GetUniversalTime());
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("currency", "StockCurrencyInterceptor.OnKerbalStatusChange failed: " + ex.Message);
            }
        }

        /// <summary>
        /// A kerbal died at <paramref name="ut"/>: ties the penalty about to be
        /// charged for it to the craft it was last seen aboard, at that craft's
        /// route as it stands now. A craft no longer in the game is left to its
        /// own destruction, which <see cref="OnVesselWillDestroy"/> has already
        /// tied.
        /// </summary>
        internal void NoteCrewDied(string kerbalName, double ut)
        {
            if (kerbalName == null || !_craftOfKerbal.TryGetValue(kerbalName, out var craft))
            {
                return;
            }
            _craftOfKerbal.Remove(kerbalName);
            if (craft == null)
            {
                return;
            }

            var vesselId = craft.id.ToString();
            if (_destroyedIds.Contains(vesselId))
            {
                return;
            }
            CrewDeathTies.Tie(kerbalName, craft);
            var delay = KscLightTime.ForVessel(craft, CommsCoreUplink.SignalDelayConfig);
            _deathLightTimesById[vesselId] = delay;
            CraftDeaths.NoteCrewDied(vesselId, delay);
            foreach (var decision in _state.PushCrewDeath(vesselId, ut))
            {
                ResolveReputationAway(decision, ut);
            }
        }

        /// <summary>
        /// Shared neutralise-and-enqueue for every away reputation decision, whichever of the two
        /// vessel-bearing reasons produced it: VesselRecovery resolves against the recovery
        /// ProtoVessel's signal delay, VesselLoss against the signal delay <see cref="OnVesselWillDestroy"/>
        /// captured for the correlated death vessel. A home decision (including a still-deferred
        /// VesselLoss change awaiting its destruction push) is a no-op here.
        /// </summary>
        private void ResolveReputationAway(CurrencyChangeDecision decision, double ut, bool worldFirst = false)
        {
            if (!decision.IsAway)
            {
                return;
            }

            if (!TryReputationDelay(decision.OriginVesselId, worldFirst, out var delay))
            {
                return;
            }

            _guard.RunGuarded(() => Reputation.Instance?.SetReputation((float)decision.ShadowToRestore, TransactionReasons.None));

            // Same rule again, and see the funds arm above for why it is wired with
            // no mod currently deriving anything from reputation.
            DerivedCurrencyWithholding.WithholdDerived(
                Sitrep.Contract.DerivedCurrencyCapability.Reputation, decision.BaseAmount, ut);

            var credit = StockCurrencyDecision.BuildCredit(
                CurrencyKind.Reputation, decision.BaseAmount, decision.ShadowToRestore, decision.OriginVesselId,
                delay, ut, CommsCoreUplink.SignalDelayConfig);
            EnqueueCredit(credit);
        }

        private bool TryReputationDelay(string originVesselId, bool worldFirst, out KscDelay delay)
        {
            if (_recoveryVesselsById.ContainsKey(originVesselId))
            {
                // Recovered at KSC: instant, see the funds path above.
                delay = KscDelay.Instant;
                return true;
            }
            if (worldFirst)
            {
                delay = KscLightTime.ForVesselId(originVesselId, CommsCoreUplink.SignalDelayConfig);
                return true;
            }

            // Captured at the moment of death, while the vessel still
            // existed and its route could still be read. If it had no route
            // then, the penalty blocks rather than landing free - which is
            // the kerbal-died-out-of-contact case this whole subsystem was
            // reopened for.
            return _deathLightTimesById.TryGetValue(originVesselId, out delay);
        }

        /// <summary>Whether the end of a vessel of this type can fail a contract: anything built or crewed, not what it sheds or finds.</summary>
        private static bool IsCraft(VesselType type)
        {
            switch (type)
            {
                case VesselType.Debris:
                case VesselType.SpaceObject:
                case VesselType.Unknown:
                case VesselType.Flag:
                case VesselType.DeployedSciencePart:
                case VesselType.DeployedGroundPart:
                case VesselType.DroppedPart:
                    return false;
                default:
                    return true;
            }
        }

        private void EnqueueCredit(StockCurrencyCredit? credit)
        {
            if (!credit.HasValue)
            {
                return;
            }
            _ledger.Enqueue(new PendingCreditRow(
                ToDelayedCurrency(credit.Value.Currency),
                credit.Value.BaseAmount,
                credit.Value.RevealUt,
                credit.Value.OriginVesselId,
                credit.Value.OriginDescription,
                credit.Value.HeldSinceUt));
        }

        private static DelayedCurrency ToDelayedCurrency(CurrencyKind currency)
        {
            switch (currency)
            {
                case CurrencyKind.Funds: return DelayedCurrency.Funds;
                case CurrencyKind.Science: return DelayedCurrency.Science;
                default: return DelayedCurrency.Reputation;
            }
        }

        // Composite masks (Contracts/Vessels/Strategies/RnDs/Any) never fire
        // as a live single-event TransactionReasons value - stock always
        // fires one of the named members below them - so falling back to
        // None/Home for anything this parse can't match is safe: it only
        // ever catches genuinely-unnamed values, never a composite degrading
        // silently into the wrong bucket.
        private static StockTransactionReason ToStockReason(TransactionReasons reason)
        {
            return Enum.TryParse(reason.ToString(), out StockTransactionReason parsed)
                ? parsed
                : StockTransactionReason.None;
        }
    }
}
