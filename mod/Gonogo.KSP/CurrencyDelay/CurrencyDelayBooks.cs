using System;
using Gonogo.KSP.ObjectiveDelay;
using UnityEngine;

namespace Gonogo.KSP.CurrencyDelay
{
    /// <summary>
    /// One save's currency-delay state and its lifecycle: the shared
    /// <see cref="CurrencyDelayGuard"/>, <see cref="PendingCreditLedger"/> and
    /// <see cref="VesselScienceAggregator"/>, the stock interceptor and the reveal
    /// applier wired onto that same trio, the ledger's save and load, and the
    /// per-frame tick that settles, drains and reveals, and the contract objective
    /// changes held on their way home. <see cref="CurrencyDelayScenario"/>
    /// owns one and forwards its scenario callbacks to it.
    /// </summary>
    internal sealed class CurrencyDelayBooks
    {
        private readonly CurrencyDelayGuard _guard = new CurrencyDelayGuard();
        private readonly VesselScienceAggregator _aggregator = new VesselScienceAggregator();
        private readonly StockCurrencyInterceptor _interceptor;
        private readonly RevealApplier _reveal;
        private readonly ObjectiveDelayBook _objectives = new ObjectiveDelayBook();

        internal CurrencyDelayBooks()
        {
            _interceptor = new StockCurrencyInterceptor(Ledger, _aggregator, _guard);
            _reveal = new RevealApplier(Ledger, _aggregator, _guard);
        }

        /// <summary>The credits waiting for their reveal time.</summary>
        internal PendingCreditLedger Ledger { get; } = new PendingCreditLedger();

        /// <summary>
        /// Subscribes the interceptor's game events, which also seeds its shadow
        /// balances from the live career, and binds the aggregator and ledger onto
        /// <see cref="DelayedScienceSink"/> for an outside per-increment science source.
        /// </summary>
        internal void Start()
        {
            _interceptor.Subscribe();
            DelayedScienceSink.Bind(_aggregator, Ledger);
            ObjectiveDelayLine.Bind(_objectives);
            CommsCoreUplink.DelayShortened += BringForward;
        }

        /// <summary>
        /// A shortened or switched-off signal delay releases what is held: every
        /// credit still waiting is due that much sooner, and the open science
        /// windows reveal with the shorter delay. The next tick reveals what has
        /// become due, in the order the credits were taken in.
        /// </summary>
        internal void BringForward(double remainingFactor)
        {
            try
            {
                var nowUt = Planetarium.GetUniversalTime();
                Ledger.BringForward(nowUt, remainingFactor);
                _aggregator.ScaleLightTimes(remainingFactor);
                _objectives.BringForward(nowUt, remainingFactor);
            }
            catch (Exception ex)
            {
                GonogoLog.Error("bringing held credits forward failed", ex);
            }
        }

        /// <summary>
        /// Merges any persisted rows into this ledger rather than replacing it, since
        /// the interceptor and applier already hold it. A save with no ledger node
        /// leaves it empty.
        /// </summary>
        internal void Load(ConfigNode node)
        {
            CurrencyDelayLedgerPersistence.Load(Ledger, node);
            ObjectiveDelayPersistence.Load(_objectives, node);
        }

        internal void Save(ConfigNode node)
        {
            CurrencyDelayLedgerPersistence.Save(Ledger, node);
            ObjectiveDelayPersistence.Save(_objectives, node);
        }

        /// <summary>
        /// Settles any currency change still deferred past its attribution window,
        /// flushes any vessel science window gone quiet past its cadence, lands each
        /// held change home has now heard of, then replays every matured credit onto
        /// the live balances. Each step handles a UT jump past
        /// several windows or reveals in one call, so one call per frame is enough at
        /// any warp rate.
        ///
        /// <para>The settle runs here and only here: a change that defers waiting for
        /// a vessel event that never fires is followed by nothing that could settle it.
        /// See <see cref="StockCurrencyInterceptor.SettleStaleDefers"/>.</para>
        /// </summary>
        internal void Tick()
        {
            CraftDeaths.Tick();
            try
            {
                var nowUt = Planetarium.GetUniversalTime();
                _interceptor.NoteCrewAboard();
                _interceptor.SettleStaleDefers(nowUt);
                _reveal.DrainAggregator(nowUt);
                Ledger.ReleaseHeld(nowUt, row =>
                {
                    var home = HomeCraftViews.Of(row.OriginVesselId);
                    var outcome = HeldCreditRelease.Outcome(row.Currency, row.HeldSinceUt!.Value, home);
                    // Science is never landed on a declaration; it is forfeited under one and given back when it is withdrawn.
                    var numbered = row.Currency != DelayedCurrency.Science || outcome == HeldOutcome.Forfeits;
                    return (outcome, numbered ? HeldCreditRelease.DeclarationOf(home) : 0);
                });
                _reveal.ApplyRefunds(Ledger.SettleLanded(landed =>
                    HeldCreditRelease.FateUnderDeclaration(landed.LostSeq, HomeCraftViews.Of(landed.OriginVesselId))));
                Ledger.SettleForfeited(nowUt, forfeited =>
                    HeldCreditRelease.FateUnderDeclaration(forfeited.LostSeq, HomeCraftViews.Of(forfeited.OriginVesselId)));
                _reveal.ApplyMatured(nowUt);
            }
            catch (Exception ex)
            {
                GonogoLog.ErrorLimited("CurrencyDelayScenario tick failed", ex);
            }

            try
            {
                // Whatever an arrival brings about, another objective or the contract's own failure, has reached home with it.
                ObjectiveDelayLine.Replaying.RunGuarded(() => _objectives.Release(
                    Planetarium.GetUniversalTime(),
                    HomeCraftViews.Of,
                    ObjectiveDelayLine.ContractViewOf,
                    (change, ex) => GonogoLog.Warn("applying a held objective change failed, so it was dropped", ex)));
            }
            catch (Exception ex)
            {
                GonogoLog.ErrorLimited("releasing held objective changes failed", ex);
            }
        }

        internal void Stop()
        {
            CommsCoreUplink.DelayShortened -= BringForward;
            _interceptor.Unsubscribe();
            DelayedScienceSink.Unbind();
            ObjectiveDelayLine.Unbind(_objectives);
            CrewDeathTies.Clear();
            CraftDeaths.Clear();
        }
    }
}
