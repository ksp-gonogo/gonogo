using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// KSP-free mapping logic for the <c>career.status</c> channel, added
    /// the M3 session to get KSC/career state onto the wire quickly (speed
    /// prioritized: this is a primitives-dict pass-through, same posture
    /// <see cref="SystemViewProvider"/>'s own doc comment allows for
    /// "fine for now" channels: a typed <c>Sitrep.Contract</c> POCO is a
    /// follow-up, not a blocker). Reads <c>Values["career"]</c>,
    /// <c>Gonogo.KSP.KspHost.BuildCareer</c>'s raw dict: and republishes it
    /// through <see cref="SnapshotDict"/>'s readers so every scalar gets the
    /// same R1/F-1 non-finite-is-absent rule <see cref="SystemViewProvider"/>
    /// already applies, and so a <see cref="ReplayKspHost"/> snapshot (post
    /// JSON round-trip, every number arrives as <c>double</c>) maps
    /// identically to a live capture.
    ///
    /// <para><b>M3b career-detail capture-add:</b> facilities/contracts/
    /// strategies/tech were widened from the M3 session's "just enough to
    /// prove the channel exists" shape to what the KSC widgets
    /// (SpaceCenterStatus/ContractManager/Strategies/TechTree/Objectives)
    /// actually need; see each <c>Build*</c> method below and
    /// <c>Gonogo.KSP.KspHost</c>'s matching <c>BuildCareer*</c> methods for
    /// the decompile-confirmed KSP APIs behind each new field. Purely
    /// additive/reshaping within each group: <c>balances</c> is untouched.</para>
    ///
    /// <para><b>Raw snapshot encoding (Gonogo.KSP.KspHost.BuildCareer must
    /// populate exactly this shape at <c>Values["career"]</c>: entirely
    /// omitted, no key at all, outside career mode):</b></para>
    /// <code>
    /// snapshot.Values["career"] = Dictionary&lt;string, object?&gt; {
    ///   "balances":   { "funds": double?, "reputation": double?, "science": double? }
    ///   "facilities": { "&lt;SpaceCenterFacility name&gt;": { "currentTier": int?, "maxTier": int?, "upgradeCost": double? }, ... }
    ///   "contracts":  { "active": [ ContractEntry, ... ], "offered": [ ContractEntry, ... ], "completedRecent": [ ContractEntry, ... ], "failedRecent": [ ContractEntry, ... ] }
    ///   "strategies": { "active": [ StrategyEntry, ... ], "all": [ StrategyEntry, ... ], "activeCount": int,
    ///     "activationPatched": bool|null }
    ///   "tech":       { "unlockedCount": int, "unlockedIds": [ string, ... ], "nodes": [ TechNodeEntry, ... ] }
    ///   "objectivesSettled": [ { "key": string, "outcome": "Applied"|"Dropped", "ut": double }, ... ]
    /// }
    /// // ContractEntry = { "id", "title", "agent", "state", "fundsAdvance",
    /// //   "fundsCompletion", "fundsFailure", "scienceCompletion",
    /// //   "reputationCompletion", "reputationFailure", "dateAccepted",
    /// //   "dateDeadline", "dateExpire", "parameters": [ { "title", "state" }, ... ] }
    /// // StrategyEntry = { "id", "title", "description", "department",
    /// //   "isActive", "factor", "dateActivated", "requiredReputation",
    /// //   "initialCostFunds", "initialCostScience", "initialCostReputation",
    /// //   "hasFactorSlider", "factorSliderDefault", "factorSliderSteps",
    /// //   "canActivate", "activateBlockedReason", "activateVerdictSource",
    /// //   "canDeactivate", "deactivateBlockedReason", "effect" }
    /// // TechNodeEntry = { "id", "title", "scienceCost", "unlocked",
    /// //   "parents": [ string, ... ] }
    /// </code>
    /// Any field may be omitted/null when the live game genuinely doesn't
    /// have the value yet, mapped to <c>null</c> here, never a sentinel,
    /// same discipline as every other provider in this assembly.
    /// </summary>
    public static class CareerViewProvider
    {
        /// <summary>The typed stream topic this provider feeds.</summary>
        public const string Topic = "career.status";

        /// <summary>The <c>career.contractEvent</c> topic: one event per contract that completes or fails.</summary>
        public const string ContractEventTopic = "career.contractEvent";

        /// <summary>
        /// The game time a contract finish is stamped at. KSP records a finish time only
        /// when a contract is completed or failed through its own <c>Complete</c> and
        /// <c>Fail</c> calls; a contract whose last parameter completes moves straight
        /// to the finished state and leaves it at 0, so that value means unrecorded
        /// and the finish is stamped at <paramref name="nowUt"/> instead.
        /// </summary>
        public static double ContractFinishUt(double dateFinished, double nowUt) =>
            dateFinished > 0.0 ? dateFinished : nowUt;

        /// <summary>One finished contract as the <c>career.contractEvent</c> wire dictionary.</summary>
        public static Dictionary<string, object?> BuildContractEvent(
            string id,
            string title,
            string? agent,
            bool completed)
        {
            return new Dictionary<string, object?>
            {
                ["id"] = id,
                ["title"] = title,
                ["agent"] = agent,
                ["outcome"] = completed ? "Completed" : "Failed",
            };
        }

        /// <summary>One objective change on its way home, as the <c>career.objectives.&lt;guid&gt;.pending</c> wire dictionary.</summary>
        public static Dictionary<string, object?> BuildObjectivePending(
            string key,
            string? contractId,
            string? contractTitle,
            string objective,
            string objectivePath,
            string target,
            string vesselId,
            string? vesselName,
            double ut,
            double? homeArrivesUt)
        {
            return new Dictionary<string, object?>
            {
                ["key"] = key,
                ["contractId"] = contractId,
                ["contractTitle"] = contractTitle,
                ["objective"] = objective,
                ["objectivePath"] = objectivePath,
                ["target"] = target,
                ["vesselId"] = vesselId,
                ["vesselName"] = vesselName,
                ["ut"] = ut,
                ["homeArrivesUt"] = homeArrivesUt,
            };
        }

        /// <summary>
        /// The <c>career.mode</c> topic: the save's <see cref="GameMode"/>.
        /// A separate channel from <see cref="Topic"/> because
        /// <see cref="BuildCareer"/> returns <c>null</c> outside career mode,
        /// so the mode can't ride the <c>career.status</c> payload; a
        /// sandbox/science save still needs widgets to know which mode it is.
        /// </summary>
        public const string ModeTopic = "career.mode";

        /// <summary>
        /// The <c>career.facilities</c> topic: the space centre's buildings and
        /// their tier ladders.
        ///
        /// <para>A separate channel from <see cref="Topic"/> for a staleness
        /// reason rather than a shape one. KSP can only report a facility's tier
        /// count while the live building objects exist, which is the space
        /// centre, the editor and flight near the KSC, so the reading is
        /// unavailable through most of a session. Riding <c>career.status</c> it
        /// could not be <c>HELD</c>: a field takes its channel's staleness, and
        /// <c>career.status</c> keeps arriving everywhere because the balances on
        /// it do, so the tiers read as a current answer of null. On its own
        /// channel the silence is the client's to date. See
        /// <see cref="BuildFacilities"/>.</para>
        /// </summary>
        public const string FacilitiesTopic = "career.facilities";

        /// <summary>
        /// Maps <paramref name="snapshot"/>'s raw <c>"career"</c> value to
        /// the <c>career.status</c> payload. Returns <c>null</c> (the
        /// sandbox / no-data-yet case) whenever the snapshot doesn't carry
        /// a <c>"career"</c> dictionary at all, distinguishing "not career
        /// mode" from "career mode with everything genuinely empty" (which
        /// still produces a non-null payload with empty groups).
        /// </summary>
        public static object? BuildCareer(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }

            if (!snapshot.Values.TryGetValue("career", out var raw) || raw is not IDictionary<string, object?> career)
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["balances"] = BuildBalances(career),
                ["contracts"] = BuildContracts(career),
                ["strategies"] = BuildStrategies(career),
                ["tech"] = BuildTech(career),
                ["objectivesSettled"] = BuildObjectivesSettled(career),
                // "game", because a career belongs to the save and not to
                // anything flying: there is one of it, and switching vessels
                // cannot change which one is being read. The stamp is what lets a
                // SCET threshold be armed against this channel at all, since the
                // alarm accepts a reading only from a payload whose provenance
                // matches the subject it was armed for.
                ["meta"] = new Dictionary<string, object?>
                {
                    ["source"] = "game",
                },
            };
        }

        /// <summary>
        /// Maps the raw <c>Game.Modes.ToString()</c> string
        /// <c>Gonogo.KSP.KspHost</c> captures at <c>Values["gameMode"]</c> to
        /// the <c>career.mode</c> wire payload (<c>{ "mode": &lt;ordinal&gt; }</c>,
        /// the <see cref="GameMode"/> enum's integer ordinal: same encoding
        /// every other enum in this codec uses, see
        /// <c>VesselViewProvider.ToWire</c>). Returns <c>null</c> ("no data
        /// yet") only when no game is loaded at all (the key is absent, e.g.
        /// on the main menu); once a save is loaded the mode is always one of
        /// the four members, with unrecognized KSP modes folded to
        /// <see cref="GameMode.Unknown"/> rather than throwing.
        /// </summary>
        public static object? BuildCareerMode(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }

            if (!snapshot.Values.TryGetValue("gameMode", out var raw) || raw is not string mode)
            {
                return null;
            }

            return ToWire(new CareerMode { Mode = ParseGameMode(mode) });
        }

        /// <summary>
        /// KSP's raw <c>Game.Modes</c> name (SCREAMING_SNAKE_CASE, from
        /// <c>Mode.ToString()</c>) mapped onto <see cref="GameMode"/>'s
        /// members. <c>SCIENCE_SANDBOX</c> → <see cref="GameMode.Science"/>,
        /// <c>SANDBOX</c> → <see cref="GameMode.Sandbox"/>, <c>CAREER</c> →
        /// <see cref="GameMode.Career"/>; everything else (scenario,
        /// mission, ..., and any future KSP addition) →
        /// <see cref="GameMode.Unknown"/>.
        /// </summary>
        private static GameMode ParseGameMode(string? raw)
        {
            return raw switch
            {
                "SANDBOX" => GameMode.Sandbox,
                "CAREER" => GameMode.Career,
                "SCIENCE_SANDBOX" => GameMode.Science,
                _ => GameMode.Unknown,
            };
        }

        private static Dictionary<string, object?> ToWire(CareerMode mode) => new Dictionary<string, object?>
        {
            ["mode"] = (int)mode.Mode,
        };

        private static Dictionary<string, object?>? BuildBalances(IDictionary<string, object?> career)
        {
            if (!TryGetDict(career, "balances", out var raw))
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["funds"] = GetDouble(raw, "funds"),
                ["reputation"] = GetDouble(raw, "reputation"),
                ["science"] = GetDouble(raw, "science"),
            };
        }

        /// <summary>
        /// Maps <paramref name="snapshot"/>'s raw career facilities to the
        /// <c>career.facilities</c> payload, or <c>null</c> when there is no
        /// reading to be had.
        ///
        /// <para><c>null</c> here means unreadable, not empty, and the channel is
        /// declared <c>NullIsUnreadable</c> so the engine answers it with silence
        /// rather than a tombstone. Three things reach it and all three make the
        /// same statement: no save is loaded, the save is not a career, or the
        /// player is somewhere KSP does not instantiate the space centre's
        /// buildings, which is most of a session. The last reading then stands on
        /// the client, dated.</para>
        ///
        /// <para>A facility that answered a tier is admitted; one that did not is
        /// left out entirely rather than carried as a row of nulls, so no client
        /// has to tell an unanswered facility from a facility at tier zero by
        /// inspecting fields. An empty result is unreadable too: every facility
        /// resolves through the one live-object registration, so none answering
        /// is the off-scene case rather than a space centre with no buildings.
        /// </para>
        /// </summary>
        public static object? BuildFacilities(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }

            if (!snapshot.Values.TryGetValue("career", out var rawCareer)
                || rawCareer is not IDictionary<string, object?> career)
            {
                return null;
            }

            if (!TryGetDict(career, "facilities", out var raw))
            {
                return null;
            }

            var facilities = new Dictionary<string, object?>();
            foreach (var pair in raw)
            {
                if (pair.Value is not IDictionary<string, object?> facility)
                {
                    continue;
                }

                var currentTier = GetInt(facility, "currentTier");
                var maxTier = GetInt(facility, "maxTier");
                if (currentTier == null || maxTier == null)
                {
                    continue;
                }

                facilities[pair.Key] = new Dictionary<string, object?>
                {
                    ["facilityOrdinal"] = GetInt(facility, "facilityOrdinal"),
                    ["currentTier"] = currentTier,
                    ["maxTier"] = maxTier,
                    ["upgradeCost"] = GetDouble(facility, "upgradeCost"),
                };
            }

            if (facilities.Count == 0)
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["facilities"] = facilities,
            };
        }

        /// <summary>
        /// The contract objective changes home has acted on, from the raw
        /// <c>"objectivesSettled"</c> list of <c>{ key, outcome, ut }</c>. Null when
        /// the group is absent, outside a career.
        /// </summary>
        private static List<object?>? BuildObjectivesSettled(IDictionary<string, object?> career)
        {
            if (!career.TryGetValue("objectivesSettled", out var rawList) || rawList is not IEnumerable<object?> list)
            {
                return null;
            }
            var result = new List<object?>();
            foreach (var rawEntry in list)
            {
                if (rawEntry is IDictionary<string, object?> entry && BuildObjectiveSettled(entry) is { } settled)
                {
                    result.Add(settled);
                }
            }
            return result;
        }

        /// <summary>One settled change, or null for an entry missing its key, outcome or time.</summary>
        private static Dictionary<string, object?>? BuildObjectiveSettled(IDictionary<string, object?> entry)
        {
            if (GetString(entry, "key") is not string key
                || GetString(entry, "outcome") is not string outcome
                || GetDouble(entry, "ut") is not double ut)
            {
                return null;
            }
            return new Dictionary<string, object?>
            {
                ["key"] = key,
                ["outcome"] = outcome,
                ["ut"] = ut,
            };
        }

        private static Dictionary<string, object?>? BuildContracts(IDictionary<string, object?> career)
        {
            if (!TryGetDict(career, "contracts", out var raw))
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["active"] = BuildContractList(raw, "active"),
                ["offered"] = BuildContractList(raw, "offered"),
                ["completedRecent"] = BuildContractList(raw, "completedRecent"),
                ["failedRecent"] = BuildContractList(raw, "failedRecent"),
            };
        }

        /// <summary>
        /// A contract date, or null where stock holds its 0 sentinel: an offer has not
        /// been accepted, and a contract with no deadline or no expiry carries 0 for
        /// it. Read as a time, 0 is the start of the game, which a client would show
        /// as long overdue.
        /// </summary>
        private static double? ContractDate(IDictionary<string, object?> entry, string key) =>
            GetDouble(entry, key) is { } ut && ut > 0 ? ut : (double?)null;

        private static List<object?> BuildContractList(IDictionary<string, object?> raw, string key)
        {
            var result = new List<object?>();
            if (!raw.TryGetValue(key, out var rawList) || rawList is not IEnumerable<object?> list)
            {
                return result;
            }

            foreach (var rawEntry in list)
            {
                if (rawEntry is not IDictionary<string, object?> entry)
                {
                    continue;
                }

                result.Add(new Dictionary<string, object?>
                {
                    ["id"] = GetString(entry, "id"),
                    ["title"] = GetString(entry, "title"),
                    ["agent"] = GetString(entry, "agent"),
                    ["state"] = GetString(entry, "state"),
                    ["synopsis"] = GetString(entry, "synopsis"),
                    ["briefing"] = GetString(entry, "briefing"),
                    ["notes"] = GetString(entry, "notes"),
                    ["prestige"] = GetString(entry, "prestige"),
                    ["prestigeOrdinal"] = GetInt(entry, "prestigeOrdinal"),
                    ["fundsAdvance"] = GetDouble(entry, "fundsAdvance"),
                    ["fundsCompletion"] = GetDouble(entry, "fundsCompletion"),
                    ["fundsFailure"] = GetDouble(entry, "fundsFailure"),
                    ["scienceCompletion"] = GetDouble(entry, "scienceCompletion"),
                    ["reputationCompletion"] = GetDouble(entry, "reputationCompletion"),
                    ["reputationFailure"] = GetDouble(entry, "reputationFailure"),
                    ["dateAccepted"] = ContractDate(entry, "dateAccepted"),
                    ["dateDeadline"] = ContractDate(entry, "dateDeadline"),
                    ["dateExpire"] = ContractDate(entry, "dateExpire"),
                    ["parameters"] = BuildContractParameters(entry, "parameters"),
                });
            }

            return result;
        }

        private static Dictionary<string, object?> BuildContractParameter(IDictionary<string, object?> parameter)
        {
            var minAltitude = GetDouble(parameter, "minAltitude");
            var maxAltitude = GetDouble(parameter, "maxAltitude");
            // A band missing either bound is no band.
            var banded = minAltitude.HasValue && maxAltitude.HasValue;
            return new Dictionary<string, object?>
            {
                ["title"] = GetString(parameter, "title"),
                ["state"] = GetString(parameter, "state"),
                ["stateOrdinal"] = GetInt(parameter, "stateOrdinal"),
                ["optional"] = parameter.TryGetValue("optional", out var optional) && optional is bool flag ? flag : (bool?)null,
                ["notes"] = GetString(parameter, "notes"),
                ["children"] = BuildContractParameters(parameter, "children"),
                ["minAltitude"] = banded ? minAltitude : null,
                ["maxAltitude"] = banded ? maxAltitude : null,
                ["milestone"] = GetString(parameter, "milestone"),
                ["milestoneBody"] = GetString(parameter, "milestoneBody"),
                ["targetAltitude"] = GetDouble(parameter, "targetAltitude"),
                ["parameterType"] = GetString(parameter, "parameterType"),
                ["targetBody"] = GetString(parameter, "targetBody"),
                ["situation"] = GetString(parameter, "situation"),
                ["reach"] = GetString(parameter, "reach"),
                ["requiredMinAltitude"] = GetDouble(parameter, "requiredMinAltitude"),
                ["requiredMaxAltitude"] = GetDouble(parameter, "requiredMaxAltitude"),
                ["requiredMinSpeed"] = GetDouble(parameter, "requiredMinSpeed"),
                ["requiredMaxSpeed"] = GetDouble(parameter, "requiredMaxSpeed"),
            };
        }

        private static List<object?> BuildContractParameters(IDictionary<string, object?> owner, string key)
        {
            var result = new List<object?>();
            if (!owner.TryGetValue(key, out var raw) || raw is not IEnumerable<object?> list)
            {
                return result;
            }

            foreach (var item in list)
            {
                if (item is IDictionary<string, object?> child)
                {
                    result.Add(BuildContractParameter(child));
                }
            }

            return result;
        }

        private static Dictionary<string, object?>? BuildStrategies(IDictionary<string, object?> career)
        {
            if (!TryGetDict(career, "strategies", out var raw))
            {
                return null;
            }

            var active = BuildStrategyList(raw, "active");
            var all = BuildStrategyList(raw, "all");

            return new Dictionary<string, object?>
            {
                ["active"] = active,
                ["all"] = all,
                ["activeCount"] = GetInt(raw, "activeCount") ?? active.Count,
                ["activationPatched"] = GetBool(raw, "activationPatched"),
            };
        }

        private static List<object?> BuildStrategyList(IDictionary<string, object?> raw, string key)
        {
            var result = new List<object?>();
            if (!raw.TryGetValue(key, out var rawList) || rawList is not IEnumerable<object?> list)
            {
                return result;
            }

            foreach (var rawEntry in list)
            {
                if (rawEntry is not IDictionary<string, object?> entry)
                {
                    continue;
                }

                result.Add(new Dictionary<string, object?>
                {
                    ["id"] = GetString(entry, "id"),
                    ["title"] = GetString(entry, "title"),
                    ["description"] = GetString(entry, "description"),
                    ["department"] = GetString(entry, "department"),
                    ["isActive"] = GetBool(entry, "isActive"),
                    ["factor"] = GetDouble(entry, "factor"),
                    ["dateActivated"] = GetDouble(entry, "dateActivated"),
                    ["requiredReputation"] = GetDouble(entry, "requiredReputation"),
                    ["initialCostFunds"] = GetDouble(entry, "initialCostFunds"),
                    ["initialCostScience"] = GetDouble(entry, "initialCostScience"),
                    ["initialCostReputation"] = GetDouble(entry, "initialCostReputation"),
                    ["requiredReputationMin"] = GetDouble(entry, "requiredReputationMin"),
                    ["requiredReputationMax"] = GetDouble(entry, "requiredReputationMax"),
                    ["initialCostFundsMin"] = GetDouble(entry, "initialCostFundsMin"),
                    ["initialCostFundsMax"] = GetDouble(entry, "initialCostFundsMax"),
                    ["initialCostScienceMin"] = GetDouble(entry, "initialCostScienceMin"),
                    ["initialCostScienceMax"] = GetDouble(entry, "initialCostScienceMax"),
                    ["initialCostReputationMin"] = GetDouble(entry, "initialCostReputationMin"),
                    ["initialCostReputationMax"] = GetDouble(entry, "initialCostReputationMax"),
                    ["hasFactorSlider"] = GetBool(entry, "hasFactorSlider"),
                    ["factorSliderDefault"] = GetDouble(entry, "factorSliderDefault"),
                    ["factorSliderSteps"] = GetInt(entry, "factorSliderSteps"),
                    ["canActivate"] = GetBool(entry, "canActivate"),
                    ["activateBlockedReason"] = GetString(entry, "activateBlockedReason"),
                    ["activateVerdictSource"] = GetString(entry, "activateVerdictSource"),
                    ["canDeactivate"] = GetBool(entry, "canDeactivate"),
                    ["deactivateBlockedReason"] = GetString(entry, "deactivateBlockedReason"),
                    ["effect"] = GetString(entry, "effect"),
                });
            }

            return result;
        }

        private static Dictionary<string, object?>? BuildTech(IDictionary<string, object?> career)
        {
            if (!TryGetDict(career, "tech", out var raw))
            {
                return null;
            }

            var ids = new List<object?>();
            if (raw.TryGetValue("unlockedIds", out var rawIds) && rawIds is IEnumerable<object?> list)
            {
                foreach (var rawId in list)
                {
                    if (rawId is string s)
                    {
                        ids.Add(s);
                    }
                }
            }

            return new Dictionary<string, object?>
            {
                ["unlockedCount"] = GetInt(raw, "unlockedCount") ?? ids.Count,
                ["unlockedIds"] = ids,
                ["nodes"] = BuildTechNodes(raw),
            };
        }

        private static List<object?> BuildTechNodes(IDictionary<string, object?> raw)
        {
            var result = new List<object?>();
            if (!raw.TryGetValue("nodes", out var rawNodes) || rawNodes is not IEnumerable<object?> nodes)
            {
                return result;
            }

            foreach (var rawNode in nodes)
            {
                if (rawNode is not IDictionary<string, object?> node)
                {
                    continue;
                }

                var parents = new List<object?>();
                if (node.TryGetValue("parents", out var rawParents) && rawParents is IEnumerable<object?> parentList)
                {
                    foreach (var rawParent in parentList)
                    {
                        if (rawParent is string parentId)
                        {
                            parents.Add(parentId);
                        }
                    }
                }

                result.Add(new Dictionary<string, object?>
                {
                    ["id"] = GetString(node, "id"),
                    ["title"] = GetString(node, "title"),
                    ["description"] = GetString(node, "description"),
                    ["scienceCost"] = GetDouble(node, "scienceCost"),
                    ["unlocked"] = GetBool(node, "unlocked"),
                    ["parents"] = parents,
                    ["parts"] = BuildTechParts(node),
                });
            }

            return result;
        }

        private static List<object?> BuildTechParts(IDictionary<string, object?> node)
        {
            var result = new List<object?>();
            if (!node.TryGetValue("parts", out var rawParts) || rawParts is not IEnumerable<object?> parts)
            {
                return result;
            }

            foreach (var rawPart in parts)
            {
                if (rawPart is not IDictionary<string, object?> part)
                {
                    continue;
                }

                result.Add(new Dictionary<string, object?>
                {
                    ["name"] = GetString(part, "name"),
                    ["title"] = GetString(part, "title"),
                    ["manufacturer"] = GetString(part, "manufacturer"),
                    ["category"] = GetString(part, "category"),
                    ["entryCost"] = GetDouble(part, "entryCost"),
                    ["purchased"] = GetBool(part, "purchased"),
                });
            }

            return result;
        }

        private static bool TryGetDict(IDictionary<string, object?> raw, string key, out IDictionary<string, object?> result)
        {
            if (raw.TryGetValue(key, out var v) && v is IDictionary<string, object?> dict)
            {
                result = dict;
                return true;
            }

            result = new Dictionary<string, object?>();
            return false;
        }

        // Scalar readers live in the shared SnapshotDict; see that class's
        // doc comment for the R1/F-1 non-finite-is-absent rule GetDouble
        // applies.
        private static string? GetString(IDictionary<string, object?> raw, string key) => SnapshotDict.GetString(raw, key);
        private static int? GetInt(IDictionary<string, object?> raw, string key) => SnapshotDict.GetInt(raw, key);
        private static double? GetDouble(IDictionary<string, object?> raw, string key) => SnapshotDict.GetDouble(raw, key);
        private static bool? GetBool(IDictionary<string, object?> raw, string key) => SnapshotDict.GetBool(raw, key);
    }
}
