using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host;

namespace Gonogo.KSP.Gates
{
    /// <summary>
    /// What each gated command requires, in one table.
    ///
    /// <para>Held here rather than inline in each Uplink's manifest so the
    /// declarations can be paired with their evaluators by a headless test. The
    /// Uplinks that own these commands cannot be constructed outside a running
    /// KSP (their discovery constructors build the real actuators), and a
    /// mismatched <see cref="CommandRequirement.Kind"/> would otherwise be found
    /// only by the mod refusing to start.</para>
    ///
    /// <para>Most requirements below are static:
    /// <see cref="CommandRequirement.Needs"/> is empty, so the engine can decide
    /// it with no arguments at all. The per-item ones need the item's id and are
    /// published per item instead. That is what turns a refusal into an
    /// askable-in-advance fact, which is the difference between pressing a
    /// button to find out the pad is occupied and being told first.</para>
    /// </summary>
    internal static class GateDeclarations
    {
        /// <summary>The commands that need a craft to act on, and so are refused while a kerbal is the craft.</summary>
        internal static readonly string[] KerbalGated =
        {
            VesselCommandProvider.SetSasCommand,
            VesselCommandProvider.SetSasModeCommand,
            VesselCommandProvider.SetRcsCommand,
            VesselCommandProvider.SetPrecisionControlCommand,
            VesselCommandProvider.SetGearCommand,
            VesselCommandProvider.SetBrakesCommand,
            VesselCommandProvider.SetLightsCommand,
            VesselCommandProvider.SetAbortCommand,
            VesselCommandProvider.SetThrottleCommand,
            VesselCommandProvider.StageCommand,
            VesselCommandProvider.SetActionGroupCommand,
            VesselCommandProvider.SetFlyByWireCommand,
            VesselCommandProvider.SetControlAxesCommand,
            VesselCommandProvider.HoldFlyByWireCommand,
            VesselCommandProvider.ManeuverAddCommand,
            VesselCommandProvider.ManeuverUpdateCommand,
            VesselCommandProvider.ManeuverRemoveCommand,
            VesselCommandProvider.TargetSetCommand,
            VesselCommandProvider.TargetClearCommand,
            PartActionCommandProvider.InvokePartActionCommand,
            PartActionCommandProvider.SetPartFieldCommand,
            GameWindows.GameWindowIds.PressCommand,
            ScienceCommandProvider.DeployCommand,
            ScienceCommandProvider.TransmitCommand,
            ScienceCommandProvider.StartExperimentCommand,
            ScienceCommandProvider.StopExperimentCommand,
            ScienceCommandProvider.StartLabCommand,
            ScienceCommandProvider.StopLabCommand,
            ConverterCommandProvider.StartCommand,
            ConverterCommandProvider.StopCommand,
            CrewTransferRule.Command,
            ResourceTransferWire.StartCommand,
            ResourceTransferWire.StopCommand,
            RoboticsCommandProvider.ServoSetAngleCommand,
            RoboticsCommandProvider.ServoSetExtensionCommand,
            RoboticsCommandProvider.ServoSetMotorCommand,
            RoboticsCommandProvider.ServoSetLockCommand,
            RoboticsCommandProvider.RotorSetRpmLimitCommand,
            RoboticsCommandProvider.RotorSetTorqueLimitCommand,
            RoboticsCommandProvider.RotorSetBrakeCommand,
            RoboticsCommandProvider.RotorSetMotorCommand,
            RoboticsCommandProvider.RotorSetLockCommand,
            RoboticsCommandProvider.RotorReverseCommand,
            RoboticsCommandProvider.RotorSetDirectionCommand,
            FlightOpsCommandProvider.RecoverCommand,
        };

        // Declared after KerbalGated, which Build reads: static fields initialise in order.
        private static readonly Dictionary<string, CommandRequirement[]> Table = Build();

        /// <summary>The requirements for one command, or none if it is ungated.</summary>
        public static CommandRequirement[] For(string command) =>
            Table.TryGetValue(command, out var requires) ? requires : new CommandRequirement[0];

        /// <summary>Every gated command and its requirements, for a test to walk.</summary>
        public static IEnumerable<KeyValuePair<string, CommandRequirement[]>> All() => Table;

        private static Dictionary<string, CommandRequirement[]> Build()
        {
            var table = new Dictionary<string, CommandRequirement[]>();

            // Every career-write command except tech research and crew hiring needs a career
            // save (those also run in a science game). That is a
            // permanent property of the game rather than a state that changes,
            // and undeclared it arrives as the same ModeUnavailable as "the
            // crew cap is full", leaving an operator unable to tell a control
            // that will never work here from one that might in a minute.
            foreach (var command in new[]
            {
                CareerCommandProvider.ActivateStrategyCommand,
                CareerCommandProvider.DeactivateStrategyCommand,
                CareerCommandProvider.AcceptContractCommand,
                CareerCommandProvider.DeclineContractCommand,
                CareerCommandProvider.CancelContractCommand,
                CareerCommandProvider.UpgradeFacilityCommand,
            })
            {
                table[command] = new[] { CareerGates.CareerMode };
            }

            /*
             * No facility limit on activation, deliberately. CanBeActivated's
             * first arm dereferences Administration.Instance, so the cap cannot
             * be asked off-screen, and a declared cap would add nothing on-screen.
             *
             * On-screen the actuator calls CanBeActivated, which asks that arm
             * itself and answers with the game's own reason.
             *
             * Under RP-1 a raw count of active strategies is also the wrong
             * measure: RP-1 exempts Leaders from the stock cap entirely, zeroing
             * the count stock compares; the limit is the PROGRAM slot budget; and
             * a multi-slot program consumes its `slots` rather than one. A
             * declared cap would darken a control the game allows.
             *
             * Off-screen the actuator refuses regardless.
             */
            table[CareerCommandProvider.ActivateStrategyCommand] = new[]
            {
                CareerGates.CareerMode,
                ItemGates.For(ItemGates.Kinds.StrategyActivate, ItemGates.Arguments.StrategyId),
            };

            // What depends on WHICH item is asked about: the price of this
            // facility's next tier, this node's science, whether this strategy
            // can begin or end. Each abstains without its argument and is
            // published per item, so the one control that would be refused goes
            // dark while the rest stay live.
            table[CareerCommandProvider.UpgradeFacilityCommand] = new[]
            {
                CareerGates.CareerMode,
                ItemGates.For(ItemGates.Kinds.FacilityUpgrade, ItemGates.Arguments.FacilityId),
            };
            table[CareerCommandProvider.UnlockTechCommand] = new[]
            {
                CareerGates.ResearchMode,
                ItemGates.For(ItemGates.Kinds.TechUnlock, ItemGates.Arguments.TechId),
            };
            table[CareerCommandProvider.DeactivateStrategyCommand] = new[]
            {
                CareerGates.CareerMode,
                ItemGates.For(ItemGates.Kinds.StrategyDeactivate, ItemGates.Arguments.StrategyId),
            };

            table[ResourceTransferWire.StartCommand] = new[]
            {
                CareerGates.FacilityUnlocked(
                    SpaceCenterFacility.ResearchAndDevelopment, KspGateEvaluators.Quantities.FuelTransfer),
            };

            // Mission Control's active-contract cap, which stock enforces only
            // by greying its own Accept button, so every caller that is not that
            // screen walks past it.
            table[CareerCommandProvider.AcceptContractCommand] = new[]
            {
                CareerGates.CareerMode,
                CareerGates.FacilityLimit(
                    SpaceCenterFacility.MissionControl, KspGateEvaluators.Quantities.ActiveContracts),
            };

            // The recruit price is the same for every applicant, so it is askable in advance.
            table[CareerCommandProvider.HireApplicantCommand] = new[]
            {
                CareerGates.ResearchMode,
                CareerGates.FacilityLimit(
                    SpaceCenterFacility.AstronautComplex, KspGateEvaluators.Quantities.ActiveCrew),
                CareerGates.Affordable(KspGateEvaluators.Quantities.RecruitHire),
            };

            table[CareerCommandProvider.FireCrewCommand] = new[] { CareerGates.ResearchMode };

            // Both reverts restore a state FlightDriver saved during THIS
            // flight, which only the flight scene still describes, so the scene
            // is asked before the flag that describes it.
            table[FlightOpsCommandProvider.RevertToLaunchCommand] = new[]
            {
                CareerGates.InRevertScene,
                CareerGates.RevertAvailable(KspGateEvaluators.Quantities.RevertToLaunch),
            };
            table[FlightOpsCommandProvider.RevertToEditorCommand] = new[]
            {
                CareerGates.InRevertScene,
                CareerGates.RevertAvailable(KspGateEvaluators.Quantities.RevertToEditor),
            };

            // Leaving for the space centre, and switching to a vessel (which from the
            // Tracking Station and the Space Center is a scene load), are scene moves: the scene is askable with no arguments,
            // so the control is dark with the scene named rather than live and
            // doomed. The permission flags and the save are the actuator's.
            table[FlightOpsCommandProvider.ToSpaceCenterCommand] = new[]
            {
                CareerGates.Scene(GameScenes.FLIGHT, GameScenes.TRACKSTATION),
            };
            table[FlightOpsCommandProvider.SwitchVesselCommand] = new[]
            {
                CareerGates.Scene(GameScenes.FLIGHT, GameScenes.TRACKSTATION, GameScenes.SPACECENTER),
            };

            // Recovery is destructive and KSP will not do it while the craft is
            // throttled up, on a ladder, or about to hit something.
            // ClearToSaveStatus names every arm it can refuse with and needs no
            // arguments, so the control goes dark WITH the arm.
            table[FlightOpsCommandProvider.RecoverCommand] = new[]
            {
                CareerGates.ClearToSave,
                CareerGates.Recoverable,
            };

            table[FlightOpsCommandProvider.QuicksaveCommand] = new[]
            {
                CareerGates.Scene(GameScenes.FLIGHT),
                CareerGates.QuicksaveReady,
            };
            table[FlightOpsCommandProvider.QuickloadCommand] = new[]
            {
                CareerGates.QuickloadReady,
            };

            // A vessel parked at the Space Center is recovered by id from the
            // Space Center itself: FlightGlobals.ClearToSave judges the active
            // flight, and there is none to judge here.
            table[FlightOpsCommandProvider.RecoverVesselCommand] = new[]
            {
                CareerGates.Scene(GameScenes.SPACECENTER),
            };

            /*
             * Launch's scene rule, plus the two PreFlightTests that need no
             * built ship. The pad being occupied is the case that used to wedge
             * KSP, and the game has always known it in advance. The mass, size,
             * part-count and experimental-part tests all take the built
             * ShipConstruct, which this mod does not have at gate time; they are
             * the natural next requirement.
             *
             * The scene arm is the one requirement in this table that is a
             * CHOICE rather than a necessity, and it is marked as one so that
             * nobody later hardens it against a crash that cannot happen.
             * FlightDriver.StartWithNewLaunch reads no scene state at all: every
             * input is an argument or a static it assigns itself, and it ends in
             * HighLogic.LoadScene(GameScenes.FLIGHT). LaunchPreflight names
             * neither HighLogic nor GameScenes. So there is no call that needs
             * the space centre or an editor and no reference that would come
             * back null anywhere else.
             *
             * The sending centre's authority is asked before the pad tests: a
             * centre outside the site's system cannot launch whatever the pad
             * holds, so a busy pad must not be the reason it reads first.
             *
             * What the arm holds the command to is the game's own launch flow:
             * a craft goes to the pad from the place a player would send it
             * from. Widening it is a question about that flow, to be answered
             * on its own merits, and not a defect to be quietly fixed here.
             */
            table[FlightOpsCommandProvider.LaunchCommand] = new[]
            {
                CareerGates.Scene(GameScenes.SPACECENTER, GameScenes.EDITOR),
                LaunchAuthorityGate.Requirement(),
                CareerGates.PreFlight(
                    SpaceCenterFacility.LaunchPad.ToString(),
                    KspGateEvaluators.Quantities.FacilityOperational),
                CareerGates.PreFlight(
                    SpaceCenterFacility.LaunchPad.ToString(),
                    KspGateEvaluators.Quantities.LaunchSiteClear),
            };

            // The editor's own Launch button runs KSP's checks itself, so only
            // where it exists and whether the sending centre may reach the site are asked here.
            table[FlightOpsCommandProvider.LaunchEditorCraftCommand] = new[]
            {
                CareerGates.Scene(GameScenes.EDITOR),
                LaunchAuthorityGate.Requirement(),
            };

            // Writing a node plans, and planning is two buildings: the Tracking
            // Station attaches the solver a node lives on, Mission Control lets a
            // node be placed on it. Removing one is never gated, since the undo is
            // not a capability a player buys.
            foreach (var command in new[] { VesselCommandProvider.ManeuverAddCommand, VesselCommandProvider.ManeuverUpdateCommand })
            {
                table[command] = new[]
                {
                    CareerGates.OrbitDisplay(OrbitDisplayGate.PatchedConics),
                    CareerGates.FacilityUnlocked(
                        SpaceCenterFacility.MissionControl, KspGateEvaluators.Quantities.FlightPlanning),
                };
            }
            foreach (var command in new[]
            {
                RoboticsCommandProvider.ServoSetAngleCommand,
                RoboticsCommandProvider.ServoSetExtensionCommand,
                RoboticsCommandProvider.ServoSetMotorCommand,
                RoboticsCommandProvider.ServoSetLockCommand,
            })
            {
                table[command] = new[]
                {
                    CareerGates.PartModuleResearched(
                        CareerGates.Modules.ServoHinge, CareerGates.Modules.ServoPiston, CareerGates.Modules.RotationServo),
                };
            }
            foreach (var command in new[]
            {
                RoboticsCommandProvider.RotorSetRpmLimitCommand,
                RoboticsCommandProvider.RotorSetTorqueLimitCommand,
                RoboticsCommandProvider.RotorSetBrakeCommand,
                RoboticsCommandProvider.RotorSetMotorCommand,
                RoboticsCommandProvider.RotorSetLockCommand,
                RoboticsCommandProvider.RotorReverseCommand,
                RoboticsCommandProvider.RotorSetDirectionCommand,
            })
            {
                table[command] = new[] { CareerGates.PartModuleResearched(CareerGates.Modules.ServoRotor) };
            }
            // Whether this experiment would be run, asked of the actuator's own
            // judge. A part carries several experiments, so an item is a part and
            // an experiment together.
            table[ScienceCommandProvider.DeployCommand] = new[]
            {
                new CommandRequirement
                {
                    Kind = KspGateEvaluators.Kinds.InstrumentDeploy,
                    Needs = new[] { InstrumentDeployGate.Arguments.PartId, InstrumentDeployGate.Arguments.ExperimentId },
                },
            };

            // Whether anything aboard can carry a result home: the game refuses a
            // transmit with no usable, in-range comms device, whatever the link
            // reading says, and it needs no argument to say so.
            table[ScienceCommandProvider.TransmitCommand] = new[]
            {
                new CommandRequirement { Kind = KspGateEvaluators.Kinds.TransmitterAvailable },
            };

            // A vessel command acts on the craft's controls, parts and maneuver plan, which are not
            // there while a kerbal is the craft. Refused when sent, with one reason, so it is never
            // held and run when the craft loads again.
            foreach (var command in KerbalGated)
            {
                table[command] = table.TryGetValue(command, out var declared)
                    ? declared.Concat(new[] { CareerGates.KerbalIsNotTheCraft }).ToArray()
                    : new[] { CareerGates.KerbalIsNotTheCraft };
            }

            return table;
        }

    }
}
