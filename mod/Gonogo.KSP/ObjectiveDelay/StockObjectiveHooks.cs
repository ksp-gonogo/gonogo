using System;
using System.Reflection;
using Contracts;
using Gonogo.KSP.CurrencyDelay;
using HarmonyLib;
using Sitrep.Contract;

namespace Gonogo.KSP.ObjectiveDelay
{
    /// <summary>
    /// The stock half of the objective delay line: Harmony prefixes on the three
    /// methods every stock and Fine Print objective changes state through, on
    /// <c>Contract.Fail</c>, which some contracts call themselves when a craft or
    /// a kerbal is lost, and on <c>Contract.Update</c>'s deadline, plus the route that finds an objective
    /// again by its contract and path and makes a held change through the game's
    /// own method.
    ///
    /// <para>The objective's live <c>state</c> always means what home knows. A
    /// change from the craft being flown waits on the line, and the objective
    /// keeps asking every frame; the line absorbs the repeats.</para>
    /// </summary>
    internal static class StockObjectiveHooks
    {
        private const string HarmonyId = "gonogo.objectivedelay";

        /* Reflection only: a static initialiser that throws would stop the whole currency events Uplink from registering. */
        private static readonly AccessTools.FieldRef<Contract, Contract.DeadlineType>? DeadlineTypeOf = FindDeadlineType();

        private static AccessTools.FieldRef<Contract, Contract.DeadlineType>? FindDeadlineType()
        {
            try
            {
                return AccessTools.FieldRefAccess<Contract, Contract.DeadlineType>("deadlineType");
            }
            catch (Exception ex)
            {
                GonogoLog.Warn("contract-objectives", "Contract.deadlineType was not found, so a deadline is read from its date: " + ex.Message);
                return null;
            }
        }

        private static bool HasDeadline(Contract contract) =>
            DeadlineTypeOf != null ? DeadlineTypeOf(contract) != Contract.DeadlineType.None : contract.DateDeadline != 0.0;

        /// <summary>The path a failure of the contract itself is held under, which no objective has.</summary>
        internal const string WholeContract = "";

        private static bool _patched;

        /// <summary>The hooks not in place because this game's methods did not fit them.</summary>
        public static ObjectiveHooksMissing Missing { get; private set; }

        /// <summary>
        /// Installs the hooks once per process and binds the stock owner, so a
        /// stock change a save restores can be made again. One objective's three
        /// setters go in together or not at all: with one missing, a held change
        /// could land after the craft had undone it.
        /// </summary>
        public static void Install()
        {
            if (_patched)
            {
                return;
            }
            _patched = true;

            ObjectiveDelayLine.ContractViewOf = ViewOf;
            ObjectiveDelayLine.Rebind(ObjectiveDelayCapability.StockOwner, change => () => Apply(change));

            var harmony = new Harmony(HarmonyId);
            Action<string> warn = message => GonogoLog.Warn("contract-objectives", message);
            const string states = "contract objectives reach home without signal delay";

            if (HookSet.Apply(harmony, warn,
                    Patch(typeof(ContractParameter), "SetComplete", states, nameof(SetCompletePrefix)),
                    Patch(typeof(ContractParameter), "SetIncomplete", states, nameof(SetIncompletePrefix)),
                    Patch(typeof(ContractParameter), "SetFailed", states, nameof(SetFailedPrefix))).Count > 0)
            {
                Missing |= ObjectiveHooksMissing.StateChanges;
            }
            if (HookSet.Apply(harmony, warn, Patch(typeof(Contract), nameof(Contract.Fail), "a failed contract reaches home without signal delay", nameof(FailPrefix))).Count > 0)
            {
                Missing |= ObjectiveHooksMissing.ContractFailure;
            }
            if (HookSet.Apply(harmony, warn, Patch(typeof(Contract), nameof(Contract.Update), "contracts with a deadline are not delayed", nameof(DeadlinePrefix))).Count > 0)
            {
                Missing |= ObjectiveHooksMissing.Deadline;
            }
        }

        private static Hook Patch(Type type, string method, string loses, string prefix) => new Hook(
            type.Name + "." + method,
            loses,
            () => AccessTools.Method(type, method),
            prefix: typeof(StockObjectiveHooks).GetMethod(prefix, BindingFlags.Static | BindingFlags.NonPublic));

        private static bool SetCompletePrefix(ContractParameter __instance) => Intercept(__instance, ObjectiveState.Met);

        private static bool SetIncompletePrefix(ContractParameter __instance) => Intercept(__instance, ObjectiveState.Unmet);

        private static bool SetFailedPrefix(ContractParameter __instance) => Intercept(__instance, ObjectiveState.Failed);

        /// <summary>
        /// Holds a failure a contract declares for itself as a craft or a kerbal is lost. A contract still being
        /// loaded is judging its own save, and a comet lost from tracking is lost
        /// at home, so neither is news from a craft.
        /// </summary>
        private static bool FailPrefix(Contract __instance)
        {
            if (ObjectiveDelayLine.Replaying.Active)
            {
                return true;
            }
            try
            {
                if (__instance == null
                    || __instance.ContractState != Contract.State.Active
                    || !ContractSystem.loaded
                    || __instance is FinePrint.Contracts.CometSampleContract)
                {
                    return true;
                }
                return Offer(__instance, WholeContract, ObjectiveState.Failed, __instance.Title, CraftDeaths.SourceOfContractFailure(ActiveVesselScope.NewsId));
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("holding a contract failure failed (applying it now)", ex);
                return true;
            }
        }

        /// <summary>
        /// Skips the whole update of an active contract past its deadline while
        /// word of something a craft did before the deadline is still on its way
        /// home. Its objectives' own updates are skipped with it, and nothing
        /// after the deadline counts anyway. Once the word has arrived and not
        /// completed the contract, the next update expires it as stock does.
        /// </summary>
        private static bool DeadlinePrefix(Contract __instance)
        {
            try
            {
                if (__instance == null
                    || __instance.ContractState != Contract.State.Active
                    || !HasDeadline(__instance)
                    || Planetarium.fetch == null
                    || Planetarium.fetch.time < __instance.DateDeadline)
                {
                    return true;
                }
                return !ObjectiveDelayLine.HasHeldAtOrBefore(__instance.ContractGuid, __instance.DateDeadline);
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("the contract deadline hold failed (letting the deadline run)", ex);
                return true;
            }
        }

        /// <returns>True to let the game make the change now.</returns>
        private static bool Intercept(ContractParameter objective, ObjectiveState target)
        {
            if (ObjectiveDelayLine.Replaying.Active)
            {
                return true;
            }
            try
            {
                var contract = objective?.Root;
                if (objective == null || contract == null || contract.ContractState != Contract.State.Active)
                {
                    return true;
                }
                var path = PathOf(objective);
                if (path == null)
                {
                    return true;
                }
                var contractId = contract.ContractGuid;
                if (StateOf(objective.State) == target && !ObjectiveDelayLine.HasPendingFor(contractId, path))
                {
                    return true;
                }
                var craft = target == ObjectiveState.Failed
                    ? CraftDeaths.SourceOfFailure(ActiveVesselScope.NewsId)
                    : ActiveVesselScope.NewsId;
                return Offer(contract, path, target, objective.Title, craft);
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("holding a contract objective change failed (applying it now)", ex);
                return true;
            }
        }

        /// <summary>Puts a change on the line as news from <paramref name="craft"/>, or lets it through when that is empty.</summary>
        /// <returns>True to let the game make the change now.</returns>
        private static bool Offer(Contract contract, string path, ObjectiveState target, string? description, string craft)
        {
            if (craft.Length == 0 || !ObjectiveDelayHealth.MayHold(Missing, contract.DateDeadline))
            {
                return true;
            }
            var change = new ObjectiveChange
            {
                ContractId = contract.ContractGuid,
                OwnerId = ObjectiveDelayCapability.StockOwner,
                ObjectivePath = path,
                Target = target,
                SourceVesselIds = new[] { craft },
                CraftUt = Planetarium.GetUniversalTime(),
                Description = description ?? "",
            };
            return !ObjectiveDelayLine.Hold(change, () => Apply(change));
        }

        /// <summary>
        /// Makes a held change through the game's own method, found again by
        /// contract and path because a scene change rebuilds every contract.
        /// Throws when the objective can no longer be found, which drops it.
        /// </summary>
        internal static void Apply(ObjectiveChange change)
        {
            var contract = FindContract(change.ContractId);
            if (change.ObjectivePath == WholeContract)
            {
                var failing = contract ?? throw new InvalidOperationException("contract " + change.ContractId + " is gone");
                ObjectiveDelayLine.Replaying.RunGuarded(() => failing.Fail());
                return;
            }
            var objective = Find(contract, change.ObjectivePath)
                ?? throw new InvalidOperationException("objective " + change.ObjectivePath + " of contract " + change.ContractId + " is gone");
            var name = change.Target switch
            {
                ObjectiveState.Met => "SetComplete",
                ObjectiveState.Unmet => "SetIncomplete",
                _ => "SetFailed",
            };
            var method = AccessTools.Method(typeof(ContractParameter), name)
                ?? throw new MissingMethodException("ContractParameter", name);
            ObjectiveDelayLine.Replaying.RunGuarded(() => method.Invoke(objective, null));
        }

        /// <summary>Home's view of a change's contract, for the line to decide an arrival against.</summary>
        internal static ContractView ViewOf(ObjectiveChange change)
        {
            var system = ContractSystem.Instance;
            if (system == null || !ContractSystem.loaded)
            {
                return ContractView.Unreadable;
            }
            var contract = FindContract(change.ContractId);
            if (contract == null)
            {
                return new ContractView(readable: true, found: false, active: false, deadlineUt: null, objectiveFound: false, objectiveState: null);
            }
            var wholeContract = change.ObjectivePath == WholeContract;
            var objective = Find(contract, change.ObjectivePath);
            return new ContractView(
                readable: true,
                found: true,
                active: contract.ContractState == Contract.State.Active,
                deadlineUt: HasDeadline(contract) ? contract.DateDeadline : (double?)null,
                objectiveFound: wholeContract || objective != null,
                objectiveState: objective != null ? StateOf(objective.State) : null);
        }

        internal static Contract? FindContract(Guid contractId)
        {
            var contracts = ContractSystem.Instance?.Contracts;
            if (contracts == null)
            {
                return null;
            }
            foreach (var contract in contracts)
            {
                if (contract != null && contract.ContractGuid == contractId)
                {
                    return contract;
                }
            }
            return null;
        }

        /// <summary>The objective at <paramref name="path"/> in the contract's tree, or null.</summary>
        internal static ContractParameter? Find(Contract? contract, string path)
        {
            if (contract == null || string.IsNullOrEmpty(path))
            {
                return null;
            }
            ContractParameter? current = null;
            foreach (var step in path.Split('/'))
            {
                if (!int.TryParse(step, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var index))
                {
                    return null;
                }
                var count = current == null ? contract.ParameterCount : current.ParameterCount;
                if (index < 0 || index >= count)
                {
                    return null;
                }
                current = current == null ? contract.GetParameter(index) : current.GetParameter(index);
            }
            return current;
        }

        /// <summary>The objective's path in its contract's tree, or null when it is not attached to one.</summary>
        internal static string? PathOf(ContractParameter objective)
        {
            var path = "";
            var node = objective;
            for (var depth = 0; depth < 64; depth++)
            {
                var index = IndexInParent(node);
                if (index < 0)
                {
                    return null;
                }
                path = path.Length == 0 ? index.ToString(System.Globalization.CultureInfo.InvariantCulture) : index + "/" + path;
                if (node.Parent is ContractParameter parent)
                {
                    node = parent;
                    continue;
                }
                return node.Parent is Contract ? path : null;
            }
            return null;
        }

        private static int IndexInParent(ContractParameter objective)
        {
            switch (objective.Parent)
            {
                case Contract contract:
                    for (var i = 0; i < contract.ParameterCount; i++)
                    {
                        if (ReferenceEquals(contract.GetParameter(i), objective)) return i;
                    }
                    return -1;
                case ContractParameter parent:
                    for (var i = 0; i < parent.ParameterCount; i++)
                    {
                        if (ReferenceEquals(parent.GetParameter(i), objective)) return i;
                    }
                    return -1;
                default:
                    return -1;
            }
        }

        private static ObjectiveState? StateOf(ParameterState state) => state switch
        {
            ParameterState.Complete => ObjectiveState.Met,
            ParameterState.Incomplete => ObjectiveState.Unmet,
            ParameterState.Failed => ObjectiveState.Failed,
            _ => null,
        };
    }
}
