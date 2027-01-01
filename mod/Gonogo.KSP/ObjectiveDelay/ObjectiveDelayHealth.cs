using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Gonogo.KSP.ObjectiveDelay
{
    /// <summary>Which of Gonogo's own contract hooks this game's methods did not fit.</summary>
    [Flags]
    public enum ObjectiveHooksMissing
    {
        None = 0,

        /// <summary>The three methods an objective changes state through.</summary>
        StateChanges = 1,

        /// <summary>A contract declaring its own failure.</summary>
        ContractFailure = 2,

        /// <summary>The hold on a contract's deadline while word is on its way.</summary>
        Deadline = 4,
    }

    /// <summary>
    /// Whether contract objectives reach home after their signal delay. Contract
    /// Configurator changes its objectives by a route Gonogo's own hooks do not
    /// see, so its contracts complete without delay unless an Uplink holds them.
    /// </summary>
    public static class ObjectiveDelayHealth
    {
        /// <summary>The name of Contract Configurator's assembly, as KSP loads it.</summary>
        public const string ContractConfiguratorAssembly = "ContractConfigurator";

        /// <summary>
        /// Whether a change for a contract may wait on the line. Without the
        /// deadline hold a contract with a deadline could expire while a held
        /// completion was still on its way, so its changes are made at once.
        /// </summary>
        /// <param name="dateDeadline">The contract's deadline, 0 when it has none.</param>
        public static bool MayHold(ObjectiveHooksMissing missing, double dateDeadline) =>
            (missing & ObjectiveHooksMissing.Deadline) == 0 || dateDeadline == 0.0;

        /// <param name="missing">Which of Gonogo's own contract hooks are not in place.</param>
        public static UplinkHealth Of(bool contractConfiguratorLoaded, bool contractConfiguratorBound, ObjectiveHooksMissing missing)
        {
            if (missing != ObjectiveHooksMissing.None)
            {
                return UplinkHealth.Degraded(Lost(missing) + ". See KSP.log.");
            }
            if (contractConfiguratorLoaded && !contractConfiguratorBound)
            {
                return UplinkHealth.Degraded(
                    "Contract Configurator is installed but no Uplink holds its contracts, so their "
                    + "objectives and rewards reach the home command without signal delay. Install the "
                    + "Contract Configurator Uplink.");
            }
            return UplinkHealth.Healthy;
        }

        private static string Lost(ObjectiveHooksMissing missing)
        {
            var lost = new List<string>();
            var states = (missing & ObjectiveHooksMissing.StateChanges) != 0;
            if (states)
            {
                lost.Add("Contract objectives and their rewards reach the home command without signal delay");
            }
            if ((missing & ObjectiveHooksMissing.ContractFailure) != 0)
            {
                lost.Add("A contract failed by the loss of a craft or crew reaches the home command without signal delay");
            }
            if (!states && (missing & ObjectiveHooksMissing.Deadline) != 0)
            {
                lost.Add("Objectives of contracts with a deadline reach the home command without signal delay");
            }
            return string.Join(". ", lost);
        }
    }
}
