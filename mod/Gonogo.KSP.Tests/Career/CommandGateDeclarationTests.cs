using System;
using System.Collections.Generic;
using System.Linq;
using Gonogo.KSP.Gates;
using Sitrep.Host;
using Xunit;

namespace Gonogo.KSP.Tests.Career
{
    /// <summary>
    /// The declared gates and their evaluators, paired here rather than only at
    /// engine start.
    ///
    /// <para><c>ChannelEngine.ValidateGateDeclarations</c> already throws on a
    /// declared kind with no evaluator, but only inside a running KSP: a typo in
    /// a <c>CommandRequirement.Kind</c> would ship, and the first thing anyone
    /// would know is that the mod refused to start. This pairs the two lists at
    /// build time, off the same source the Uplinks read.</para>
    /// </summary>
    public class CommandGateDeclarationTests
    {
        /// <summary>
        /// A floor, not an equality: a gate may be added. It exists because the
        /// failure this whole exercise is about is a framework with no callers,
        /// and zero declared requirements reads exactly like a passing test.
        /// </summary>
        private const int MinimumDeclaredRequirements = 10;

        [Fact]
        public void EveryDeclaredGateKindHasAnEvaluator()
        {
            var kinds = KspGateEvaluators.All(new NoJudge(), (_, _) => new LaunchReach(), new NoInstruments()).Select(e => e.Kind).ToList();

            var orphans = GateDeclarations.All()
                .SelectMany(entry => entry.Value.Select(r => new { Command = entry.Key, r.Kind }))
                .Where(x => !kinds.Contains(x.Kind))
                .Select(x => $"{x.Command} requires \"{x.Kind}\"")
                .ToList();

            Assert.True(
                orphans.Count == 0,
                "a gate nobody can evaluate is a gate that silently does not exist. "
                    + "Registered kinds: " + string.Join(", ", kinds.OrderBy(k => k)) + ". "
                    + "Orphans: " + string.Join("; ", orphans));
        }

        /// <summary>
        /// A quantity its evaluator does not know answers Unknown, and Unknown
        /// refuses the command in every game mode.
        /// </summary>
        [Fact]
        public void EveryDeclaredQuantityIsOneItsEvaluatorKnows()
        {
            var knows = new Dictionary<string, Func<string, bool>>
            {
                [KspGateEvaluators.Kinds.FacilityLimit] = KspGateEvaluators.Quantities.IsFacilityLimit,
                [KspGateEvaluators.Kinds.FacilityUnlocked] = KspGateEvaluators.Quantities.IsUnlockable,
                [KspGateEvaluators.Kinds.GameMode] = q => q
                    .Split(new[] { GameModeGate.Alternatives }, StringSplitOptions.None)
                    .All(mode => Enum.GetNames(typeof(Game.Modes)).Contains(mode)),
                [KspGateEvaluators.Kinds.Scene] = q => q
                    .Split('|')
                    .All(scene => Enum.GetNames(typeof(GameScenes)).Contains(scene)),
                [KspGateEvaluators.Kinds.PreFlight] = q =>
                    q == KspGateEvaluators.Quantities.LaunchSiteClear
                    || q == KspGateEvaluators.Quantities.FacilityOperational,
                [KspGateEvaluators.Kinds.RevertAvailable] = q =>
                    q == KspGateEvaluators.Quantities.RevertToLaunch
                    || q == KspGateEvaluators.Quantities.RevertToEditor,
                [KspGateEvaluators.Kinds.Affordable] = q => q == KspGateEvaluators.Quantities.RecruitHire,
                [KspGateEvaluators.Kinds.OrbitDisplay] = q =>
                    q == OrbitDisplayGate.PatchedConics || q == OrbitDisplayGate.AllOrbits,
                [KspGateEvaluators.Kinds.TechResearched] = q => q.Length > 0,
                [KspGateEvaluators.Kinds.PartModuleResearched] = q => q
                    .Split(new[] { PartModuleResearchedGate.Alternatives }, StringSplitOptions.None)
                    .All(module => typeof(CareerGates.Modules).GetFields()
                        .Any(field => (string?)field.GetRawConstantValue() == module)),
            };

            var unknown = GateDeclarations.All()
                .SelectMany(entry => entry.Value.Select(r => new { Command = entry.Key, r.Kind, r.Quantity }))
                .Where(x => knows.TryGetValue(x.Kind, out var known)
                    ? !known(x.Quantity ?? "")
                    : !string.IsNullOrEmpty(x.Quantity))
                .Select(x => $"{x.Command} requires \"{x.Kind}\" of \"{x.Quantity}\"")
                .ToList();

            Assert.True(
                unknown.Count == 0,
                "these name a quantity their evaluator does not know: " + string.Join("; ", unknown));
        }

        [Fact]
        public void NoTwoEvaluatorsClaimTheSameKind()
        {
            // ChannelEngine.AddGateEvaluator throws on this, and it would throw
            // at startup rather than here. Which of two evaluators wins would
            // otherwise depend on registration order.
            var kinds = KspGateEvaluators.All(new NoJudge(), (_, _) => new LaunchReach(), new NoInstruments()).Select(e => e.Kind).ToList();
            Assert.Equal(kinds.Count, kinds.Distinct().Count());
            Assert.DoesNotContain(kinds, string.IsNullOrWhiteSpace);
        }

        [Fact]
        public void TheCommandsWithAKnownAuthorityDeclareIt()
        {
            var byCommand = GateDeclarations.All().ToDictionary(e => e.Key, e => e.Value);

            // Career mode is a permanent property of the save, so every
            // career-write control is answerable before it is pressed.
            var careerCommands = byCommand.Keys.Where(k => k.StartsWith("career.")).ToList();
            Assert.Equal(9, careerCommands.Count);
            foreach (var command in careerCommands)
            {
                Assert.Contains(byCommand[command], r => r.Kind == KspGateEvaluators.Kinds.GameMode);
            }

            Assert.Contains(
                byCommand["career.crew.hire"],
                r => r.Kind == KspGateEvaluators.Kinds.FacilityLimit
                    && r.Quantity == KspGateEvaluators.Quantities.ActiveCrew
                    && r.Facility == "AstronautComplex");
            Assert.Contains(
                byCommand["career.contract.accept"],
                r => r.Kind == KspGateEvaluators.Kinds.FacilityLimit
                    && r.Quantity == KspGateEvaluators.Quantities.ActiveContracts
                    && r.Facility == "MissionControl");
            /*
             * Activation declares NO facility limit. It used to, and the entry
             * counted every active strategy against the Administration cap: RP-1
             * exempts Leaders from that cap and spends it on program SLOTS, so
             * the gate darkened a control the game would have allowed. On-screen
             * CanBeActivated asks the same arm and answers with the game's own
             * reason; off-screen the actuator refuses whatever this says.
             */
            Assert.DoesNotContain(
                byCommand["career.strategy.activate"],
                r => r.Kind == KspGateEvaluators.Kinds.FacilityLimit
                    && r.Quantity == KspGateEvaluators.Quantities.ActiveStrategies);
            Assert.Contains(
                byCommand["career.crew.hire"],
                r => r.Kind == KspGateEvaluators.Kinds.Affordable
                    && r.Quantity == KspGateEvaluators.Quantities.RecruitHire);
            foreach (var revert in new[] { "ksp.revertToLaunch", "ksp.revertToEditor" })
            {
                Assert.Contains(
                    byCommand[revert],
                    r => r.Kind == KspGateEvaluators.Kinds.Scene && r.Quantity == "FLIGHT");
            }
            // The flag is asked only after the scene, which is the only scene it describes.
            Assert.Equal(
                new[] { KspGateEvaluators.Kinds.Scene, KspGateEvaluators.Kinds.RevertAvailable },
                byCommand["ksp.revertToLaunch"].Select(r => r.Kind));
            Assert.Equal(KspGateEvaluators.Quantities.RevertToLaunch, byCommand["ksp.revertToLaunch"][1].Quantity);
            Assert.Equal(
                new[] { KspGateEvaluators.Kinds.Scene, KspGateEvaluators.Kinds.RevertAvailable },
                byCommand["ksp.revertToEditor"].Select(r => r.Kind));
            Assert.Equal(KspGateEvaluators.Quantities.RevertToEditor, byCommand["ksp.revertToEditor"][1].Quantity);
            // The facility upgrade runs in every game scene, so it declares none.
            Assert.DoesNotContain(
                byCommand["career.facility.upgrade"],
                r => r.Kind == KspGateEvaluators.Kinds.Scene);
            Assert.Contains(
                byCommand["ksp.recover"],
                r => r.Kind == KspGateEvaluators.Kinds.ClearToSave);
            Assert.Contains(
                byCommand["ksp.recover"],
                r => r.Kind == KspGateEvaluators.Kinds.Recoverable);
            // A parked vessel is recovered from the Space Center, where no flight exists for ClearToSave to judge.
            Assert.Contains(
                byCommand["ksp.recoverVessel"],
                r => r.Kind == KspGateEvaluators.Kinds.Scene && r.Quantity == "SPACECENTER");
            Assert.DoesNotContain(
                byCommand["ksp.recoverVessel"],
                r => r.Kind == KspGateEvaluators.Kinds.ClearToSave);
            Assert.Contains(
                byCommand["ksp.launch"],
                r => r.Kind == KspGateEvaluators.Kinds.Scene && r.Quantity.Contains("SPACECENTER"));
            Assert.Contains(
                byCommand["ksp.launch"],
                r => r.Kind == KspGateEvaluators.Kinds.PreFlight
                    && r.Quantity == KspGateEvaluators.Quantities.LaunchSiteClear);
            Assert.Contains(
                byCommand["ksp.launch"],
                r => r.Kind == KspGateEvaluators.Kinds.PreFlight
                    && r.Quantity == KspGateEvaluators.Quantities.FacilityOperational);
        }

        [Fact]
        public void ALaunchFromTheEditorIsHeldToTheEditorAndTheSendingCentreOnly()
        {
            var launch = GateDeclarations.All().ToDictionary(e => e.Key, e => e.Value)["ksp.launchEditorCraft"];

            Assert.Contains(
                launch,
                r => r.Kind == KspGateEvaluators.Kinds.Scene && r.Quantity == "EDITOR");
            Assert.Contains(launch, r => r.Kind == Sitrep.Host.LaunchAuthorityGate.GateKind && r.NeedsVantage);
            // KSP's own launch tests run on the editor's craft, so none is copied here.
            Assert.DoesNotContain(launch, r => r.Kind == KspGateEvaluators.Kinds.PreFlight);
        }

        [Fact]
        public void ALaunchIsJudgedFromTheCentreSendingIt()
        {
            var launch = GateDeclarations.All().ToDictionary(e => e.Key, e => e.Value)["ksp.launch"];

            var authority = Assert.Single(launch, r => r.Kind == Sitrep.Host.LaunchAuthorityGate.GateKind);
            Assert.True(authority.NeedsVantage);
            Assert.Equal(new[] { "site" }, authority.Needs);
        }

        [Fact]
        public void ALaunchAsksTheSendingCentreBeforeThePadTests()
        {
            var kinds = GateDeclarations.All().ToDictionary(e => e.Key, e => e.Value)["ksp.launch"]
                .Select(r => r.Kind)
                .ToList();

            Assert.True(
                kinds.IndexOf(Sitrep.Host.LaunchAuthorityGate.GateKind) < kinds.IndexOf(KspGateEvaluators.Kinds.PreFlight));
        }

        /// <summary>
        /// A launch is refused for the site it names. Declared without that
        /// need, the requirement judged the pad alone, and a craft parked there
        /// refused a runway launch as well and darkened its control.
        /// </summary>
        [Fact]
        public void TheLaunchSiteTestsAreJudgedPerSite()
        {
            var preFlight = GateDeclarations.All().ToDictionary(e => e.Key, e => e.Value)["ksp.launch"]
                .Where(r => r.Kind == KspGateEvaluators.Kinds.PreFlight)
                .ToList();

            Assert.Equal(2, preFlight.Count);
            Assert.All(preFlight, r => Assert.Equal(new[] { "site" }, r.Needs));
        }

        /// <summary>
        /// Every requirement declared today is answerable before the press: with
        /// no arguments, or per item, through an evaluator that names its items
        /// so the gate report can ask each one. That is what lets a control be
        /// dark with a reason instead of live and doomed. A requirement needing
        /// an argument nobody enumerates would abstain until the dispatch; if
        /// one is added, this assertion is the place to say so deliberately.
        /// </summary>
        [Fact]
        public void EveryDeclaredRequirementIsAskableInAdvance()
        {
            var requirements = GateDeclarations.All().SelectMany(e => e.Value).ToList();
            var itemKinds = KspGateEvaluators.All(new NoJudge(), (_, _) => new LaunchReach(), new NoInstruments())
                .Where(e => e is Sitrep.Contract.ICommandGateItems)
                .Select(e => e.Kind)
                .ToList();

            Assert.True(
                requirements.Count >= MinimumDeclaredRequirements,
                $"only {requirements.Count} requirements are declared; the gate framework spent "
                    + "months with exactly zero and a scan that finds none reads as a pass");

            // A requirement that reads the sender has no per-item answer to
            // publish, so it is asked with system.gate.check instead.
            Assert.All(requirements, r =>
            {
                if (r.Needs.Length == 0 || r.NeedsVantage) return;
                Assert.Contains(r.Kind, itemKinds);
            });
        }

        /// <summary>The four career commands whose verdict depends on which item is chosen name that item by the argument the client sends.</summary>
        [Fact]
        public void ThePerItemCommandsAreGatedOnTheirItem()
        {
            var byCommand = GateDeclarations.All().ToDictionary(e => e.Key, e => e.Value);
            var expected = new[]
            {
                ("career.facility.upgrade", ItemGates.Kinds.FacilityUpgrade, "facilityId"),
                ("career.tech.unlock", ItemGates.Kinds.TechUnlock, "techId"),
                ("career.strategy.activate", ItemGates.Kinds.StrategyActivate, "strategyId"),
                ("career.strategy.deactivate", ItemGates.Kinds.StrategyDeactivate, "strategyId"),
            };
            foreach (var (command, kind, argument) in expected)
            {
                var requirement = Assert.Single(byCommand[command], r => r.Kind == kind);
                Assert.Equal(new[] { argument }, requirement.Needs);
                // Career mode first, so a sandbox save says so once rather than per item.
                Assert.Equal(KspGateEvaluators.Kinds.GameMode, byCommand[command][0].Kind);
            }
        }

        /// <summary>Evaluators are only constructed here, so the judge they would ask is never reached.</summary>
        [Fact]
        public void WritingAManeuverNodeNeedsBothPlanningBuildingsAndRemovingOneNeedsNeither()
        {
            var byCommand = GateDeclarations.All().ToDictionary(e => e.Key, e => e.Value);

            foreach (var command in new[] { "vessel.maneuver.add", "vessel.maneuver.update" })
            {
                Assert.Contains(
                    byCommand[command],
                    r => r.Kind == KspGateEvaluators.Kinds.OrbitDisplay && r.Quantity == OrbitDisplayGate.PatchedConics);
                Assert.Contains(
                    byCommand[command],
                    r => r.Kind == KspGateEvaluators.Kinds.FacilityUnlocked
                        && r.Facility == "MissionControl"
                        && r.Quantity == KspGateEvaluators.Quantities.FlightPlanning);
            }
            Assert.DoesNotContain(
                byCommand["vessel.maneuver.remove"],
                r => r.Kind != KspGateEvaluators.Kinds.KerbalIsTheCraft);
        }

        [Fact]
        public void EveryRoboticsCommandNamesTheJointsItDrives()
        {
            var robotics = GateDeclarations.All().Where(e => e.Key.StartsWith("robotics.")).ToList();

            Assert.Equal(11, robotics.Count);
            foreach (var entry in robotics)
            {
                var requirement = Assert.Single(entry.Value, r => r.Kind != KspGateEvaluators.Kinds.KerbalIsTheCraft);
                Assert.Equal(KspGateEvaluators.Kinds.PartModuleResearched, requirement.Kind);
                var expected = entry.Key.StartsWith("robotics.rotor.") ? "ModuleRoboticServoRotor" : "ModuleRoboticServoHinge";
                Assert.Contains(expected, requirement.Quantity);
            }
        }

        private sealed class NoInstruments : IInstrumentJudge
        {
            public Sitrep.Contract.CommandResult JudgeDeploy(string partId, string? experimentId) => throw new System.NotSupportedException();

            public Sitrep.Contract.CommandResult JudgeTransmitter() => throw new System.NotSupportedException();

            public IEnumerable<string> Experiments() => new string[0];
        }

        private sealed class NoJudge : ICareerItemJudge
        {
            public Sitrep.Contract.CommandResult JudgeUpgradeFacility(string facilityId) => throw new System.NotSupportedException();

            public Sitrep.Contract.CommandResult JudgeUnlockTech(string techId) => throw new System.NotSupportedException();

            public Sitrep.Contract.CommandResult JudgeActivateStrategy(string strategyId) => throw new System.NotSupportedException();

            public Sitrep.Contract.CommandResult JudgeDeactivateStrategy(string strategyId) => throw new System.NotSupportedException();

            public bool StrategyScreenOpen => false;
        }

        /// <summary>An ungated command gets an empty array, never a null the engine would have to guard.</summary>
        [Fact]
        public void AnUngatedCommandDeclaresNothing()
        {
            Assert.Empty(GateDeclarations.For("ksp.toTrackingStation"));
            Assert.Single(GateDeclarations.For("ksp.toSpaceCenter"));
            Assert.Single(GateDeclarations.For("ksp.switchVessel"));
            Assert.Equal(
                "FLIGHT|TRACKSTATION|SPACECENTER",
                GateDeclarations.For("ksp.switchVessel")[0].Quantity);
            Assert.Empty(GateDeclarations.For("no.such.command"));
        }
    }
}
